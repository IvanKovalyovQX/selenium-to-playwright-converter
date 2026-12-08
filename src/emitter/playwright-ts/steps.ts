import type { IrCatalogEntry, IrLocator, IrStep, IrValue, IrWait } from "../../ir/types.js";
import { camelCase } from "../../passes/naming.js";
import { describeWait } from "../../passes/waits.js";
import { escapeRegExpExpr, upperFirst } from "./locators.js";
import type { MethodSpec, PageModel } from "./page-model.js";

export interface StepContext {
  page(name: string): PageModel;
  catalog: Map<string, IrCatalogEntry>;
  onUnknown: "comment" | "skip";
  /** Generated values already declared in the current test/hook scope. */
  declared: Set<string>;
  /** Set when a step uses `testData`. */
  usesData: boolean;
  /** Column types of a data-driven test (its steps read `row.<column>`). */
  params?: Map<string, string>;
}

/** Renders one IR step as test-body lines (page-object call + provenance comments). */
export function renderStep(step: IrStep, ctx: StepContext): string[] {
  const ref = `[IR ${step.meta.id}]`;
  if ("unknown" in step) {
    if (ctx.onUnknown === "skip") return [];
    return [`// TODO (migration): ${step.unknown.reason} ${ref}`, `//   original: ${step.unknown.source}`];
  }
  if ("call" in step) {
    if (ctx.onUnknown === "skip") return [];
    return [`// TODO (migration): resolve helper call ${step.call}(...) — not found in the scanned project ${ref}`, `//   original: ${step.meta.source.snippet}`];
  }
  if ("infra" in step) return [`// migration: ${step.infra.reason}`];
  if ("wait" in step && step.class === "redundant") return [`// migration: removed wait ${describeWait(step.wait)} — ${step.meta.caveats[0] ?? "Playwright auto-waits"}`];
  if ("wait" in step && step.class === "unknown") {
    if (ctx.onUnknown === "skip") return [];
    return [`// TODO (migration): ${describeWait(step.wait)} — ${step.meta.caveats.join("; ")} ${ref}`, `//   original: ${step.meta.source.snippet}`];
  }

  const pageName = step.meta.page ?? "AppPage";
  const page = ctx.page(pageName);
  const target = targetOf(step);
  const entry = target?.ref ? ctx.catalog.get(target.ref) : undefined;
  if (entry && !page.locators.includes(entry)) page.locators.push(entry);
  const pre: string[] = [];
  let spec: MethodSpec;
  let args: string[] = [];
  let methodName: string | undefined;

  if ("navigate" in step) {
    methodName = page.openMethod(step.navigate);
  } else {
    const built = buildMethod(step, entry, ctx, pre);
    spec = built.spec;
    args = built.args;
    methodName = page.method(spec);
  }
  const comments = step.meta.caveats.map((c) => `// migration: ${c}`);
  const origin = target?.origin ? ` // ${target.origin}` : "";
  return [...comments, ...pre, `await user.app.${page.property}.${methodName}(${args.join(", ")});${origin}`];
}

function targetOf(step: IrStep): IrLocator | undefined {
  if ("target" in step) return step.target;
  if ("wait" in step) return step.wait.target;
  return undefined;
}

function buildMethod(step: IrStep, entry: IrCatalogEntry | undefined, ctx: StepContext, pre: string[]): { spec: MethodSpec; args: string[] } {
  const N = entry ? upperFirst(entry.name) : "";
  const el = entry ? `this.${entry.name}` : "";
  const value = (v: IrValue | undefined): string[] => (v ? [valueExpr(v, ctx, pre)] : []);
  const typeOf = (v: IrValue | undefined): string => (v?.type === "number" ? "number" : "string");

  if ("action" in step) {
    switch (step.action) {
      case "fill":
        return { spec: { base: `fill${N}`, params: ["value: string"], body: [`await ${el}.fill(value);`] }, args: value(step.value) };
      case "select": {
        const by = step.selectBy ?? "label";
        const call = by === "label" ? "{ label: option }" : by === "index" ? "{ index: option }" : "option";
        const suffix = by === "label" ? "" : by === "index" ? "ByIndex" : "ByValue";
        return { spec: { base: `select${N}${suffix}`, params: [`option: ${by === "index" ? "number" : "string"}`], body: [`await ${el}.selectOption(${call});`] }, args: value(step.value) };
      }
      case "press": {
        const key = step.value?.kind === "literal" ? step.value.value : "Enter";
        return { spec: { base: `press${key.replace(/\W/g, "")}On${N}`, params: [], body: [`await ${el}.press(${JSON.stringify(key)});`] }, args: [] };
      }
      case "goBack":
      case "goForward":
      case "reload":
        return { spec: { base: step.action, params: [], body: [`await this.page.${step.action}();`] }, args: [] };
      default: {
        const pw = { click: "click", doubleClick: "dblclick", clear: "clear", hover: "hover", check: "check", upload: "setInputFiles" }[step.action];
        return { spec: { base: `${step.action}${N}`, params: [], body: [`await ${el}.${pw}();`] }, args: [] };
      }
    }
  }
  if ("assert" in step) return assertMethod(step.assert, N, el, step.attribute, typeOf(step.value), value(step.value));
  if ("wait" in step) return waitMethod(step.wait, N, el, value(step.wait.value));
  throw new Error(`unexpected step ${step.meta.id}`);
}

