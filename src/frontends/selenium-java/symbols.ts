import type { Confidence, IrLocator, IrStep, IrValue, IrWait } from "../../ir/types.js";

/** What a source expression evaluates to, symbolically (nothing is executed). */
export type QueryKind = "text" | "attribute" | "value" | "displayed" | "enabled" | "selected" | "title" | "url" | "count";

export interface Query {
  kind: QueryKind;
  loc?: IrLocator;
  attribute?: string;
}

export interface ActionOp {
  op: "hover" | "click" | "doubleClick";
  loc?: IrLocator;
}

export type Sym =
  | { t: "driver" }
  | { t: "locator"; loc: IrLocator }
  | { t: "element"; loc: IrLocator }
  | { t: "elements"; loc: IrLocator }
  | { t: "value"; v: IrValue }
  | { t: "query"; q: Query }
  | { t: "contains"; q: Query; v: IrValue }
  | { t: "equals"; q: Query; v: IrValue }
  | { t: "not"; inner: Sym }
  | { t: "wait"; timeoutMs?: number }
  | { t: "condition"; wait: IrWait; returns: Sym }
  | { t: "select"; loc: IrLocator }
  | { t: "actions"; ops: ActionOp[] }
  | { t: "matcher"; kind: "equals" | "contains" | "true" | "false"; v?: IrValue }
  | { t: "assertThat"; actual: Sym }
  | { t: "object"; cls: string; fields: Map<string, Sym> }
  | { t: "classRef"; cls: string }
  | { t: "key"; key: string }
  | { t: "nav" }
  | { t: "manage" }
  | { t: "infra"; what: string }
  | { t: "void" }
  | { t: "unknown"; reason: string; rootId?: string };

/** Thrown when a construct cannot be modelled: the whole statement becomes an `unknown` step. */
export class Unsupported extends Error {
  /** IR id of the earlier unconverted step this failure stems from, if any. */
  constructor(message: string, readonly rootId?: string) {
    super(message);
  }

  static from(sym: { reason: string; rootId?: string }): Unsupported {
    return new Unsupported(sym.reason, sym.rootId);
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type StepBody = DistributiveOmit<IrStep, "meta">;

export interface EmitOptions {
  confidence?: Confidence;
  caveats?: string[];
  dependsOn?: string;
}

/** What the WebDriver/assertion mappers need from the evaluator. */
export interface EvalContext {
  emit(step: StepBody, opts?: EmitOptions): void;
  infra(reason: string): void;
  /** Provenance for values, e.g. `CartTest.addEmptyCoupon`. */
  origin(): string;
  testFramework: "junit4" | "junit5" | "testng";
}

export function literal(value: string, origin: string, type: IrValue["type"] = "string"): IrValue {
  return { kind: "literal", value, type, origin };
}

export function asValue(sym: Sym, what: string): IrValue {
  if (sym.t === "value") return sym.v;
  if (sym.t === "unknown") throw Unsupported.from(sym);
  throw new Unsupported(`${what} is not a constant value (${sym.t})`);
}

export function asLocator(sym: Sym, what: string): IrLocator {
  if (sym.t === "locator" || sym.t === "element" || sym.t === "elements" || sym.t === "select") return sym.loc;
  if (sym.t === "unknown") throw Unsupported.from(sym);
  throw new Unsupported(`${what} does not resolve to a locator (${sym.t})`);
}

export function locatorText(loc: IrLocator): string {
  return loc.origin ?? `${loc.strategy}=${loc.value}`;
}
