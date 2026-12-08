import type { IrValue } from "../../ir/types.js";
import type { Expr } from "../java/ast.js";
import { exprText } from "../java/expressions.js";
import { assertCall, assertThatCall, isAssertion, matcherFactory } from "./assertions.js";
import { actionsCall, elementCall, elementsCall, selectCall } from "./element-api.js";
import type { Evaluator, Frame } from "./evaluator.js";
import { asValue, Unsupported, type Sym } from "./symbols.js";
import { generated } from "./values.js";
import { byLocator, driverCall, durationCall, expectedCondition, manageCall, navCall, waitCall } from "./webdriver-api.js";

type CallExpr = Extract<Expr, { k: "call" }>;

const ASSERT_CLASSES = new Set(["Assert", "Assertions", "AssertJUnit", "MatcherAssert"]);
const CONDITION_NAMES = new Set([
  "visibilityOfElementLocated", "visibilityOf", "visibilityOfAllElementsLocatedBy", "elementToBeClickable",
  "presenceOfElementLocated", "invisibilityOfElementLocated", "invisibilityOf", "textToBePresentInElementLocated",
  "textToBePresentInElement", "urlContains", "urlToBe", "titleIs", "titleContains",
]);

/** Routes a method call to the right mapper by what its target evaluates to. */
export function dispatchCall(ev: Evaluator, e: CallExpr, frame: Frame): Sym {
  if (!e.target) return unqualifiedCall(ev, e, frame);
  const target = ev.eval(e.target, frame);
  const args = e.args.map((a) => ev.eval(a, frame));
  const { name } = e;
  switch (target.t) {
    case "driver":
      return driverCall(ev, name, args);
    case "nav":
      return navCall(ev, name, args);
    case "manage":
      return manageCall(ev, name, args);
    case "element":
      return elementCall(ev, target.loc, name, args);
    case "elements":
      return elementsCall(target.loc, name);
    case "wait":
      return waitCall(ev, target, name, args);
    case "select":
      return selectCall(ev, target.loc, name, args);
    case "actions":
      return actionsCall(ev, target, name, args);
    case "assertThat":
      return assertThatCall(ev, target.actual, name, args);
    case "classRef":
      return staticCall(ev, target.cls, e, args);
    case "object": {
      const found = ev.index.findMethod(target.cls, name, args.length);
      if (found) return ev.invoke(found.owner, found.method, target, args);
      return unresolvedCall(ev, `${target.cls}.${name}`, e, args);
    }
    case "infra":
      ev.infra(target.what.startsWith("System.") ? `${target.what}.${name}() removed (logging)` : `${target.what}.${name}() removed — configure the browser in playwright.config.ts`);
      return target;
    case "query":
      return queryCall(target.q, name, args);
    case "value":
      return valueCall(target.v, name, args);
    case "unknown":
      throw Unsupported.from(target);
    default:
      throw new Unsupported(`.${name}() on ${target.t} is not converted automatically`);
  }
}

function unqualifiedCall(ev: Evaluator, e: CallExpr, frame: Frame): Sym {
  const args = e.args.map((a) => ev.eval(a, frame));
  if ((e.name === "super" || e.name === "this") && frame.self) {
    const owner = ev.index.get(frame.cls);
    const target = e.name === "this" ? owner : owner?.decl.extends ? ev.index.get(owner.decl.extends) : undefined;
    if (target) {
      ev.runConstructor(target.decl.name, frame.self, args);
      return { t: "void" };
    }
  }
  const found = ev.index.findMethod(frame.self?.cls ?? frame.cls, e.name, args.length);
  if (found) {
    const isStatic = found.method.modifiers.includes("static");
    return ev.invoke(found.owner, found.method, isStatic ? undefined : frame.self, args);
  }
  if (isAssertion(e.name)) return assertCall(ev, e.name, args);
  if (CONDITION_NAMES.has(e.name)) return expectedCondition(e.name, args);
  const matcher = matcherFactory(e.name, args);
  if (matcher) return matcher;
  return unresolvedCall(ev, e.name, e, args);
}

function staticCall(ev: Evaluator, cls: string, e: CallExpr, args: Sym[]): Sym {
  const { name } = e;
  if (cls === "By") return byLocator(name, args);
  if (cls === "ExpectedConditions") return expectedCondition(name, args);
  if (cls === "Duration") return durationCall(name, args);
  if (ASSERT_CLASSES.has(cls)) return assertCall(ev, name, args);
  if (cls === "Thread" && name === "sleep") {
    const ms = asValue(args[0] as Sym, "sleep duration");
    ev.emit({ wait: { kind: "sleep", ...(ms.type === "number" ? { timeoutMs: Number(ms.value) } : {}) }, class: "unknown" });
    return { t: "void" };
  }
  if (cls === "System" && (name === "currentTimeMillis" || name === "nanoTime")) return { t: "value", v: generated("timestamp", ev) };
  if (cls === "UUID" && name === "randomUUID") return { t: "value", v: generated("uuid", ev) };
  if (cls === "String" && name === "valueOf") {
    const v = asValue(args[0] as Sym, "String.valueOf argument");
    return { t: "value", v: { ...v, type: "string" } };
  }
  if (cls === "Matchers" || cls === "CoreMatchers") {
    const matcher = matcherFactory(name, args);
    if (matcher) return matcher;
    throw new Unsupported(`Hamcrest ${name}() is not supported`);
  }
  if (cls === "PageFactory") {
    ev.infra("PageFactory.initElements removed — page-object locators become Playwright locators");
    return { t: "void" };
  }
  if (cls === "WebDriverManager") return { t: "infra", what: "WebDriverManager" };
  const info = ev.index.get(cls);
  if (info) {
    const found = ev.index.findMethod(info.decl.name, name, args.length);
    if (found) return ev.invoke(found.owner, found.method, undefined, args);
  }
  return unresolvedCall(ev, `${cls}.${name}`, e, args);
}

function queryCall(q: Extract<Sym, { t: "query" }>["q"], name: string, args: Sym[]): Sym {
  if (name === "trim" || name === "toString") return { t: "query", q };
  if (name === "contains") return { t: "contains", q, v: asValue(args[0] as Sym, "contains argument") };
  if (name === "equals") return { t: "equals", q, v: asValue(args[0] as Sym, "equals argument") };
  throw new Unsupported(`.${name}() on a page value is not converted automatically`);
}

function valueCall(v: IrValue, name: string, args: Sym[]): Sym {
  if (name === "toString") return { t: "value", v };
  if (name === "trim" && v.kind === "literal") return { t: "value", v: { ...v, value: v.value.trim() } };
  const arg = args[0];
  if (name === "equals" && arg?.t === "query") return { t: "equals", q: arg.q, v };
  throw new Unsupported(`.${name}() on a value is not converted automatically`);
}

/** A helper/util call the converter cannot follow: carried as an IR `call` for review. */
function unresolvedCall(ev: Evaluator, name: string, e: CallExpr, args: Sym[]): Sym {
  const values: IrValue[] = args.map((s, i) => (s.t === "value" ? s.v : { kind: "param", value: exprText(e.args[i] as Expr) }));
  ev.emit({ call: name, args: values }, { caveats: [`${name}() is not defined in the scanned project (or is not a supported API)`] });
  return { t: "unknown", reason: `uses the result of ${name}(), which was not converted`, rootId: ev.lastStepId() };
}
