import type { GeneratorKind, IrValue, ValuePart } from "../../ir/types.js";
import { asValue, Unsupported, type Sym } from "./symbols.js";

interface ValueContext {
  origin(): string;
  newGeneratedRef(): string;
}

export function evalOperand(sym: Sym): IrValue {
  return asValue(sym, "operand");
}

export function generated(kind: GeneratorKind, ctx: ValueContext): IrValue {
  const parts: ValuePart[] = [{ generate: kind }];
  return { kind: "generated", type: "string", value: describeParts(parts), parts, origin: ctx.origin(), ref: ctx.newGeneratedRef() };
}

/** Java `a + b` on values: number addition, string concatenation, or a generated template. */
export function concatValues(a: IrValue, b: IrValue, ctx: ValueContext): IrValue {
  if (a.kind === "literal" && b.kind === "literal") {
    if (a.type === "number" && b.type === "number") {
      return { kind: "literal", type: "number", value: String(Number(a.value) + Number(b.value)), origin: ctx.origin() };
    }
    return { kind: "literal", type: "string", value: a.value + b.value, origin: a.origin ?? ctx.origin() };
  }
  const parts = mergeParts([...partsOf(a), ...partsOf(b)]);
  return { kind: "generated", type: "string", value: describeParts(parts), parts, origin: ctx.origin(), ref: ctx.newGeneratedRef() };
}

function partsOf(v: IrValue): ValuePart[] {
  if (v.kind === "generated" && v.parts) return v.parts;
  if (v.kind === "literal") return [{ literal: v.value }];
  throw new Unsupported(v.kind === "param" ? `builds a value from data-driven parameter '${v.value}' — not converted automatically` : `cannot concatenate value of kind ${v.kind}`);
}

function mergeParts(parts: ValuePart[]): ValuePart[] {
  const out: ValuePart[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && "literal" in last && "literal" in p) out[out.length - 1] = { literal: last.literal + p.literal };
    else out.push(p);
  }
  return out;
}

export function describeParts(parts: ValuePart[]): string {
  return parts.map((p) => ("literal" in p ? JSON.stringify(p.literal) : `${p.generate}()`)).join(" + ");
}
