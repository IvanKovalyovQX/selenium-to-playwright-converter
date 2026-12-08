import { emitPlaywrightTs, type EmitOptions, type EmittedFile } from "./emitter/playwright-ts/index.js";
import { seleniumJavaParser } from "./frontends/selenium-java/frontend.js";
import type { FrameworkParser, SourceFile } from "./frontends/types.js";
import type { IrSuite } from "./ir/types.js";
import { runPasses } from "./passes/index.js";
import type { CatalogOptions } from "./passes/locator-catalog.js";
import { buildReport, type ConversionReport } from "./report/report.js";

export const VERSION = "0.1.0";

/** Registered source frontends. Adding one never touches another (they share only the IR). */
export const frameworks: readonly FrameworkParser[] = [seleniumJavaParser];

/** Registered targets. */
export const targets = ["playwright-ts"] as const;

export function getFramework(id: string): FrameworkParser | undefined {
  return frameworks.find((f) => f.id === id);
}

export interface AnalyzeResult {
  suite: IrSuite;
  report: ConversionReport;
}

/** Frontend → IR → passes; nothing is written. */
export function analyze(
  framework: FrameworkParser,
  files: SourceFile[],
  sourceRoot: string,
  opts: CatalogOptions & { semanticLocators?: boolean } = {},
): AnalyzeResult {
  const suite = runPasses(framework.parse(files, sourceRoot), opts);
  return { suite, report: buildReport(suite, { version: VERSION, ...opts }) };
}

export interface ConvertResult extends AnalyzeResult {
  files: EmittedFile[];
}

/** Full pipeline; returns the emitted files (the caller decides whether to write them). */
export function convert(
  framework: FrameworkParser,
  files: SourceFile[],
  sourceRoot: string,
  opts: EmitOptions & CatalogOptions & { outDir?: string } = {},
): ConvertResult {
  const suite = runPasses(framework.parse(files, sourceRoot), opts);
  const emitted = emitPlaywrightTs(suite, opts);
  const report = buildReport(suite, { version: VERSION, ...(opts.outDir ? { outDir: opts.outDir } : {}), ...(opts.semanticLocators ? { semanticLocators: true } : {}) });
  return { suite, files: emitted, report };
}

export type { CatalogOptions } from "./passes/locator-catalog.js";
export type { EmitOptions, EmittedFile } from "./emitter/playwright-ts/index.js";
export type { FrameworkParser, SourceFile } from "./frontends/types.js";
export type * from "./ir/types.js";
export type { ConversionReport, ReviewItem, VerifyResult } from "./report/report.js";
export { renderMarkdown } from "./report/render.js";
export { exitCodeFor } from "./report/report.js";
export { readSources, writeFiles } from "./io.js";
export { verifyOutput } from "./verify.js";
