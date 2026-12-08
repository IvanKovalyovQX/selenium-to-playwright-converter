import type { IrDatasetEntry, IrStep, IrSuite, IrValue } from "../ir/types.js";
import { camelCase, uniqueName } from "./naming.js";

/**
 * Value & dataset extraction (spec §7.3): hardcoded values used for input or
 * verification move to `data/` deterministically. A fixed value stays fixed —
 * it is never randomized; only source-generated values are generated.
 */
export function extractDataset(suite: IrSuite): void {
  const byIdentity = new Map<string, IrDatasetEntry>();
  const taken = new Set<string>();
  for (const file of suite.files) {
    const visit = (steps: IrStep[]): void => {
      for (const step of steps) {
        const base = purposeKey(step);
        const holder: { value?: IrValue } | undefined = "wait" in step ? step.wait : "action" in step || "assert" in step ? step : undefined;
        if (!base || !holder?.value) continue;
        const value = holder.value;
        if (value.kind !== "literal" && value.kind !== "generated") continue;
        const identity = value.kind === "generated" ? `gen|${value.ref}` : `${base}|${value.type}|${value.value}`;
        let entry = byIdentity.get(identity);
        if (!entry) {
          entry = { key: uniqueName(base, taken), value: { ...value }, provenance: [] };
          byIdentity.set(identity, entry);
        }
        const what = value.kind === "generated" ? `generated ${value.value}` : JSON.stringify(value.value);
        const param = /\(param \w+\)/.exec(value.origin ?? "")?.[0];
        entry.provenance.push(param ? `${step.meta.id} ${param}` : step.meta.id);
        suite.transformations.push({ kind: "dataset", stepId: step.meta.id, detail: `${what} → testData.${entry.key}` });
        holder.value = toDatasetRef(entry.key, value);
      }
    };
    file.hooks.forEach((h) => visit(h.steps));
    file.tests.forEach((t) => visit(t.steps));
    for (const test of file.tests.filter((t) => t.parameters)) {
      const p = test.parameters as NonNullable<typeof test.parameters>;
      const key = uniqueName(`${camelCase(test.sourceName, 6)}Rows`, taken);
      p.datasetKey = key;
      byIdentity.set(`rows|${file.name}|${test.sourceName}`, {
        key,
        value: { kind: "literal", value: `${p.rows.length} rows`, origin: p.source },
        rows: { names: p.names, rows: p.rows },
        provenance: [`${file.name}.${test.sourceName} ${p.source}`],
      });
      suite.transformations.push({ kind: "dataset", detail: `${p.source} (${p.rows.length} rows) → testData.${key}; test runs once per row` });
    }
  }
  suite.dataset = [...byIdentity.values()];
}

function toDatasetRef(key: string, v: IrValue): IrValue {
  const ref: IrValue = { kind: "dataset", value: key, original: v.value };
  if (v.type) ref.type = v.type;
  if (v.origin) ref.origin = v.origin;
  if (v.parts) ref.parts = v.parts;
  if (v.ref) ref.ref = v.ref;
  return ref;
}

function purposeKey(step: IrStep): string | undefined {
  if ("action" in step) {
    const name = step.target?.name;
    if (!name) return undefined;
    if (step.action === "fill") return name;
    if (step.action === "select") return `${name}Option`;
    return undefined;
  }
  if ("assert" in step) {
    const name = step.target?.name ?? "page";
    switch (step.assert) {
      case "textEquals":
      case "textContains":
        return `${name}Text`;
      case "valueEquals":
        return `${name}Value`;
      case "attributeEquals":
        return `${name}${camelCase(step.attribute ?? "attr").replace(/^./, (c) => c.toUpperCase())}`;
      case "count":
        return `${name}Count`;
      case "titleEquals":
      case "titleContains":
        return "pageTitle";
      case "urlEquals":
      case "urlContains":
        return "pageUrl";
      default:
        return undefined;
    }
  }
  if ("wait" in step && step.wait.value && step.class === "meaningful") {
    return step.wait.target?.name ? `${step.wait.target.name}Text` : step.wait.kind.startsWith("title") ? "pageTitle" : "pageUrl";
  }
  return undefined;
}
