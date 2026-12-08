import type { IrCatalogEntry } from "../../ir/types.js";
import { kebabCase, pascalCase } from "../../passes/naming.js";
import { lowerFirst, playwrightLocatorExpr } from "./locators.js";

export interface MethodSpec {
  base: string;
  params: string[];
  body: string[];
}

interface Method extends MethodSpec {
  name: string;
}

/** Accumulates one page object's locators and methods, then renders its file. */
export class PageModel {
  readonly locators: IrCatalogEntry[] = [];
  private readonly methods: Method[] = [];
  private readonly paths = new Map<string, string>();
  usesExpect = false;

  constructor(readonly className: string) {}

  get fileName(): string {
    return kebabCase(this.className);
  }

  get property(): string {
    return lowerFirst(this.className);
  }

  /** Adds (or reuses an identical) method and returns its final name. */
  method(spec: MethodSpec): string {
    const same = this.methods.find((m) => m.base === spec.base && sig(m) === sig(spec));
    if (same) return same.name;
    const taken = new Set([...this.methods.map((m) => m.name), ...this.locators.map((l) => l.name), "page", "path"]);
    let name = spec.base;
    for (let i = 2; taken.has(name); i++) name = `${spec.base}${i}`;
    if (spec.body.some((l) => l.includes("expect("))) this.usesExpect = true;
    this.methods.push({ ...spec, name });
    return name;
  }

  /** Navigation method for a path; the first path is the page's own `openPage()`. */
  openMethod(path: string): string {
    const existing = this.paths.get(path);
    if (existing) return existing;
    const base = this.paths.size === 0 ? "openPage" : `open${pascalCase(path.replace(/^\/+/, "")) || "Root"}`;
    const name = this.method({ base, params: [], body: [`await this.page.goto(${JSON.stringify(path)});`] });
    this.paths.set(path, name);
    return name;
  }

  render(semanticSuggestions: boolean): string {
    const types = ["Page", ...(this.locators.length ? ["Locator"] : [])].map((t) => `type ${t}`);
    const imports = [...(this.usesExpect ? ["expect"] : []), ...types].join(", ");
    const lines = [`import { ${imports} } from "@playwright/test";`, ""];
    lines.push(`/** Page object assembled by pw-migrate from the source locator catalog. */`);
    lines.push(`export class ${this.className} {`, "  readonly page: Page;");
    for (const l of this.locators) {
      const how = l.rewrittenFrom ? "→ Playwright-recommended locator" : "(passthrough)";
      lines.push(`  /** migrated from ${l.locator.origin ?? `${l.locator.strategy}=${l.locator.value}`} ${how} */`);
      if (semanticSuggestions && l.suggestion) {
        lines.push(`  // suggestion (review, not applied): this.page.${l.suggestion}`);
      }
      lines.push(`  readonly ${l.name}: Locator;`);
    }
    lines.push("", "  constructor(page: Page) {", "    this.page = page;");
    for (const l of this.locators) lines.push(`    this.${l.name} = ${playwrightLocatorExpr(l.locator, "page")};`);
    lines.push("  }");
    for (const m of this.methods) {
      lines.push("", `  async ${m.name}(${m.params.join(", ")}): Promise<void> {`, ...m.body.map((b) => `    ${b}`), "  }");
    }
    lines.push("}", "");
    return lines.join("\n");
  }
}

function sig(m: MethodSpec): string {
  return `${m.params.join(",")}|${m.body.join("\n")}`;
}
