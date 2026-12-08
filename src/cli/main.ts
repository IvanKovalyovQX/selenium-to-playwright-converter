#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { analyze, convert, exitCodeFor, frameworks, getFramework, readSources, renderMarkdown, targets, VERSION, verifyOutput, writeFiles } from "../index.js";
import type { ConversionReport } from "../report/report.js";
import { renderAnalyzeSummary, renderConvertSummary } from "../report/render.js";
import { HELP, optional, parseArgs, required, UsageError, type ParsedArgs } from "./args.js";

export async function main(argv: string[], out: (s: string) => void = console.log): Promise<number> {
  try {
    const args = parseArgs(argv);
    if (args.flags.has("--version") || args.flags.has("-v")) {
      out(VERSION);
      return 0;
    }
    if (!args.command || args.flags.has("--help") || args.flags.has("-h")) {
      out(HELP);
      return args.command || args.flags.size ? 0 : 2;
    }
    switch (args.command) {
      case "frameworks":
        for (const f of frameworks) out(`${f.id.padEnd(16)} ${f.label}`);
        return 0;
      case "analyze":
        return await analyzeCommand(args, out);
      case "convert":
        return await convertCommand(args, out);
      case "report":
        return await reportCommand(args, out);
      default:
        throw new UsageError(`unknown command '${args.command}'`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`pw-migrate: ${err.message}\nRun 'pw-migrate --help' for usage.`);
      return 2;
    }
    console.error(`pw-migrate: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

async function loadSources(args: ParsedArgs): Promise<{ fw: NonNullable<ReturnType<typeof getFramework>>; inDir: string; files: Awaited<ReturnType<typeof readSources>> }> {
  const from = required(args, "--from");
  const fw = getFramework(from);
  if (!fw) throw new UsageError(`unsupported source '${from}' (supported: ${frameworks.map((f) => f.id).join(", ")})`);
  const inDir = resolve(required(args, "--in"));
  const info = await stat(inDir).catch(() => undefined);
  if (!info?.isDirectory()) throw new UsageError(`--in ${inDir} is not a directory`);
  const files = await readSources(inDir, fw.extensions);
  if (!files.length) throw new UsageError(`no ${fw.extensions.join("/")} files found in ${inDir}`);
  return { fw, inDir, files };
}

async function analyzeCommand(args: ParsedArgs, out: (s: string) => void): Promise<number> {
  const { fw, inDir, files } = await loadSources(args);
  const { report } = analyze(fw, files, inDir, { locators: locatorMode(args), semanticLocators: args.flags.has("--semantic-locators") });
  requireTests(report, files.length, inDir);
  if (args.flags.has("--json")) out(JSON.stringify(report, null, 2));
  else {
    out(renderAnalyzeSummary(report));
    out(`Next: pw-migrate convert --from ${fw.id} --in ${shellQuote(required(args, "--in"))} --out ./playwright`);
  }
  return exitCodeFor(report);
}

async function convertCommand(args: ParsedArgs, out: (s: string) => void): Promise<number> {
  const to = optional(args, "--to") ?? "playwright-ts";
  if (!(targets as readonly string[]).includes(to)) throw new UsageError(`unsupported target '${to}' (supported: ${targets.join(", ")})`);
  const onUnknown = optional(args, "--on-unknown") ?? "comment";
  if (onUnknown !== "comment" && onUnknown !== "skip") throw new UsageError("--on-unknown must be 'comment' or 'skip'");
  const { fw, inDir, files } = await loadSources(args);
  const outDir = resolve(required(args, "--out"));
  if (outDir === inDir || inDir.startsWith(`${outDir}/`)) throw new UsageError("--out must not be the source directory or contain it");
  const dryRun = args.flags.has("--dry-run");

  const result = convert(fw, files, inDir, { outDir, onUnknown, locators: locatorMode(args), semanticLocators: args.flags.has("--semantic-locators") });
  requireTests(result.report, files.length, inDir);
  const reportBase = resolve((optional(args, "--report") ?? "conversion-report.md").replace(/\.(md|json)$/i, ""));
  if (dryRun) {
    if (args.flags.has("--verify")) out("Note: --verify is skipped with --dry-run (nothing is written).");
    out(renderConvertSummary(result.report, undefined, true));
    out(`Dry run: ${result.files.length} files would be written to ${outDir}; nothing was written.`);
    return exitCodeFor(result.report);
  }
  await writeFiles(outDir, result.files);
  if (args.flags.has("--emit-ir")) await writeFile(resolve(outDir, "ir.json"), `${JSON.stringify(result.suite, null, 2)}\n`, "utf8");
  if (args.flags.has("--verify")) result.report.verify = verifyOutput(outDir);
  await writeFile(`${reportBase}.md`, renderMarkdown(result.report), "utf8");
  await writeFile(`${reportBase}.json`, `${JSON.stringify(result.report, null, 2)}\n`, "utf8");
  out(renderConvertSummary(result.report, `${reportBase}.md`));
  return exitCodeFor(result.report);
}

async function reportCommand(args: ParsedArgs, out: (s: string) => void): Promise<number> {
  const input = resolve(optional(args, "--input") ?? "conversion-report.json");
  const raw = await readFile(input, "utf8").catch(() => {
    throw new UsageError(`cannot read report ${input} — run 'pw-migrate convert' first`);
  });
  const report = parseReport(raw, input);
  out(renderMarkdown(report));
  return exitCodeFor(report);
}

function locatorMode(args: ParsedArgs): "semantic" | "passthrough" {
  const mode = optional(args, "--locators") ?? "semantic";
  if (mode !== "semantic" && mode !== "passthrough") throw new UsageError("--locators must be 'semantic' or 'passthrough'");
  return mode;
}

/** Nothing to migrate is almost always a wrong `--in`: stop before writing an empty project. */
function requireTests(report: ConversionReport, fileCount: number, inDir: string): void {
  if (report.summary.tests > 0) return;
  const parse = report.parseErrors.length ? ` (${report.parseErrors.length} file(s) could not be parsed)` : "";
  throw new UsageError(`no test classes found in ${inDir} — scanned ${fileCount} source file(s), none has @Test methods${parse}. Point --in at the test sources (e.g. src/test/java).`);
}

/** Quotes a path for copy-paste into a POSIX shell when it needs quoting. */
export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function parseReport(raw: string, path: string): ConversionReport {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new UsageError(`${path} is not valid JSON`);
  }
  const ok = typeof data === "object" && data !== null && "coverage" in data && "review" in data && "summary" in data && "transformations" in data;
  if (!ok) throw new UsageError(`${path} is not a pw-migrate conversion report`);
  return data as ConversionReport;
}

const isEntry = process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isEntry) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
