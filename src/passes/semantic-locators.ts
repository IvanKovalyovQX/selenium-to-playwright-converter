import type { IrLocator } from "../ir/types.js";

/**
 * Rewrites a source locator to a Playwright-recommended one (getByRole/getByTestId/
 * getByLabel/getByPlaceholder) — only for patterns whose meaning is the same:
 * an element with a known role (explicit `@role` or implied by its tag) identified by
 * its text or aria-label, a link by its text, or a test-id/label/placeholder attribute.
 * Anything else returns `undefined` and is kept verbatim.
 */
export function toSemanticLocator(loc: IrLocator): IrLocator | undefined {
  const rewrite = (strategy: IrLocator["strategy"], value: string, options?: IrLocator["options"], nth?: number): IrLocator => {
    const out: IrLocator = { ...loc, strategy, value };
    delete out.options;
    delete out.nth;
    if (options && Object.keys(options).length) out.options = options;
    if (nth !== undefined) out.nth = nth;
    return out;
  };
  switch (loc.strategy) {
    case "linkText":
      return rewrite("role", "link", { name: loc.value, exact: true });
    case "partialLinkText":
      return rewrite("role", "link", { name: loc.value });
    case "css": {
      const attr = /^[a-z][\w-]*?\[(data-testid|aria-label|placeholder)\s*=\s*(["'])(.*?)\2\]$|^\[(data-testid|aria-label|placeholder)\s*=\s*(["'])(.*?)\5\]$/.exec(loc.value.trim());
      if (!attr) return undefined;
      const name = attr[1] ?? attr[4];
      const value = attr[3] ?? attr[6] ?? "";
      if (name === "data-testid") return /^[a-z][\w-]*\[/.test(loc.value.trim()) ? undefined : rewrite("testid", value);
      return rewrite(name === "aria-label" ? "label" : "placeholder", value, { exact: true });
    }
    case "xpath":
      return fromXpath(loc.value.trim(), rewrite);
    default:
      return undefined;
  }
}

type Rewrite = (strategy: IrLocator["strategy"], value: string, options?: IrLocator["options"], nth?: number) => IrLocator;

/** `//tag[preds]` or `(//tag[preds])[n]` with role/text/aria-label predicates only. */
function fromXpath(xpath: string, rewrite: Rewrite): IrLocator | undefined {
  let path = xpath;
  let nth: number | undefined;
  const indexed = /^\((.+)\)\[(\d+)\]$/.exec(xpath);
  if (indexed) {
    path = indexed[1] as string;
    nth = Number(indexed[2]) - 1;
    if (nth < 0) return undefined;
  }
  const step = /^\/\/([A-Za-z][\w-]*|\*)\[(.+)\]$/.exec(path);
  if (!step) return undefined;
  const tag = (step[1] as string).toLowerCase();
  const predicates = splitAnd(step[2] as string);
  if (!predicates) return undefined;

  let role: string | undefined;
  let label: string | undefined;
  let text: string | undefined;
  let partial: string | undefined;
  for (const p of predicates) {
    let m: RegExpExecArray | null;
    if ((m = /^@role\s*=\s*(["'])(.*)\1$/.exec(p))) role = m[2];
    else if ((m = /^@aria-label\s*=\s*(["'])(.*)\1$/.exec(p))) label = m[2];
    else if ((m = /^(?:text\(\)|\.|normalize-space\(\)|normalize-space\(\.\)|normalize-space\(text\(\)\))\s*=\s*(["'])(.*)\1$/.exec(p))) text = m[2];
    else if ((m = /^contains\(\s*(?:text\(\)|\.|normalize-space\(\))\s*,\s*(["'])(.*)\1\s*\)$/.exec(p))) partial = m[2];
    else return undefined; // any other predicate (class, id, position…) changes the meaning
  }
  const level = /^h([1-6])$/.exec(tag)?.[1];
  const implied = tag === "button" ? "button" : tag === "a" ? "link" : level ? "heading" : undefined;
  const finalRole = role ?? implied;
  if (!finalRole || !ARIA_ROLES.has(finalRole)) return undefined;
  if (!role && !(label ?? text ?? partial)) return undefined; // a bare tag says nothing semantic
  const options: NonNullable<IrLocator["options"]> = {};
  const name = label ?? text ?? partial;
  if (name !== undefined) options.name = name;
  if (label !== undefined || text !== undefined) options.exact = true;
  if (level && !role) options.level = Number(level);
  return rewrite("role", finalRole, options, nth);
}

/** Splits `a and b and c` outside quotes; `or` makes the expression non-convertible. */
function splitAnd(expr: string): string[] | undefined {
  const parts: string[] = [];
  let quote = "";
  let current = "";
  for (let i = 0; i < expr.length; i++) {
    const ch = expr.charAt(i);
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "[" || ch === "|") return undefined;
    else if (/^\s+and\s+/.test(expr.slice(i)) && current) {
      parts.push(current.trim());
      current = "";
      i += (/^\s+and\s+/.exec(expr.slice(i)) as RegExpExecArray)[0].length - 1;
      continue;
    } else if (/^\s+or\s+/.test(expr.slice(i))) return undefined;
    current += ch;
  }
  if (quote) return undefined;
  parts.push(current.trim());
  return parts;
}

/** ARIA roles accepted by Playwright's getByRole. */
const ARIA_ROLES = new Set([
  "alert", "alertdialog", "application", "article", "banner", "button", "cell", "checkbox", "columnheader", "combobox",
  "complementary", "contentinfo", "dialog", "document", "feed", "figure", "form", "grid", "gridcell", "group", "heading",
  "img", "link", "list", "listbox", "listitem", "log", "main", "menu", "menubar", "menuitem", "menuitemcheckbox",
  "menuitemradio", "navigation", "note", "option", "progressbar", "radio", "radiogroup", "region", "row", "rowgroup",
  "rowheader", "scrollbar", "search", "searchbox", "separator", "slider", "spinbutton", "status", "switch", "tab",
  "table", "tablist", "tabpanel", "term", "textbox", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem",
]);

/** Short, code-like description for the report: `getByRole("tab", { name: "yarn", exact: true }).first()`. */
export function describeLocator(loc: IrLocator): string {
  const fn = { role: "getByRole", testid: "getByTestId", label: "getByLabel", placeholder: "getByPlaceholder", text: "getByText" }[loc.strategy as string];
  const opts = loc.options && Object.keys(loc.options).length ? `, ${JSON.stringify(loc.options).replace(/"(\w+)":/g, "$1: ").replace(/,/g, ", ").replace(/^\{/, "{ ").replace(/\}$/, " }")}` : "";
  const nth = loc.nth === undefined ? "" : loc.nth === 0 ? ".first()" : `.nth(${loc.nth})`;
  return fn ? `${fn}(${JSON.stringify(loc.value)}${opts})${nth}` : `${loc.strategy}=${loc.value}`;
}