function assertMethod(kind: string, N: string, el: string, attribute: string | undefined, type: string, args: string[]): { spec: MethodSpec; args: string[] } {
  const exp = (base: string, body: string, param = true): { spec: MethodSpec; args: string[] } => ({
    spec: { base, params: param ? [`expected: ${type}`] : [], body: [body] },
    args: param ? args : [],
  });
  switch (kind) {
    case "textEquals": return exp(`expect${N}Text`, `await expect(${el}).toHaveText(expected);`);
    case "textContains": return exp(`expect${N}ContainsText`, `await expect(${el}).toContainText(expected);`);
    case "valueEquals": return exp(`expect${N}Value`, `await expect(${el}).toHaveValue(expected);`);
    case "attributeEquals": return exp(`expect${N}${upperFirst(camelCase(attribute ?? "attr"))}`, `await expect(${el}).toHaveAttribute(${JSON.stringify(attribute)}, expected);`);
    case "count": return exp(`expect${N}Count`, `await expect(${el}).toHaveCount(expected);`);
    case "visible": return exp(`expect${N}Visible`, `await expect(${el}).toBeVisible();`, false);
    case "hidden": return exp(`expect${N}Hidden`, `await expect(${el}).toBeHidden();`, false);
    case "enabled": return exp(`expect${N}Enabled`, `await expect(${el}).toBeEnabled();`, false);
    case "disabled": return exp(`expect${N}Disabled`, `await expect(${el}).toBeDisabled();`, false);
    case "checked": return exp(`expect${N}Checked`, `await expect(${el}).toBeChecked();`, false);
    case "unchecked": return exp(`expect${N}Unchecked`, `await expect(${el}).not.toBeChecked();`, false);
    case "titleEquals": return exp("expectTitle", "await expect(this.page).toHaveTitle(expected);");
    case "titleContains": return exp("expectTitleContains", `await expect(this.page).toHaveTitle(${escapeRegExpExpr("expected")});`);
    case "urlEquals": return exp("expectUrl", "await expect(this.page).toHaveURL(expected);");
    case "urlContains": return exp("expectUrlContains", "await expect(this.page).toHaveURL((url) => url.href.includes(expected));");
    default: throw new Error(`unsupported check ${kind}`);
  }
}

function waitMethod(wait: IrWait, N: string, el: string, args: string[]): { spec: MethodSpec; args: string[] } {
  const opts = wait.timeoutMs !== undefined ? `{ timeout: ${wait.timeoutMs} }` : "";
  const withOpts = (prefix: string): string => (opts ? `${prefix}, ${opts}` : prefix);
  const m = (base: string, body: string[], param = false): { spec: MethodSpec; args: string[] } => ({
    spec: { base, params: param ? ["expected: string"] : [], body },
    args: param ? args : [],
  });
  switch (wait.kind) {
    case "visible": return m(`waitFor${N}Visible`, [`await expect(${el}).toBeVisible(${opts});`]);
    case "present": return m(`waitFor${N}Attached`, [`await expect(${el}).toBeAttached(${opts});`]);
    case "clickable": return m(`waitFor${N}Clickable`, [`await expect(${el}).toBeVisible(${opts});`, `await expect(${el}).toBeEnabled(${opts});`]);
    case "invisible": return m(`waitFor${N}Hidden`, [`await expect(${el}).toBeHidden(${opts});`]);
    case "textPresent": return m(`waitFor${N}Text`, [`await expect(${el}).toContainText(${withOpts("expected")});`], true);
    case "urlContains": return m("waitForUrlContains", [`await expect(this.page).toHaveURL(${withOpts("(url) => url.href.includes(expected)")});`], true);
    case "urlEquals": return m("waitForUrl", [`await expect(this.page).toHaveURL(${withOpts("expected")});`], true);
    case "titleEquals": return m("waitForTitle", [`await expect(this.page).toHaveTitle(${withOpts("expected")});`], true);
    case "titleContains": return m("waitForTitleContains", [`await expect(this.page).toHaveTitle(${withOpts(escapeRegExpExpr("expected"))});`], true);
    default: throw new Error(`wait ${wait.kind} cannot be converted`);
  }
}

function valueExpr(v: IrValue, ctx: StepContext, pre: string[]): string {
  if (v.kind === "dataset") {
    ctx.usesData = true;
    if (!v.parts) return `testData.${v.value}`;
    const local = `generated${upperFirst(v.value)}`;
    if (!ctx.declared.has(local)) {
      ctx.declared.add(local);
      pre.push(`const ${local} = testData.${v.value}(); // generated per run, as in the source`);
    }
    return local;
  }
  if (v.kind === "param") {
    const column = ctx.params?.get(v.value);
    if (!column) throw new Error(`unbound parameter ${v.value}`);
    const expr = `row.${v.value}`;
    return column !== (v.type ?? "string") && v.type === "string" ? `String(${expr})` : expr;
  }
  return v.type === "number" || v.type === "boolean" ? v.value : JSON.stringify(v.value);
}
