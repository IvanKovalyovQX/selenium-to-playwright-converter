import type { IrLocator } from "../../ir/types.js";

const str = (s: string): string => JSON.stringify(s);

/** Playwright expression for an IR locator (passthrough or a semantic rewrite), with `.first()`/`.nth()`. */
export function playwrightLocatorExpr(loc: IrLocator, pageVar = "page"): string {
  const nth = loc.nth === undefined ? "" : loc.nth === 0 ? ".first()" : `.nth(${loc.nth})`;
  return baseExpr(loc, pageVar) + nth;
}

/** `{ name: "yarn", exact: true }` — keys in a fixed order, omitted when absent. */
function optionsExpr(loc: IrLocator): string {
  const o = loc.options ?? {};
  const parts = [
    o.name !== undefined ? `name: ${str(o.name)}` : "",
    o.exact ? "exact: true" : "",
    o.level !== undefined ? `level: ${o.level}` : "",
  ].filter(Boolean);
  return parts.length ? `, { ${parts.join(", ")} }` : "";
}

function baseExpr(loc: IrLocator, pageVar: string): string {
  switch (loc.strategy) {
    case "id":
      return `${pageVar}.locator(${str(/^[A-Za-z][\w-]*$/.test(loc.value) ? `#${loc.value}` : `[id=${str(loc.value)}]`)})`;
    case "css":
      return `${pageVar}.locator(${str(loc.value)})`;
    case "xpath":
      return `${pageVar}.locator(${str(`xpath=${loc.value}`)})`;
    case "name":
      return `${pageVar}.locator(${str(`[name=${str(loc.value)}]`)})`;
    case "linkText":
      return `${pageVar}.locator(${str(`a:text-is(${str(loc.value)})`)})`;
    case "partialLinkText":
      return `${pageVar}.locator(${str(`a:has-text(${str(loc.value)})`)})`;
    case "text":
      return `${pageVar}.getByText(${str(loc.value)}, { exact: true })`;
    case "role":
      return `${pageVar}.getByRole(${str(loc.value)}${optionsExpr(loc)})`;
    case "testid":
      return `${pageVar}.getByTestId(${str(loc.value)})`;
    case "label":
      return `${pageVar}.getByLabel(${str(loc.value)}${optionsExpr(loc)})`;
    case "placeholder":
      return `${pageVar}.getByPlaceholder(${str(loc.value)}${optionsExpr(loc)})`;
  }
}

export function upperFirst(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

export function escapeRegExpExpr(valueExpr: string): string {
  return `new RegExp(${valueExpr}.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&"))`;
}
