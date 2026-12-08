import type { IrLocator, IrValue } from "../../ir/types.js";
import { chainLocator } from "./webdriver-api.js";
import { asLocator, asValue, literal, Unsupported, type ActionOp, type EvalContext, type Sym } from "./symbols.js";

const KEYS: Record<string, string> = {
  ENTER: "Enter", RETURN: "Enter", TAB: "Tab", ESCAPE: "Escape", BACK_SPACE: "Backspace", DELETE: "Delete",
  ARROW_DOWN: "ArrowDown", ARROW_UP: "ArrowUp", ARROW_LEFT: "ArrowLeft", ARROW_RIGHT: "ArrowRight",
  SPACE: "Space", HOME: "Home", END: "End", PAGE_UP: "PageUp", PAGE_DOWN: "PageDown",
};

export function keySym(name: string): Sym {
  const key = KEYS[name];
  if (!key) throw new Unsupported(`Keys.${name} has no mapping`);
  return { t: "key", key };
}

export function elementCall(ctx: EvalContext, loc: IrLocator, name: string, args: Sym[]): Sym {
  switch (name) {
    case "click":
      ctx.emit({ action: "click", target: loc });
      return { t: "void" };
    case "clear":
      ctx.emit({ action: "clear", target: loc });
      return { t: "void" };
    case "sendKeys":
      return sendKeys(ctx, loc, args);
    case "getText":
      return { t: "query", q: { kind: "text", loc } };
    case "getAttribute":
    case "getDomAttribute":
    case "getDomProperty": {
      const attr = asValue(args[0] as Sym, "attribute name");
      if (attr.kind !== "literal") throw new Unsupported("attribute name is not a constant");
      return attr.value === "value"
        ? { t: "query", q: { kind: "value", loc } }
        : { t: "query", q: { kind: "attribute", loc, attribute: attr.value } };
    }
    case "isDisplayed":
      return { t: "query", q: { kind: "displayed", loc } };
    case "isEnabled":
      return { t: "query", q: { kind: "enabled", loc } };
    case "isSelected":
      return { t: "query", q: { kind: "selected", loc } };
    case "findElement":
      return { t: "element", loc: chainLocator(loc, asLocator(args[0] as Sym, "findElement argument")) };
    case "findElements":
      return { t: "elements", loc: chainLocator(loc, asLocator(args[0] as Sym, "findElements argument")) };
    default:
      throw new Unsupported(`WebElement.${name}() is not converted automatically`);
  }
}

function sendKeys(ctx: EvalContext, loc: IrLocator, args: Sym[]): Sym {
  if (args.length !== 1) throw new Unsupported("sendKeys with several arguments (text mixed with keys)");
  const arg = args[0] as Sym;
  if (arg.t === "key") {
    ctx.emit({ action: "press", target: loc, value: literal(arg.key, ctx.origin()) });
    return { t: "void" };
  }
  const value = asValue(arg, "sendKeys argument");
  const looksLikeFile = value.kind === "literal" && /[\\/][^\\/]+\.\w{2,5}$/.test(value.value);
  ctx.emit(
    { action: "fill", target: loc, value },
    looksLikeFile ? { confidence: "best-effort", caveats: ["value looks like a file path — if this is a file input use setInputFiles"] } : {},
  );
  return { t: "void" };
}

export function elementsCall(loc: IrLocator, name: string): Sym {
  if (name === "size") return { t: "query", q: { kind: "count", loc } };
  throw new Unsupported(`List<WebElement>.${name}() is not converted automatically`);
}

export function selectCall(ctx: EvalContext, loc: IrLocator, name: string, args: Sym[]): Sym {
  const by = ({ selectByVisibleText: "label", selectByValue: "value", selectByIndex: "index" } as const)[name as "selectByValue"];
  if (!by) throw new Unsupported(`Select.${name}() is not converted automatically`);
  const value: IrValue = asValue(args[0] as Sym, "select option");
  ctx.emit({ action: "select", target: loc, value, selectBy: by });
  return { t: "void" };
}

export function actionsCall(ctx: EvalContext, sym: Extract<Sym, { t: "actions" }>, name: string, args: Sym[]): Sym {
  const opName = ({ moveToElement: "hover", click: "click", doubleClick: "doubleClick" } as const)[name as "click"];
  if (opName) {
    const op: ActionOp = { op: opName };
    if (args[0]) op.loc = asLocator(args[0], `Actions.${name} argument`);
    return { t: "actions", ops: [...sym.ops, op] };
  }
  if (name === "build") return sym;
  if (name !== "perform") throw new Unsupported(`Actions.${name}() is not converted automatically`);
  let last: IrLocator | undefined;
  for (const op of sym.ops) {
    last = op.loc ?? last;
    if (!last) throw new Unsupported("Actions chain without a target element");
    // A click after moveToElement on the same element already implies the hover in Playwright.
    ctx.emit({ action: op.op, target: last });
  }
  return { t: "void" };
}
