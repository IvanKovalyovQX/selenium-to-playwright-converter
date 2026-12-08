import type { CheckKind, IrValue } from "../../ir/types.js";
import { Unsupported, type EvalContext, type Query, type Sym } from "./symbols.js";

/** JUnit 4/5, TestNG, Hamcrest and AssertJ assertions → IR `assert` steps. */

const ASSERT_METHODS = new Set(["assertEquals", "assertTrue", "assertFalse", "assertThat"]);

export function isAssertion(name: string): boolean {
  return ASSERT_METHODS.has(name) || name === "assertNotEquals" || name === "fail" || name.startsWith("assertNot") || name === "assertNull";
}

export function assertCall(ctx: EvalContext, name: string, args: Sym[]): Sym {
  const junit4 = ctx.testFramework === "junit4";
  switch (name) {
    case "assertEquals": {
      if (args.length < 2 || args.length > 3) throw new Unsupported("assertEquals with unexpected arity");
      const [message, a, b] = args.length === 3 ? (junit4 ? [args[0], args[1], args[2]] : [args[2], args[0], args[1]]) : [undefined, args[0], args[1]];
      equalsCheck(ctx, a as Sym, b as Sym, messageCaveat(message));
      return { t: "void" };
    }
    case "assertTrue":
    case "assertFalse": {
      const [message, cond] = args.length === 2 ? (junit4 ? [args[0], args[1]] : [args[1], args[0]]) : [undefined, args[0]];
      boolCheck(ctx, cond as Sym, name === "assertTrue", messageCaveat(message));
      return { t: "void" };
    }
    case "assertThat": {
      if (args.length === 1) return { t: "assertThat", actual: args[0] as Sym };
      const [message, actual, matcher] = args.length === 3 ? [args[0], args[1], args[2]] : [undefined, args[0], args[1]];
      if (matcher?.t !== "matcher") throw new Unsupported("Hamcrest matcher is not supported");
      matcherCheck(ctx, actual as Sym, matcher, messageCaveat(message));
      return { t: "void" };
    }
    default:
      throw new Unsupported(`${name}() is not converted automatically`);
  }
}

/** Hamcrest matcher factories (`equalTo`, `is`, `containsString`). */
export function matcherFactory(name: string, args: Sym[]): Sym | undefined {
  const arg = args[0];
  if ((name === "equalTo" || name === "is") && arg?.t === "value") return { t: "matcher", kind: "equals", v: arg.v };
  if (name === "is" && arg?.t === "matcher") return arg;
  if (name === "containsString" && arg?.t === "value") return { t: "matcher", kind: "contains", v: arg.v };
  return undefined;
}

/** AssertJ: `assertThat(actual).isEqualTo(x)` etc. */
export function assertThatCall(ctx: EvalContext, actual: Sym, name: string, args: Sym[]): Sym {
  const arg = args[0];
  switch (name) {
    case "isEqualTo":
      equalsCheck(ctx, actual, arg as Sym, []);
      return { t: "void" };
    case "contains":
      if (arg?.t !== "value") throw new Unsupported("AssertJ contains() with a non-constant value");
      matcherCheck(ctx, actual, { t: "matcher", kind: "contains", v: arg.v }, []);
      return { t: "void" };
    case "isTrue":
    case "isFalse":
      boolCheck(ctx, actual, name === "isTrue", []);
      return { t: "void" };
    case "as":
    case "describedAs":
      return { t: "assertThat", actual };
    default:
      throw new Unsupported(`AssertJ ${name}() is not converted automatically`);
  }
}

function messageCaveat(message: Sym | undefined): string[] {
  if (message?.t === "value") return [`assertion message: ${JSON.stringify(message.v.value)}`];
  return [];
}

function matcherCheck(ctx: EvalContext, actual: Sym, matcher: Extract<Sym, { t: "matcher" }>, caveats: string[]): void {
  if (matcher.kind === "equals" && matcher.v) return equalsCheck(ctx, actual, { t: "value", v: matcher.v }, caveats);
  if (matcher.kind === "contains" && matcher.v && actual.t === "query") {
    return boolCheck(ctx, { t: "contains", q: actual.q, v: matcher.v }, true, caveats);
  }
  throw new Unsupported("assertion does not read page state in a supported way");
}

function equalsCheck(ctx: EvalContext, a: Sym, b: Sym, caveats: string[]): void {
  const [query, value] = a.t === "query" ? [a.q, b] : b.t === "query" ? [b.q, a] : [undefined, undefined];
  if (!query || value?.t !== "value") {
    const unknown = [a, b].find((s) => s.t === "unknown");
    throw unknown?.t === "unknown" ? Unsupported.from(unknown) : new Unsupported("assertion compares values that are not read from the page");
  }
  checkFromQuery(ctx, query, value.v, caveats);
}

const EQUALS_KIND: Partial<Record<Query["kind"], CheckKind>> = {
  text: "textEquals", value: "valueEquals", attribute: "attributeEquals", title: "titleEquals", url: "urlEquals", count: "count",
};

function checkFromQuery(ctx: EvalContext, q: Query, v: IrValue, caveats: string[]): void {
  if (q.kind === "displayed" || q.kind === "enabled" || q.kind === "selected") {
    if (v.type !== "boolean") throw new Unsupported(`comparing ${q.kind} with a non-boolean`);
    return boolCheck(ctx, { t: "query", q }, v.value === "true", caveats);
  }
  const kind = EQUALS_KIND[q.kind] as CheckKind;
  ctx.emit(
    { assert: kind, ...(q.loc ? { target: q.loc } : {}), value: v, ...(q.attribute ? { attribute: q.attribute } : {}) },
    { caveats },
  );
}

function boolCheck(ctx: EvalContext, sym: Sym, expected: boolean, caveats: string[]): void {
  if (sym.t === "not") return boolCheck(ctx, sym.inner, !expected, caveats);
  if (sym.t === "query" && sym.q.loc) {
    const pairs: Partial<Record<Query["kind"], [CheckKind, CheckKind]>> = {
      displayed: ["visible", "hidden"], enabled: ["enabled", "disabled"], selected: ["checked", "unchecked"],
    };
    const pair = pairs[sym.q.kind];
    if (pair) {
      const extra = sym.q.kind === "displayed" && !expected ? ["Selenium isDisplayed()==false also passes when the element is absent; toBeHidden() matches that"] : [];
      ctx.emit({ assert: expected ? pair[0] : pair[1], target: sym.q.loc }, { caveats: [...caveats, ...extra] });
      return;
    }
  }
  if (sym.t === "contains" && expected) {
    const kind = ({ text: "textContains", url: "urlContains", title: "titleContains" } as const)[sym.q.kind as "text"];
    if (kind) {
      ctx.emit({ assert: kind, ...(sym.q.loc ? { target: sym.q.loc } : {}), value: sym.v }, { caveats });
      return;
    }
  }
  if (sym.t === "equals" && expected) return checkFromQuery(ctx, sym.q, sym.v, caveats);
  if (sym.t === "unknown") throw Unsupported.from(sym);
  throw new Unsupported("boolean assertion on an expression that is not a supported page check");
}
