import type { HookKind, IrHook, IrParameters, IrStep, IrSuite, IrTest, IrTestFile } from "../../ir/types.js";
import { dataRows } from "./data-rows.js";
import type { Annotation, Expr, MethodDecl } from "../java/ast.js";
import type { FrameworkParser, SourceFile } from "../types.js";
import { Evaluator, type Frame } from "./evaluator.js";
import { annotation, HOOK_ANNOTATIONS, isTestMethod, ProjectIndex, type ClassInfo } from "./project.js";
import type { Sym } from "./symbols.js";

/** Selenium (Java bindings) → IR. Parses with a built-in Java parser; nothing is executed. */
export const seleniumJavaParser: FrameworkParser = {
  id: "selenium-java",
  label: "Selenium WebDriver (Java; JUnit 4/5, TestNG)",
  extensions: [".java"],
  parse(files: SourceFile[], sourceRoot: string): IrSuite {
    const index = new ProjectIndex(files);
    const testClasses = [...index.classes.values()]
      .filter((c) => index.isTestClass(c) && !c.decl.methods.every((m) => m.modifiers.includes("abstract")))
      .sort((a, b) => a.file.path.localeCompare(b.file.path) || a.decl.line - b.decl.line);
    const hierarchy = new Set(testClasses.flatMap((c) => index.hierarchy(c.decl.name).map((h) => h.decl.name)));
    return {
      framework: "selenium-java",
      sourceRoot,
      files: testClasses.map((c) => convertClass(index, c, (cls) => hierarchy.has(cls))),
      catalog: [],
      dataset: [],
      transformations: [],
      parseErrors: index.parseErrors,
    };
  },
};

function convertClass(index: ProjectIndex, info: ClassInfo, isTestHierarchy: (cls: string) => boolean): IrTestFile {
  const ev = new Evaluator(index, index.testFramework(info), isTestHierarchy);
  const cls = info.decl.name;
  const hookMethods = collectHooks(index, cls);
  const newSelf = (): Extract<Sym, { t: "object" }> => ({ t: "object", cls, fields: new Map() });
  const run = (owner: ClassInfo, method: MethodDecl, self: Extract<Sym, { t: "object" }>, params?: IrParameters): void => {
    const frame: Frame = { cls: owner.decl.name, self, locals: new Map(), file: owner.file, method: method.name };
    method.params.forEach((p, i) => {
      // Data-driven columns become `param` values (one run per row); otherwise the parameter stays flagged.
      const sym: Sym = params
        ? { t: "value", v: { kind: "param", value: p.name, type: params.types[i] ?? "string", origin: params.source } }
        : { t: "unknown", reason: `test parameter '${p.name}' (data-driven input whose rows are not literal in the source)` };
      frame.locals.set(p.name, sym);
    });
    ev.runBody(method.body ?? [], frame);
  };

  const hookSelf = newSelf();
  const hooks: IrHook[] = hookMethods.map(({ kind, owner, method }) => ({
    kind,
    name: `${owner.decl.name}.${method.name}`,
    steps: postProcess(ev.collect(`${cls}@${method.name}`, () => run(owner, method, hookSelf))),
  }));

  const tests: IrTest[] = info.decl.methods.filter(isTestMethod).map((method) => {
    const self = newSelf();
    // Replay setup hooks silently so fields they assign (page objects, waits) are known in the test body.
    ev.collect("", () => hookMethods.filter((h) => h.kind.startsWith("before")).forEach((h) => run(h.owner, h.method, self)));
    const params = method.params.length ? dataRows(index, info, method) : undefined;
    const steps = postProcess(ev.collect(`${cls}.${method.name}`, () => run(info, method, self, params)));
    const test: IrTest = { name: testTitle(method), sourceName: method.name, hooks: [], steps };
    if (params) test.parameters = params;
    const tags = testTags(method.annotations);
    if (tags.length) test.tags = tags;
    if (isSkipped(method.annotations)) test.skipped = true;
    return test;
  });

  return { name: cls, title: groupTitle(info), sourceFile: info.file.path, hooks, tests };
}

