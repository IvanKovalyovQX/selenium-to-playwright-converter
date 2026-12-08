import type { IrLocator } from "../../ir/types.js";

const str = (s: string): string => JSON.stringify(s);

/** Faithful (passthrough) Playwright equivalent of a source locator. */
export function playwrightLocatorExpr(loc: IrLocator, pageVar = "page"): string {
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
      return `${pageVar}.getByRole(${str(loc.value)} as Parameters<Page["getByRole"]>[0])`;
    case "testid":
      return `${pageVar}.getByTestId(${str(loc.value)})`;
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
