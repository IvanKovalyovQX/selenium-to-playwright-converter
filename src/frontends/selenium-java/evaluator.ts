import type { IrLocator, IrStep, IrValue, SourceRef } from "../../ir/types.js";
import type { Expr, MethodDecl, Stmt } from "../java/ast.js";
import { baseTypeName, typeArgument } from "../java/ast.js";
import type { SourceFile } from "../types.js";
import { dispatchCall } from "./dispatch.js";
import { keySym } from "./element-api.js";
import type { ClassInfo, ProjectIndex } from "./project.js";
import { literal, Unsupported, type EmitOptions, type EvalContext, type StepBody, type Sym } from "./symbols.js";
import { findByLocator, newSeleniumObject } from "./webdriver-api.js";
import { concatValues, evalOperand } from "./values.js";

export interface Frame {
  cls: string;
  self?: Extract<Sym, { t: "object" }>;
  locals: Map<string, Sym>;
  file: SourceFile;
  method: string;
  returned?: Sym;
}

const DRIVER_TYPES = /^(WebDriver|RemoteWebDriver|ChromeDriver|FirefoxDriver|EdgeDriver|SafariDriver|EventFiringWebDriver)$/;
const MAX_DEPTH = 8;

/**
 * Symbolically walks Java method bodies, emitting IR steps. Anything it
 * cannot model becomes an `unknown` step for the whole statement.
 */
export class Evaluator implements EvalContext {
  steps: IrStep[] = [];
  private idPrefix = "";
  private counter = 0;
  private effects = 0;
  private current: SourceRef = { file: "", line: 0, snippet: "" };
  private readonly via: string[] = [];
  private readonly frames: Frame[] = [];
  private readonly statics = new Map<string, Extract<Sym, { t: "object" }>>();
  private generatedCount = 0;
  private contextBreak: { id: string; kind: "frame" | "alert" | "window" } | undefined;

  constructor(
    readonly index: ProjectIndex,
    readonly testFramework: EvalContext["testFramework"],
    private readonly isTestHierarchy: (cls: string) => boolean,
  ) {}

  /** Runs `body` into a fresh step list. */
  collect(idPrefix: string, run: () => void): IrStep[] {
    const saved = { steps: this.steps, idPrefix: this.idPrefix, counter: this.counter, contextBreak: this.contextBreak };
    this.steps = [];
    this.idPrefix = idPrefix;
    this.counter = 0;
    this.contextBreak = undefined;
    try {
      run();
      return this.steps;
    } finally {
      Object.assign(this, saved);
    }
  }

  origin(): string {
    const f = this.frames[this.frames.length - 1];
    return f ? `${f.cls}.${f.method}` : "";
  }

  emit(step: StepBody, opts: EmitOptions = {}): void {
    this.effects++;
    opts = this.underBrokenContext(step, opts);
    if ("target" in step && step.target) {
      const pageFrame = [...this.frames].reverse().find((f) => !this.isTestHierarchy(f.cls));
      if (pageFrame && !step.target.page) step.target = { ...step.target, page: pageFrame.cls };
    }
    const manual = "unknown" in step || "call" in step;
    this.steps.push({
      ...step,
      meta: {
        id: `${this.idPrefix}#${++this.counter}`,
        source: { ...this.current },
        confidence: opts.confidence ?? (manual ? "manual" : "auto"),
        caveats: opts.caveats ?? [],
        ...(this.via.length ? { via: [...this.via] } : {}),
        ...(opts.dependsOn ? { dependsOn: opts.dependsOn } : {}),
      },
    } as IrStep);
  }

  /**
   * After an unconverted frame/alert/window switch, page steps still convert but
   * may run in the wrong context: they become best-effort and point at the switch.
   */
  private underBrokenContext(step: StepBody, opts: EmitOptions): EmitOptions {
    const brk = this.contextBreak;
    if (!brk || !("navigate" in step || "action" in step || "assert" in step || "wait" in step)) return opts;
    if ("navigate" in step && brk.kind !== "window") this.contextBreak = undefined; // driver.get() returns to the top-level document
    return {
      ...opts,
      confidence: opts.confidence === "manual" ? "manual" : "best-effort",
      caveats: [...(opts.caveats ?? []), `runs after an unconverted ${brk.kind} switch [IR ${brk.id}] — check it targets the right ${brk.kind}`],
      dependsOn: opts.dependsOn ?? brk.id,
    };
  }

