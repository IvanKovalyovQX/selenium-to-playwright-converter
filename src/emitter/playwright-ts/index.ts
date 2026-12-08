import { posix } from "node:path";
import type { IrCatalogEntry, IrSuite } from "../../ir/types.js";
import { PageModel } from "./page-model.js";
import { appFile, dataFile, fixtureFile, packageJson, playwrightConfig, tsconfig } from "./project-files.js";
import { renderSpec, specPathFor } from "./specs.js";

export interface EmitOptions {
  /** Include semantic-locator upgrade suggestions as comments (never applied). */
  semanticLocators?: boolean;
  /** `comment` (default) emits `// TODO (migration)` markers; `skip` omits them (they stay in the report). */
  onUnknown?: "comment" | "skip";
}

export interface EmittedFile {
  path: string;
  content: string;
}

/** IR → Playwright TypeScript project (tests/, pages/, fixtures/, data/). Pure: returns files, writes nothing. */
export function emitPlaywrightTs(suite: IrSuite, options: EmitOptions = {}): EmittedFile[] {
  const pages = new Map<string, PageModel>();
  const page = (name: string): PageModel => {
    let p = pages.get(name);
    if (!p) {
      p = new PageModel(name);
      pages.set(name, p);
    }
    return p;
  };
  const catalog = new Map<string, IrCatalogEntry>(suite.catalog.map((e) => [e.ref, e]));
  const base = { page, catalog, onUnknown: options.onUnknown ?? "comment" };
  const commonDir = commonDirectory(suite.files.map((f) => posix.dirname(f.sourceFile)));

  const files: EmittedFile[] = [];
  const usedPaths = new Set<string>();
  for (const file of suite.files) {
    let path = specPathFor(file, commonDir);
    for (let i = 2; usedPaths.has(path); i++) path = path.replace(/(-\d+)?\.spec\.ts$/, `-${i}.spec.ts`);
    usedPaths.add(path);
    files.push({ path, content: renderSpec(file, path, base) });
  }

  // Catalog entries not used by any emitted step still belong to their page object.
  for (const entry of suite.catalog) {
    const p = page(entry.page);
    if (!p.locators.includes(entry)) p.locators.push(entry);
  }
  const sortedPages = [...pages.values()].sort((a, b) => a.className.localeCompare(b.className));
  for (const p of sortedPages) files.push({ path: `pages/${p.fileName}.ts`, content: p.render(options.semanticLocators ?? false) });
  files.push({ path: "pages/app.ts", content: appFile(sortedPages) });
  files.push({ path: "fixtures/test.ts", content: fixtureFile() });
  files.push({ path: "data/test-data.ts", content: dataFile(suite.dataset) });
  files.push({ path: "playwright.config.ts", content: playwrightConfig(suite.baseUrl) });
  files.push({ path: "tsconfig.json", content: tsconfig() });
  files.push({ path: "package.json", content: packageJson() });
  return files;
}

function commonDirectory(dirs: string[]): string {
  if (!dirs.length) return ".";
  const split = dirs.map((d) => d.split("/"));
  const first = split[0] as string[];
  let n = 0;
  while (n < first.length && split.every((s) => s[n] === first[n])) n++;
  return first.slice(0, n).join("/") || ".";
}
