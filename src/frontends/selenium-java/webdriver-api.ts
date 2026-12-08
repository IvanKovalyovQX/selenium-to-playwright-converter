import type { IrLocator, IrWait, LocatorStrategy, WaitKind } from "../../ir/types.js";
import type { Annotation } from "../java/ast.js";
import { asLocator, asValue, literal, Unsupported, type EvalContext, type Sym } from "./symbols.js";

/** Selenium WebDriver API → IR mapping (language-neutral apart from argument shapes). */

const BY_STRATEGY: Record<string, LocatorStrategy> = {
  id: "id", cssSelector: "css", xpath: "xpath", name: "name", className: "css", tagName: "css",
  linkText: "linkText", partialLinkText: "partialLinkText",
};

export function byLocator(method: string, args: Sym[]): Sym {
  const strategy = BY_STRATEGY[method];
  if (!strategy || args.length !== 1) throw new Unsupported(`By.${method} is not supported`);
  const raw = asValue(args[0] as Sym, `By.${method} argument`);
  if (raw.kind !== "literal") throw new Unsupported(`By.${method} uses a non-constant selector`);
  let value = raw.value;
  if (method === "className") value = `.${value.trim().split(/\s+/).join(".")}`;
  const loc: IrLocator = { strategy, value, origin: `By.${method}(${JSON.stringify(raw.value)})` };
  return { t: "locator", loc };
}

const FIND_BY_KEYS: Record<string, string> = {
  id: "id", css: "cssSelector", xpath: "xpath", name: "name", className: "className", tagName: "tagName",
  linkText: "linkText", partialLinkText: "partialLinkText",
};
const HOW: Record<string, string> = {
  ID: "id", CSS: "cssSelector", XPATH: "xpath", NAME: "name", CLASS_NAME: "className", TAG_NAME: "tagName",
  LINK_TEXT: "linkText", PARTIAL_LINK_TEXT: "partialLinkText",
};

/** `@FindBy(id = "x")` / `@FindBy(how = How.ID, using = "x")` → locator; undefined if unsupported. */
export function findByLocator(a: Annotation): IrLocator | undefined {
  if (a.name !== "FindBy") return undefined;
  const literalArg = (key: string): string | undefined => {
    const e = a.args[key];
    return e?.k === "lit" && e.type === "string" ? e.value : undefined;
  };
  for (const [key, method] of Object.entries(FIND_BY_KEYS)) {
    const v = literalArg(key);
    if (v !== undefined) return withOrigin(byLocator(method, [{ t: "value", v: literal(v, "") }]), `@FindBy(${key} = ${JSON.stringify(v)})`);
  }
  const how = a.args["how"];
  const using = literalArg("using");
  const howName = how?.k === "field" ? how.name : undefined;
  const method = howName ? HOW[howName] : undefined;
  if (method && using !== undefined) {
    return withOrigin(byLocator(method, [{ t: "value", v: literal(using, "") }]), `@FindBy(how = How.${howName}, using = ${JSON.stringify(using)})`);
  }
  return undefined;
}

function withOrigin(sym: Sym, origin: string): IrLocator {
  return { ...asLocator(sym, "FindBy"), origin };
}

const CONDITIONS: Record<string, { kind: WaitKind; returns: "element" | "elements" | "none"; hasText?: boolean; pageLevel?: boolean }> = {
  visibilityOfElementLocated: { kind: "visible", returns: "element" },
  visibilityOf: { kind: "visible", returns: "element" },
  visibilityOfAllElementsLocatedBy: { kind: "visible", returns: "elements" },
  elementToBeClickable: { kind: "clickable", returns: "element" },
  presenceOfElementLocated: { kind: "present", returns: "element" },
  invisibilityOfElementLocated: { kind: "invisible", returns: "none" },
  invisibilityOf: { kind: "invisible", returns: "none" },
  textToBePresentInElementLocated: { kind: "textPresent", returns: "none", hasText: true },
  textToBePresentInElement: { kind: "textPresent", returns: "none", hasText: true },
  urlContains: { kind: "urlContains", returns: "none", pageLevel: true },
  urlToBe: { kind: "urlEquals", returns: "none", pageLevel: true },
  titleIs: { kind: "titleEquals", returns: "none", pageLevel: true },
  titleContains: { kind: "titleContains", returns: "none", pageLevel: true },
};

export function expectedCondition(name: string, args: Sym[]): Sym {
  const spec = CONDITIONS[name];
  if (!spec) return { t: "condition", wait: { kind: "custom" }, returns: { t: "unknown", reason: `ExpectedConditions.${name}` } };
  if (spec.pageLevel) {
    return { t: "condition", wait: { kind: spec.kind, value: asValue(args[0] as Sym, name) }, returns: { t: "void" } };
  }
  const loc = asLocator(args[0] as Sym, `ExpectedConditions.${name}`);
  const wait: IrWait = { kind: spec.kind, target: loc };
  if (spec.hasText) wait.value = asValue(args[1] as Sym, name);
  const returns: Sym = spec.returns === "element" ? { t: "element", loc } : spec.returns === "elements" ? { t: "elements", loc } : { t: "void" };
  return { t: "condition", wait, returns };
}

export function driverCall(ctx: EvalContext, name: string, args: Sym[]): Sym {
  switch (name) {
    case "get":
      return navigate(ctx, args);
    case "navigate":
      return { t: "nav" };
    case "findElement":
      return { t: "element", loc: asLocator(args[0] as Sym, "findElement argument") };
    case "findElements":
      return { t: "elements", loc: asLocator(args[0] as Sym, "findElements argument") };
    case "getTitle":
      return { t: "query", q: { kind: "title" } };
    case "getCurrentUrl":
      return { t: "query", q: { kind: "url" } };
    case "manage":
      return { t: "manage" };
    case "quit":
    case "close":
      ctx.infra(`driver.${name}() removed — Playwright fixtures manage the browser lifecycle`);
      return { t: "void" };
    default:
      throw new Unsupported(`driver.${name}() is not converted automatically`);
  }
}