function collectHooks(index: ProjectIndex, cls: string): { kind: HookKind; owner: ClassInfo; method: MethodDecl }[] {
  const chain = index.hierarchy(cls);
  const found: { kind: HookKind; owner: ClassInfo; method: MethodDecl; depth: number }[] = [];
  chain.forEach((owner, depth) => {
    for (const method of owner.decl.methods) {
      const a = method.annotations.find((x) => HOOK_ANNOTATIONS[x.name]);
      if (!a || !method.body) continue;
      if (found.some((f) => f.method.name === method.name)) continue; // overridden in a subclass
      found.push({ kind: HOOK_ANNOTATIONS[a.name] as HookKind, owner, method, depth });
    }
  });
  const order: HookKind[] = ["beforeAll", "beforeEach", "afterEach", "afterAll"];
  return found.sort((a, b) => {
    const byKind = order.indexOf(a.kind) - order.indexOf(b.kind);
    if (byKind) return byKind;
    // JUnit/TestNG: superclass "before" hooks run first, superclass "after" hooks run last.
    return a.kind.startsWith("before") ? b.depth - a.depth : a.depth - b.depth;
  });
}

/** Merges `clear()` + `sendKeys()` on the same element into one `fill`. */
function postProcess(steps: IrStep[]): IrStep[] {
  const out: IrStep[] = [];
  for (const step of steps) {
    const prev = out[out.length - 1];
    if (prev && "action" in prev && prev.action === "clear" && "action" in step && step.action === "fill" &&
      prev.target?.strategy === step.target?.strategy && prev.target?.value === step.target?.value) {
      step.meta.caveats.push("clear() + sendKeys() merged into fill()");
      out[out.length - 1] = step;
      continue;
    }
    if ("action" in step && step.action === "fill" && !step.meta.caveats.some((c) => c.includes("merged"))) {
      step.meta.caveats.push("sendKeys() → fill() (fill replaces the field value instead of appending)");
    }
    out.push(step);
  }
  return out;
}

function stringArg(a: Annotation | undefined, key: string): string | undefined {
  const e: Expr | undefined = a?.args[key];
  return e?.k === "lit" && e.type === "string" ? e.value : undefined;
}

function testTitle(method: MethodDecl): string {
  const explicit = stringArg(annotation(method.annotations, "DisplayName"), "value") ?? stringArg(annotation(method.annotations, "Test"), "description");
  return explicit ?? humanize(method.name.replace(/^test(?=[A-Z_])/, "").replace(/^_/, ""));
}

function groupTitle(info: ClassInfo): string {
  const explicit = stringArg(annotation(info.decl.annotations, "DisplayName"), "value");
  return explicit ?? humanize(info.decl.name.replace(/Tests?$|^Test(?=[A-Z])/g, "") || info.decl.name, true);
}

export function humanize(name: string, capitalize = false): string {
  const words = name.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").trim().split(/\s+/);
  const text = words.map((w, i) => (i === 0 && capitalize ? w : /^[A-Z0-9]+$/.test(w) && w.length > 1 ? w : w.toLowerCase())).join(" ");
  return capitalize ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function testTags(annotations: Annotation[]): string[] {
  const tags: string[] = [];
  for (const a of annotations) {
    if (a.name === "Tag") tags.push(...literals(a.args["value"]));
    if (a.name === "Test") tags.push(...literals(a.args["groups"]));
  }
  return [...new Set(tags)].map((t) => `@${t.replace(/\s+/g, "-")}`);
}

function literals(e: Expr | undefined): string[] {
  if (!e) return [];
  if (e.k === "lit" && e.type === "string") return [e.value];
  if (e.k === "arrayInit") return e.elements.flatMap(literals);
  return [];
}

function isSkipped(annotations: Annotation[]): boolean {
  if (annotations.some((a) => a.name === "Disabled" || a.name === "Ignore")) return true;
  const enabled = annotation(annotations, "Test")?.args["enabled"];
  return enabled?.k === "lit" && enabled.value === "false";
}
