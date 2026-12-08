import type { IrDatasetEntry, IrStep, IrSuite, IrValue } from "../ir/types.js";
import { camelCase, uniqueName } from "./naming.js";

/**
 * Value & dataset extraction (spec §7.3): hardcoded values used for input or
 * verification move to `data/` deterministically. A fixed value stays fixed —
 * it is never randomized; only source-generated values are generated.
 */
export function extractDataset(suite: IrSuite): void {
  const found = suite.files.map((file) => collectValues([...file.hooks.flatMap((h) => h.steps), ...file.tests.flatMap((t) => t.steps)]));
  const taken = new Set<string>();
  const keys = datasetKeys(found.flat(), taken);
  const byIdentity = new Map<string, IrDatasetEntry>();
  suite.files.forEach((file, i) => {
    for (const { step, holder, identity } of found[i] ?? []) {
      const value = holder.value as IrValue;
      let entry = byIdentity.get(identity);
      if (!entry) {
        entry = { key: keys.get(identity) as string, value: { ...value }, provenance: [] };
        byIdentity.set(identity, entry);
      }
      const what = value.kind === "generated" ? `generated ${value.value}` : JSON.stringify(value.value);
      const param = /\(param \w+\)/.exec(value.origin ?? "")?.[0];
      entry.provenance.push(param ? `${step.meta.id} ${param}` : step.meta.id);
      suite.transformations.push({ kind: "dataset", stepId: step.meta.id, detail: `${what} → testData.${entry.key}` });
      holder.value = toDatasetRef(entry.key, value);
    }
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
  });
  suite.dataset = [...byIdentity.values()];
}

interface FoundValue {
  step: IrStep;
  holder: { value?: IrValue };
  base: string;
  identity: string;
}

/** Every literal/generated value used for input or verification, in source order. */
function collectValues(steps: IrStep[]): FoundValue[] {
  const found: FoundValue[] = [];
  for (const step of steps) {
    const base = purposeKey(step);
    const holder: { value?: IrValue } | undefined = "wait" in step ? step.wait : "action" in step || "assert" in step ? step : undefined;
    const value = holder?.value;
    if (!base || !holder || !value || (value.kind !== "literal" && value.kind !== "generated")) continue;
    const identity = value.kind === "generated" ? `gen|${value.ref}` : `${base}|${value.type}|${value.value}`;
    found.push({ step, holder, base, identity });
  }
  return found;
}

/**
 * Dataset key per value identity. A purpose with one value keeps the purpose name
 * (`headingText`); when one purpose has several text values, each is named after its
 * value (`headingInstallation`, `headingReleaseNotes`) instead of a counter.
 * Numbers, booleans, generated values and values without readable words keep `base2`, `base3`…
 */
function datasetKeys(found: FoundValue[], taken: Set<string>): Map<string, string> {
  const distinct = new Map<string, FoundValue>();
  for (const f of found) if (!distinct.has(f.identity)) distinct.set(f.identity, f);
  const textValuesPerBase = new Map<string, number>();
  for (const f of distinct.values()) if (isText(f)) textValuesPerBase.set(f.base, (textValuesPerBase.get(f.base) ?? 0) + 1);
  const keys = new Map<string, string>();
  for (const [identity, f] of distinct) {
    const words = isText(f) && (textValuesPerBase.get(f.base) ?? 0) > 1 ? valueWords(String(f.holder.value?.value)) : "";
    keys.set(identity, uniqueName(words ? `${f.base.replace(/(?<=.)Text$/, "")}${words}` : f.base, taken));
  }
  return keys;
}

function isText(f: FoundValue): boolean {
  const v = f.holder.value;
  return v?.kind === "literal" && (v.type ?? "string") === "string";
}

const FILLER_WORDS = new Set(["a", "an", "the", "is", "are", "was", "be", "of", "to", "for", "and", "or", "in", "on", "at"]);

/**
 * `"Release notes"` → `ReleaseNotes`, `"/docs/intro"` → `DocsIntro`, `"Coupon is not valid"` → `CouponNotValid`:
 * first 4 meaningful ASCII words, accents stripped. A value without letters (`"$42.00"`) gives `""` (numbered key).
 */
function valueWords(text: string): string {
  const words = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (!words.some((w) => /[A-Za-z]/.test(w))) return "";
  const meaningful = words.filter((w) => !FILLER_WORDS.has(w.toLowerCase()));
  return (meaningful.length ? meaningful : words)
    .slice(0, 4)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join("");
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