function navigate(ctx: EvalContext, args: Sym[]): Sym {
  const url = asValue(args[0] as Sym, "URL");
  if (url.kind !== "literal") throw new Unsupported("navigation to a non-constant URL");
  ctx.emit({ navigate: url.value });
  return { t: "void" };
}

export function navCall(ctx: EvalContext, name: string, args: Sym[]): Sym {
  if (name === "to") return navigate(ctx, args);
  const action = ({ back: "goBack", forward: "goForward", refresh: "reload" } as const)[name as "back"];
  if (!action) throw new Unsupported(`navigate().${name}() is not supported`);
  ctx.emit({ action });
  return { t: "void" };
}

export function manageCall(ctx: EvalContext, name: string, args: Sym[]): Sym {
  switch (name) {
    case "timeouts":
    case "window":
      return { t: "manage" };
    case "implicitlyWait":
    case "pageLoadTimeout":
      ctx.emit({ wait: { kind: name === "implicitlyWait" ? "implicit" : "pageLoad", ...timeoutOf(args) }, class: "unknown" });
      return { t: "manage" };
    case "maximize":
    case "fullscreen":
    case "setSize":
    case "setPosition":
    case "scriptTimeout":
    case "setScriptTimeout":
      ctx.infra(`${name}() removed — configure viewport/timeouts in playwright.config.ts`);
      return { t: "manage" };
    case "deleteAllCookies":
      ctx.infra("deleteAllCookies() removed — each Playwright test gets a fresh browser context");
      return { t: "void" };
    default:
      throw new Unsupported(`manage().${name}() is not supported`);
  }
}

function timeoutOf(args: Sym[]): { timeoutMs?: number } {
  const first = args[0];
  if (first?.t === "value" && first.v.type === "number") {
    const unit = args[1]?.t === "infra" ? args[1].what : "MILLISECONDS";
    const factor = unit === "SECONDS" ? 1000 : unit === "MINUTES" ? 60000 : 1;
    return { timeoutMs: Number(first.v.value) * factor };
  }
  return {};
}

export function newSeleniumObject(ctx: EvalContext, type: string, args: Sym[]): Sym | undefined {
  if (/^(Chrome|Firefox|Edge|Safari|InternetExplorer|Opera|RemoteWeb)Driver$/.test(type)) {
    ctx.infra(`new ${type}() removed — Playwright launches the browser (see playwright.config.ts)`);
    return { t: "driver" };
  }
  if (type === "WebDriverWait" || type === "FluentWait") {
    const t = args[1];
    return { t: "wait", ...(t?.t === "value" && t.v.type === "number" ? { timeoutMs: Number(t.v.value) * (t.v.origin === "Duration" ? 1 : 1000) } : {}) };
  }
  if (type === "Select") return { t: "select", loc: asLocator(args[0] as Sym, "new Select argument") };
  if (type === "Actions") return { t: "actions", ops: [] };
  if (/Options$|^DesiredCapabilities$/.test(type)) return { t: "infra", what: type };
  return undefined;
}

export function waitCall(ctx: EvalContext, wait: Extract<Sym, { t: "wait" }>, name: string, args: Sym[]): Sym {
  if (["withTimeout", "pollingEvery", "ignoring", "withMessage"].includes(name)) return wait;
  if (name !== "until") throw new Unsupported(`wait.${name}() is not supported`);
  const cond = args[0];
  const timeout = wait.timeoutMs !== undefined ? { timeoutMs: wait.timeoutMs } : {};
  if (cond?.t === "condition") {
    ctx.emit({ wait: { ...cond.wait, ...timeout }, class: "unknown" });
    return cond.returns;
  }
  ctx.emit({ wait: { kind: "custom", ...timeout }, class: "unknown" }, { caveats: ["custom wait condition (lambda/function) cannot be classified"] });
  return { t: "unknown", reason: "result of a custom wait condition" };
}

/** Combines a parent and a child locator (element.findElement) when both are CSS-expressible. */
export function chainLocator(parent: IrLocator, child: IrLocator): IrLocator {
  const p = cssOf(parent);
  const c = cssOf(child);
  const origin = `${parent.origin ?? parent.value} > ${child.origin ?? child.value}`;
  if (p && c) return { strategy: "css", value: `${p} ${c}`, origin };
  if (parent.strategy === "xpath" && child.strategy === "xpath" && child.value.startsWith(".")) {
    return { strategy: "xpath", value: `${parent.value}${child.value.slice(1)}`, origin };
  }
  throw new Unsupported("nested findElement with locators that cannot be combined faithfully");
}

export function cssOf(loc: IrLocator): string | undefined {
  if (loc.strategy === "css") return loc.value;
  if (loc.strategy === "id") return /^[A-Za-z][\w-]*$/.test(loc.value) ? `#${loc.value}` : `[id=${JSON.stringify(loc.value)}]`;
  if (loc.strategy === "name") return `[name=${JSON.stringify(loc.value)}]`;
  return undefined;
}

export function durationCall(name: string, args: Sym[]): Sym {
  const factor: Record<string, number> = { ofSeconds: 1000, ofMillis: 1, ofMinutes: 60000 };
  const n = args[0];
  if (factor[name] === undefined || n?.t !== "value" || n.v.type !== "number") throw new Unsupported(`Duration.${name}`);
  return { t: "value", v: { kind: "literal", type: "number", value: String(Number(n.v.value) * (factor[name] as number)), origin: "Duration" } };
}