  /** Records (or clears) a context switch the converter could not translate. */
  private noteContextSwitch(snippet: string, stepId: string | undefined): void {
    if (!stepId || !/switchTo\(|getWindowHandle/.test(snippet)) return;
    if (/\.(defaultContent|parentFrame)\(/.test(snippet)) {
      this.contextBreak = undefined;
      return;
    }
    const kind = /\.alert\(/.test(snippet) ? "alert" : /\.frame\(/.test(snippet) ? "frame" : "window";
    this.contextBreak = { id: stepId, kind };
  }

  lastStepId(): string | undefined {
    return this.steps[this.steps.length - 1]?.meta.id;
  }

  infra(reason: string): void {
    this.emit({ infra: { reason } });
  }

  newGeneratedRef(): string {
    return `gen${++this.generatedCount}`;
  }

  runBody(body: Stmt[], frame: Frame): Sym | undefined {
    this.frames.push(frame);
    try {
      for (const stmt of body) {
        this.runStatement(stmt, frame);
        if (frame.returned) return frame.returned;
      }
      return undefined;
    } finally {
      this.frames.pop();
    }
  }

  private runStatement(stmt: Stmt, frame: Frame): void {
    if (stmt.k === "block") {
      for (const s of stmt.body) {
        this.runStatement(s, frame);
        if (frame.returned) return;
      }
      return;
    }
    if (stmt.k === "empty") return;
    const saved = this.current;
    this.current = { file: frame.file.path, line: stmt.line, snippet: snippet(frame.file.content, stmt.start, stmt.end) };
    const before = this.steps.length;
    const effectsBefore = this.effects;
    try {
      switch (stmt.k) {
        case "if":
          this.runInfraOnlyBranches(stmt, frame, before);
          return;
        case "compound":
          throw new Unsupported(`'${stmt.keyword}' statement — control flow is not converted automatically`);
        case "invalid":
          throw new Unsupported(`statement could not be parsed (${stmt.message})`);
        case "return":
          frame.returned = stmt.expr ? this.eval(stmt.expr, frame) : { t: "void" };
          return;
        case "local":
          for (const v of stmt.vars) {
            const sym = v.init ? this.eval(v.init, frame) : { t: "unknown" as const, reason: `'${v.name}' is not initialized` };
            frame.locals.set(v.name, nameHint(sym, v.name));
          }
          return;
        case "expr": {
          this.eval(stmt.expr, frame);
          if (this.effects === effectsBefore && stmt.expr.k !== "assign") {
            throw new Unsupported("statement has no recognized effect");
          }
          return;
        }
      }
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      this.steps.length = before;
      this.emit({ unknown: { source: this.current.snippet, reason: err.message } }, err.rootId ? { dependsOn: err.rootId } : {});
      this.noteContextSwitch(this.current.snippet, this.lastStepId());
      // Values this statement would have produced now point at the root cause, so later uses are grouped under it.
      const rootId = err.rootId ?? this.lastStepId();
      if (stmt.k === "return") frame.returned = { t: "unknown", reason: err.message, rootId };
      if (stmt.k === "local") {
        for (const v of stmt.vars) frame.locals.set(v.name, { t: "unknown", reason: `'${v.name}' comes from an unconverted statement`, rootId });
      }
    } finally {
      this.current = saved;
    }
  }

  /**
   * An `if` is accepted only when every branch is pure driver/browser lifecycle
   * code (e.g. `if (driver != null) driver.quit();`) — it then carries no test
   * behavior. Anything else is control flow and stays an `unknown`.
   */
  private runInfraOnlyBranches(stmt: Extract<Stmt, { k: "if" }>, frame: Frame, mark: number): void {
    this.runStatement(stmt.then, frame);
    if (stmt.else) this.runStatement(stmt.else, frame);
    const added = this.steps.slice(mark);
    const infraOnly = added.length > 0 && added.every((s) => "infra" in s) && !frame.returned;
    if (!infraOnly) {
      delete frame.returned;
      throw new Unsupported("'if' statement — control flow is not converted automatically");
    }
  }

  eval(e: Expr, frame: Frame): Sym {
    switch (e.k) {
      case "lit":
        if (e.type === "null") return { t: "unknown", reason: "null value" };
        return { t: "value", v: literal(e.value, this.origin(), e.type === "number" ? "number" : e.type === "boolean" ? "boolean" : "string") };
      case "name":
        return this.resolveName(e.name, frame);
      case "this":
        return frame.self ?? { t: "unknown", reason: "'this' in a static context" };
      case "field":
        return this.fieldAccess(this.eval(e.target, frame), e.name);
      case "call":
        return this.withPageHint(dispatchCall(this, e, frame), frame);
      case "new":
        return this.construct(e.type, e.args.map((a) => this.eval(a, frame)), e.hasBody);
      case "binary":
        if (e.op !== "+") throw new Unsupported(`operator '${e.op}' is not converted automatically`);
        return { t: "value", v: concatValues(evalOperand(this.eval(e.left, frame)), evalOperand(this.eval(e.right, frame)), this) };
      case "unary":
        if (e.op === "!") return { t: "not", inner: this.eval(e.operand, frame) };
        if (e.op === "-") {
          const v = evalOperand(this.eval(e.operand, frame));
          if (v.kind === "literal" && v.type === "number") return { t: "value", v: { ...v, value: String(-Number(v.value)) } };
        }
        throw new Unsupported(`operator '${e.op}' is not converted automatically`);
      case "cast":
        if (baseTypeName(e.type) === "JavascriptExecutor") return { t: "unknown", reason: "JavaScript execution (JavascriptExecutor) needs manual migration" };
        return this.eval(e.expr, frame);
      case "assign":
        return this.assign(e.target, e.op === "=" ? this.eval(e.value, frame) : { t: "unknown", reason: "compound assignment" }, frame);
      case "cond":
        throw new Unsupported("conditional (?:) expression is not converted automatically");
      default:
        return { t: "unknown", reason: `${e.k === "opaque" ? e.what : e.k} is not converted automatically` };
    }
  }

  /** Locators created inside a page-object/helper method belong to that class's page object. */
  private withPageHint(sym: Sym, frame: Frame): Sym {
    if (this.isTestHierarchy(frame.cls)) return sym;
    const hint = (loc: IrLocator): IrLocator => (loc.page ? loc : { ...loc, page: frame.cls });
    switch (sym.t) {
      case "locator":
      case "element":
      case "elements":
      case "select":
        return { ...sym, loc: hint(sym.loc) };
      case "query":
      case "contains":
      case "equals":
        return sym.q.loc ? { ...sym, q: { ...sym.q, loc: hint(sym.q.loc) } } : sym;
      default:
        return sym;
    }
  }

  private assign(target: Expr, value: Sym, frame: Frame): Sym {
    if (target.k === "name" && frame.locals.has(target.name)) {
      frame.locals.set(target.name, nameHint(value, target.name));
      return value;
    }
    const name = target.k === "name" ? target.name : target.k === "field" && target.target.k === "this" ? target.name : undefined;
    const owner = frame.self ?? this.staticObject(frame.cls);
    if (!name) throw new Unsupported("assignment to a complex target");
    owner.fields.set(name, nameHint(value, name));
    return value;
  }

  resolveName(name: string, frame: Frame): Sym {
    const local = frame.locals.get(name);
    if (local) return local;
    if (frame.self && this.index.findField(frame.self.cls, name)) return this.fieldAccess(frame.self, name);
    if (frame.self?.fields.has(name)) return frame.self.fields.get(name) as Sym;
    if (this.index.findField(frame.cls, name)) return this.fieldAccess(this.staticObject(frame.cls), name);
    if (/^[A-Z]/.test(name)) return { t: "classRef", cls: name };
    return { t: "unknown", reason: `'${name}' cannot be resolved` };
  }

  fieldAccess(target: Sym, name: string): Sym {
    if (target.t === "classRef") {
      if (this.index.get(target.cls)) return this.fieldAccess(this.staticObject(target.cls), name);
      if (target.cls === "Keys") return keySym(name);
      if (target.cls === "System" && (name === "out" || name === "err")) return { t: "infra", what: `System.${name}` };
      return { t: "infra", what: name };
    }
    if (target.t !== "object") {
      if (target.t === "unknown") return target;
      return { t: "unknown", reason: `field '${name}' of ${target.t}` };
    }
    const cached = target.fields.get(name);
    if (cached) return cached;
    const found = this.index.findField(target.cls, name);
    if (!found) return { t: "unknown", reason: `field '${name}' not found on ${target.cls}` };
    const { field, owner } = found;
    const page = this.isTestHierarchy(owner.decl.name) ? undefined : owner.decl.name;
    let sym: Sym;
    const findBy = field.annotations.map(findByLocator).find((l): l is IrLocator => !!l);
    if (findBy) {
      const loc: IrLocator = { ...findBy, name, ...(page ? { page } : {}) };
      sym = baseTypeName(field.type) === "List" ? { t: "elements", loc } : { t: "element", loc };
    } else if (field.annotations.some((a) => a.name === "FindBys" || a.name === "FindAll")) {
      sym = { t: "unknown", reason: `@FindBys/@FindAll on '${name}' needs manual migration` };
    } else if (field.init) {
      const frame: Frame = { cls: owner.decl.name, self: target, locals: new Map(), file: owner.file, method: "<field>" };
      this.frames.push(frame);
      try {
        sym = nameHint(this.eval(field.init, frame), name, page);
      } catch (err) {
        if (!(err instanceof Unsupported)) throw err;
        sym = { t: "unknown", reason: err.message, ...(err.rootId ? { rootId: err.rootId } : {}) };
      } finally {
        this.frames.pop();
      }
    } else if (DRIVER_TYPES.test(baseTypeName(field.type))) {
      sym = { t: "driver" };
    } else if (typeArgument(field.type) === "WebElement") {
      sym = { t: "unknown", reason: `List<WebElement> '${name}' has no locator` };
    } else {
      sym = { t: "unknown", reason: `field '${name}' is never initialized in a way the converter understands` };
    }
    target.fields.set(name, sym);
    return sym;
  }

  staticObject(cls: string): Extract<Sym, { t: "object" }> {
    let obj = this.statics.get(cls);
    if (!obj) {
      obj = { t: "object", cls, fields: new Map() };
      this.statics.set(cls, obj);
    }
    return obj;
  }

  construct(type: string, args: Sym[], hasBody: boolean): Sym {
    const name = baseTypeName(type);
    const info = this.index.get(name);
    if (info && !hasBody) {
      const obj: Extract<Sym, { t: "object" }> = { t: "object", cls: info.decl.name, fields: new Map() };
      this.runConstructor(info.decl.name, obj, args);
      return obj;
    }
    const selenium = newSeleniumObject(this, name, args);
    if (selenium) return selenium;
    return { t: "unknown", reason: `new ${name}(...) is not a project class the converter can follow` };
  }

  /**
   * Runs a project constructor on `obj`, following Java semantics: an explicit
   * `super(...)`/`this(...)` is evaluated as a call; otherwise the superclass
   * no-arg constructor runs first (implicit `super()`).
   */
  runConstructor(cls: string, obj: Extract<Sym, { t: "object" }>, args: Sym[]): void {
    const info = this.index.get(cls);
    if (!info) return;
    this.effects++;
    const ctor = this.index.findConstructor(info.decl.name, args.length);
    const first = ctor?.body?.[0];
    const explicit = first?.k === "expr" && first.expr.k === "call" && !first.expr.target && (first.expr.name === "super" || first.expr.name === "this");
    const parent = info.decl.extends ? this.index.get(info.decl.extends) : undefined;
    if (!explicit && parent) this.runConstructor(parent.decl.name, obj, []);
    if (ctor?.body) this.invoke(info, ctor, obj, args);
  }

  /** Follows a call into a project method (page object / helper) and inlines its steps. */
  invoke(owner: ClassInfo, method: MethodDecl, self: Extract<Sym, { t: "object" }> | undefined, args: Sym[]): Sym {
    if (this.via.length >= MAX_DEPTH) throw new Unsupported("call depth limit reached (recursion?)");
    if (!method.body) throw new Unsupported(`${owner.decl.name}.${method.name}() has no body to follow`);
    const locals = new Map<string, Sym>();
    method.params.forEach((p, i) => {
      locals.set(p.name, p.type.endsWith("...") ? { t: "unknown", reason: "varargs parameter" } : bindParam(args[i], p.name));
    });
    this.effects++;
    this.via.push(`${owner.decl.name}.${method.name}`);
    try {
      const frame: Frame = { cls: owner.decl.name, locals, file: owner.file, method: method.name, ...(self ? { self } : {}) };
      const result = this.runBody(method.body, frame);
      return result ?? (method.returnType === "void" || method.returnType === undefined ? { t: "void" } : { t: "unknown", reason: "method result" });
    } finally {
      this.via.pop();
    }
  }
}

function bindParam(sym: Sym | undefined, name: string): Sym {
  if (!sym) return { t: "unknown", reason: `missing argument '${name}'` };
  if (sym.t === "value" && sym.v.kind === "literal") return { t: "value", v: { ...sym.v, origin: `${sym.v.origin ?? ""} (param ${name})`.trim() } };
  return sym;
}

/** Gives a locator its variable/field name when it has none yet (feeds the locator catalog). */
function nameHint(sym: Sym, name: string, page?: string): Sym {
  if (sym.t === "locator" || sym.t === "element" || sym.t === "elements" || sym.t === "select") {
    return { ...sym, loc: { ...sym.loc, ...(sym.loc.name ? {} : { name }), ...(page && !sym.loc.page ? { page } : {}) } };
  }
  return sym;
}

function snippet(content: string, start: number, end: number): string {
  const text = content.slice(start, end).replace(/\s+/g, " ").trim();
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

