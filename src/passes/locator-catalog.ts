import type { IrCatalogEntry, IrLocator, IrStep, IrSuite, IrValue } from "../ir/types.js";
import { deriveLocatorName, memberName, pageNameForGroup, pageNameForUrl, uniqueName } from "./naming.js";
import { describeLocator, toSemanticLocator } from "./semantic-locators.js";

export interface CatalogOptions {
  /** `semantic` (default): rewrite to Playwright-recommended locators where the meaning is the same; `passthrough`: keep every source locator verbatim. */
  locators?: "semantic" | "passthrough";
}

/** Members every emitted page object already has; locator names must not clash with them. */
const RESERVED = new Set(["page", "path", "constructor", "openPage", "expectTitle", "expectUrl", "goBack", "goForward", "reload"]);

/**
 * Locator catalog + de-duplication + page-object assembly (spec §7.1, §7.4).
 * Locators with an equivalent Playwright-recommended form (getByRole/getByTestId/getByLabel/
 * getByPlaceholder) are rewritten to it; all others pass through unchanged, with remaining
 * semantic upgrades recorded as suggestions only.
 */
export function buildLocatorCatalog(suite: IrSuite, opts: CatalogOptions = {}): void {
  suite.baseUrl = extractBaseUrl(suite);
  const byKey = new Map<string, IrCatalogEntry>();
  const namesByPage = new Map<string, Set<string>>();

  const register = (loc: IrLocator, page: string, stepId: string): IrCatalogEntry => {
    const key = `${loc.strategy}|${loc.value}`;
    let entry = byKey.get(key);
    if (!entry) {
      const taken = namesByPage.get(page) ?? new Set<string>();
      namesByPage.set(page, taken);
      let base = loc.name ? memberName(loc.name) : deriveLocatorName(loc);
      if (RESERVED.has(base)) base = `${base}Element`;
      entry = { ref: `L${byKey.size + 1}`, page, name: uniqueName(base, taken), locator: { ...loc }, usages: [] };
      const semantic = opts.locators === "passthrough" ? undefined : toSemanticLocator(loc);
      const source = loc.origin ?? `${loc.strategy}=${loc.value}`;
      if (semantic) {
        entry.locator = semantic;
        entry.rewrittenFrom = `${loc.strategy}=${loc.value}`;
        suite.transformations.push({ kind: "locator", stepId, detail: `${source} → ${entry.page}.${entry.name} = ${describeLocator(semantic)} (Playwright-recommended)` });
      } else {
        const suggestion = suggestSemantic(loc);
        if (suggestion) entry.suggestion = suggestion;
        suite.transformations.push({ kind: "locator", stepId, detail: `${source} → ${entry.page}.${entry.name} (passthrough)` });
      }
      byKey.set(key, entry);
    }
    entry.usages.push(stepId);
    return entry;
  };

  for (const file of suite.files) {
    const fallback = pageNameForGroup(file.name);
    let context = fallback;
    const visit = (steps: IrStep[]): void => {
      for (const step of steps) {
        if ("navigate" in step) context = pageNameForUrl(step.navigate);
        const target = "target" in step ? step.target : "wait" in step ? step.wait.target : undefined;
        if (target) {
          const entry = register(target, target.page ?? context, step.meta.id);
          Object.assign(target, { name: entry.name, page: entry.page, ref: entry.ref });
          step.meta.page = entry.page;
        } else {
          step.meta.page = context;
        }
      }
    };
    for (const hook of file.hooks.filter((h) => h.kind === "beforeAll" || h.kind === "beforeEach")) visit(hook.steps);
    const afterSetup = context;
    for (const test of file.tests) {
      context = afterSetup;
      visit(test.steps);
    }
    for (const hook of file.hooks.filter((h) => h.kind === "afterEach" || h.kind === "afterAll")) {
      context = afterSetup;
      visit(hook.steps);
    }
  }
  suite.catalog = [...byKey.values()];
}

/** Most frequent absolute origin becomes `baseURL`; matching navigations become relative paths. */
function extractBaseUrl(suite: IrSuite): string | undefined {
  const navs = suite.files.flatMap((f) => [...f.hooks.flatMap((h) => h.steps), ...f.tests.flatMap((t) => t.steps)])
    .filter((s): s is Extract<IrStep, { navigate: string }> => "navigate" in s);
  const counts = new Map<string, number>();
  for (const n of navs) {
    const origin = originOf(n.navigate);
    if (origin) counts.set(origin, (counts.get(origin) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!best) return undefined;
  for (const n of navs) {
    if (originOf(n.navigate) === best) {
      const u = new URL(n.navigate);
      const relative = `${u.pathname}${u.search}${u.hash}`;
      n.meta.caveats.push(`URL ${n.navigate} → baseURL + ${relative}`);
      n.navigate = relative;
    }
  }
  relativizeUrlChecks(suite, best);
  return best;
}

/** URL assertions/waits on the base origin become relative so they follow `baseURL` across environments. */
function relativizeUrlChecks(suite: IrSuite, base: string): void {
  for (const step of suite.files.flatMap((f) => [...f.hooks.flatMap((h) => h.steps), ...f.tests.flatMap((t) => t.steps)])) {
    const holder = "assert" in step && (step.assert === "urlEquals" || step.assert === "urlContains") ? step
      : "wait" in step && (step.wait.kind === "urlEquals" || step.wait.kind === "urlContains") ? step.wait : undefined;
    const v = holder?.value;
    if (!v || v.kind !== "literal" || originOf(v.value) !== base) continue;
    const u = new URL(v.value);
    const relative = `${u.pathname}${u.search}${u.hash}`;
    step.meta.caveats.push(`expected URL ${v.value} → baseURL-relative ${relative}`);
    (holder as { value?: IrValue }).value = { ...v, value: relative };
  }
}

function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** A reviewable semantic alternative — never applied automatically (spec §7.1, Q-04). */
export function suggestSemantic(loc: IrLocator): string | undefined {
  const v = loc.value;
  if (loc.strategy === "linkText") return `getByRole("link", { name: ${JSON.stringify(v)}, exact: true })`;
  if (loc.strategy === "partialLinkText") return `getByRole("link", { name: ${JSON.stringify(v)} })`;
  if (loc.strategy === "css") {
    const testId = /^\[data-(?:testid|test-id|test|qa)=["']([^"']+)["']\]$/.exec(v);
    if (testId) return `getByTestId(${JSON.stringify(testId[1])})`;
    const aria = /^\w*\[aria-label=["']([^"']+)["']\]$/.exec(v);
    if (aria) return `getByLabel(${JSON.stringify(aria[1])})`;
    const placeholder = /^\w*\[placeholder=["']([^"']+)["']\]$/.exec(v);
    if (placeholder) return `getByPlaceholder(${JSON.stringify(placeholder[1])})`;
  }
  if (loc.strategy === "xpath") {
    const m = /^\/\/(button|a|h[1-6])\[(?:text\(\)|normalize-space\(\)|normalize-space\(text\(\)\)|\.)\s*=\s*["']([^"']+)["']\]$/.exec(v);
    if (m) {
      const role = m[1] === "a" ? "link" : m[1] === "button" ? "button" : "heading";
      return `getByRole(${JSON.stringify(role)}, { name: ${JSON.stringify(m[2])}, exact: true })`;
    }
  }
  return undefined;
}
