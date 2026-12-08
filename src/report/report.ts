import type { Confidence, IrStep, IrSuite, IrTransformation } from "../ir/types.js";

export interface CoverageCounts {
  total: number;
  auto: number;
  bestEffort: number;
  manual: number;
}

/**
 * One place to review. Steps that hit the same source line for the same reason
 * (e.g. a helper reached from several tests) are grouped in `occurrences`;
 * steps that only failed because of this one are listed in `dependents`.
 */
export interface ReviewItem {
  id: string;
  occurrences: string[];
  dependents: string[];
  level: "manual" | "best-effort";
  file: string;
  line: number;
  test: string;
  reason: string;
  snippet: string;
}

export interface VerifyResult {
  /** Set when verification could not run (e.g. dependencies not installed); explains what to do. */
  skipped?: string;
  tsc: { ok: boolean; output: string };
  list: { ok: boolean; tests?: number; output: string };
}

export interface ConversionReport {
  tool: { name: string; version: string };
  framework: string;
  sourceRoot: string;
  outDir?: string;
  summary: {
    files: number;
    tests: number;
    steps: number;
    locators: { total: number; unique: number };
    waits: { total: number; redundant: number; meaningful: number; unknown: number };
    hardcodedValues: number;
    datasetEntries: number;
    pages: number;
  };
  coverage: { steps: CoverageCounts; tests: CoverageCounts };
  transformations: IrTransformation[];
  review: ReviewItem[];
  suggestions: { page: string; locator: string; suggestion: string }[];
  parseErrors: { file: string; message: string }[];
  verify?: VerifyResult;
}

const empty = (): CoverageCounts => ({ total: 0, auto: 0, bestEffort: 0, manual: 0 });

function add(c: CoverageCounts, level: Confidence): void {
  c.total++;
  if (level === "auto") c.auto++;
  else if (level === "best-effort") c.bestEffort++;
  else c.manual++;
}

/** Builds the conversion report from the (pass-processed) IR. Deterministic: no timestamps. */
export function buildReport(suite: IrSuite, opts: { version: string; outDir?: string; semanticLocators?: boolean }): ConversionReport {
  const steps = empty();
  const tests = empty();
  const raw: (ReviewItem & { dependsOn?: string })[] = [];
  const waits = { total: 0, redundant: 0, meaningful: 0, unknown: 0 };
  let testCount = 0;

  const visit = (list: IrStep[], owner: string): Confidence => {
    let worst: Confidence = "auto";
    for (const step of list) {
      if ("wait" in step) {
        waits.total++;
        waits[step.class]++;
      }
      if ("infra" in step) continue;
      const level = step.meta.confidence;
      add(steps, level);
      if (level === "manual" || (level === "best-effort" && worst === "auto")) worst = level;
      if (level !== "auto") {
        raw.push({
          id: step.meta.id,
          occurrences: [step.meta.id],
          dependents: [],
          ...(step.meta.dependsOn ? { dependsOn: step.meta.dependsOn } : {}),
          level,
          file: step.meta.source.file,
          line: step.meta.source.line,
          test: owner,
          reason: "unknown" in step ? step.unknown.reason : step.meta.caveats.join("; "),
          snippet: step.meta.source.snippet,
        });
      }
    }
    return worst;
  };

  for (const file of suite.files) {
    for (const hook of file.hooks) visit(hook.steps, `${file.name} (${hook.kind}: ${hook.name})`);
    for (const test of file.tests) {
      testCount++;
      add(tests, visit(test.steps, `${file.name} › ${test.name}`));
    }
  }

  const review = groupReview(raw);

  return {
    tool: { name: "pw-migrate", version: opts.version },
    framework: suite.framework,
    sourceRoot: suite.sourceRoot,
    ...(opts.outDir ? { outDir: opts.outDir } : {}),
    summary: {
      files: suite.files.length,
      tests: testCount,
      steps: steps.total,
      locators: { total: suite.catalog.reduce((n, e) => n + e.usages.length, 0), unique: suite.catalog.length },
      waits,
      hardcodedValues: suite.transformations.filter((t) => t.kind === "dataset").length,
      datasetEntries: suite.dataset.length,
      pages: new Set(suite.catalog.map((e) => e.page)).size,
    },
    coverage: { steps, tests },
    transformations: suite.transformations,
    review,
    suggestions: opts.semanticLocators
      ? suite.catalog.filter((e) => e.suggestion).map((e) => ({ page: e.page, locator: e.locator.origin ?? e.locator.value, suggestion: e.suggestion as string }))
      : [],
    parseErrors: suite.parseErrors,
  };
}

function groupReview(raw: (ReviewItem & { dependsOn?: string })[]): ReviewItem[] {
  const byLocation = new Map<string, ReviewItem>();
  const byStepId = new Map<string, ReviewItem>();
  const dependent: (ReviewItem & { dependsOn?: string })[] = [];
  for (const item of raw) {
    if (item.dependsOn) {
      dependent.push(item);
      continue;
    }
    const key = `${item.level}|${item.file}|${item.line}|${item.reason}`;
    const existing = byLocation.get(key);
    if (existing) existing.occurrences.push(item.id);
    else byLocation.set(key, { ...item, occurrences: [item.id], dependents: [] });
    byStepId.set(item.id, byLocation.get(key) as ReviewItem);
  }
  for (const item of dependent) {
    const root = byStepId.get(item.dependsOn as string);
    if (root) root.dependents.push(item.id);
    else byLocation.set(`dep|${item.id}`, { ...item, occurrences: [item.id], dependents: [] });
    byStepId.set(item.id, root ?? (byLocation.get(`dep|${item.id}`) as ReviewItem));
  }
  return [...byLocation.values()].map(({ id, occurrences, dependents, level, file, line, test, reason, snippet }) => ({
    id, occurrences, dependents, level, file, line, test, reason, snippet,
  }));
}

export function pct(part: number, total: number): string {
  return total ? `${Math.round((part / total) * 100)}%` : "n/a";
}

/** Manual steps (every one is counted, even when grouped in the review list). */
export function manualCount(report: ConversionReport): number {
  return report.coverage.steps.manual;
}

/** Exit code contract (spec §12.1): 0 fully converted, 1 done with review items, 2 usage/error. */
export function exitCodeFor(report: ConversionReport): 0 | 1 {
  const verifyFailed = report.verify ? !report.verify.tsc.ok || !report.verify.list.ok : false;
  return manualCount(report) > 0 || report.parseErrors.length > 0 || verifyFailed ? 1 : 0;
}
