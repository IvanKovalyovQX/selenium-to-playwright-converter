import { manualCount, pct, type ConversionReport, type CoverageCounts } from "./report.js";

function coverageLine(c: CoverageCounts): string {
  return `auto ${pct(c.auto, c.total)} · best-effort ${pct(c.bestEffort, c.total)} · manual ${pct(c.manual, c.total)}`;
}

/** Short console summary (used by `analyze`). */
export function renderAnalyzeSummary(r: ConversionReport): string {
  const s = r.summary;
  const lines = [
    `Scanned ${s.tests} tests in ${s.files} files · ${s.locators.total} locators (${s.locators.unique} unique)`,
    `Waits: ${s.waits.total} (${s.waits.redundant} redundant · ${s.waits.meaningful} meaningful · ${s.waits.unknown} unknown) · ${s.hardcodedValues} hardcoded values`,
    `Estimated auto-conversion ~${pct(r.coverage.steps.auto, r.coverage.steps.total)} · ${manualCount(r)} steps need review (${r.review.length} review items)`,
  ];
  if (r.parseErrors.length) lines.push(`Parse errors: ${r.parseErrors.length} file(s) could not be read (see report)`);
  return lines.join("\n");
}

/** Short console summary (used by `convert`). */
export function renderConvertSummary(r: ConversionReport, reportPath?: string, dryRun = false): string {
  const lines = [
    `${dryRun ? "Dry run: would convert" : "Converted"} ${r.summary.tests} tests${r.outDir ? ` → ${r.outDir}` : ""}  (tests/ pages/ fixtures/ data/)`,
    `Coverage: ${coverageLine(r.coverage.steps)} (${manualCount(r)} steps)`,
  ];
  if (r.verify?.skipped) {
    lines.push(`Verify: skipped — ${r.verify.skipped}`);
  } else if (r.verify) {
    const tsc = r.verify.tsc.ok ? "tsc ✓" : "tsc ✗";
    const list = r.verify.list.ok ? `playwright test --list → ${r.verify.list.tests ?? "?"} tests ✓` : "playwright test --list ✗";
    lines.push(`Verify: ${tsc} · ${list}${r.verify.tsc.ok && r.verify.list.ok ? "" : " (details in the report)"}`);
  }
  if (r.parseErrors.length) lines.push(`Parse errors: ${r.parseErrors.length} file(s) could not be read: ${r.parseErrors.map((e) => e.file).join(", ")} (see report)`);
  const unparsed = r.parseErrors.length ? ` + ${r.parseErrors.length} unparsed file(s)` : "";
  if (reportPath) lines.push(`Report: ${reportPath}  (${r.review.length} items to review${unparsed})`);
  return lines.join("\n");
}

const cell = (s: string | number): string => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");

/** Full human-readable report (conversion-report.md). */
export function renderMarkdown(r: ConversionReport): string {
  const s = r.summary;
  const c = r.coverage;
  const out: string[] = [
    "# Conversion report",
    "",
    `- Tool: ${r.tool.name} ${r.tool.version}`,
    `- Source: \`${r.sourceRoot}\` (${r.framework})`,
    ...(r.outDir ? [`- Output: \`${r.outDir}\` (Playwright TypeScript)`] : []),
    "",
    "> This is an assisted migration, not a guaranteed-equivalent transpilation. Review every item below and run the converted tests.",
    "",
    "## Coverage",
    "",
    "| | Total | Auto | Best-effort | Manual |",
    "|---|---|---|---|---|",
    `| Steps | ${c.steps.total} | ${c.steps.auto} (${pct(c.steps.auto, c.steps.total)}) | ${c.steps.bestEffort} (${pct(c.steps.bestEffort, c.steps.total)}) | ${c.steps.manual} (${pct(c.steps.manual, c.steps.total)}) |`,
    `| Tests | ${c.tests.total} | ${c.tests.auto} (${pct(c.tests.auto, c.tests.total)}) | ${c.tests.bestEffort} (${pct(c.tests.bestEffort, c.tests.total)}) | ${c.tests.manual} (${pct(c.tests.manual, c.tests.total)}) |`,
    "",
    "A test is *manual* if any of its steps is manual, *best-effort* if any step carries a caveat.",
    "",
    "## Summary",
    "",
    `- Test files: ${s.files} · tests: ${s.tests} · steps: ${s.steps}`,
    `- Locators: ${s.locators.total} usages, ${s.locators.unique} unique, in ${s.pages} page objects`,
    `- Waits: ${s.waits.total} — ${s.waits.redundant} redundant (removed), ${s.waits.meaningful} meaningful (converted), ${s.waits.unknown} unknown (flagged)`,
    `- Hardcoded values: ${s.hardcodedValues} usages → ${s.datasetEntries} entries in \`data/test-data.ts\``,
    "",
  ];
  if (r.verify?.skipped) {
    out.push("## Verification", "", `Skipped: ${r.verify.skipped}`, "");
  } else if (r.verify) {
    out.push("## Verification", "");
    out.push(`- \`tsc --noEmit\`: ${r.verify.tsc.ok ? "passed" : "FAILED"}`);
    out.push(`- \`playwright test --list\`: ${r.verify.list.ok ? `passed (${r.verify.list.tests ?? "?"} tests)` : "FAILED"}`);
    for (const [name, res] of [["tsc", r.verify.tsc], ["playwright", r.verify.list]] as const) {
      if (!res.ok && res.output) out.push("", `<details><summary>${name} output</summary>`, "", "```", res.output.slice(0, 4000), "```", "</details>");
    }
    out.push("");
  }
  out.push(`## Review list (${r.review.length})`, "");
  if (!r.review.length) out.push("Nothing to review.", "");
  else {
    out.push("Repeated hits on the same source line are grouped; *dependent* steps failed only because of this item.", "");
    out.push("| Level | IR ref | Location | Test / hook | Reason | Source | Also affects |", "|---|---|---|---|---|---|---|");
    for (const i of r.review) {
      const more = i.occurrences.length - 1;
      const also = [more ? `${more} more call site(s)` : "", i.dependents.length ? `${i.dependents.length} dependent step(s)` : ""].filter(Boolean).join(", ");
      const refs = [...i.occurrences.slice(1), ...i.dependents].map((x) => `\`${x}\``).join(" ");
      out.push(`| ${i.level} | \`${i.id}\` | ${cell(i.file)}:${i.line} | ${cell(i.test)} | ${cell(i.reason)} | \`${cell(i.snippet)}\` | ${also}${refs ? `: ${refs}` : ""} |`);
    }
    out.push("");
  }
  if (r.parseErrors.length) {
    out.push("## Files that could not be parsed", "");
    for (const e of r.parseErrors) out.push(`- \`${e.file}\`: ${e.message}`);
    out.push("");
  }
  if (r.suggestions.length) {
    out.push("## Semantic locator suggestions (not applied)", "", "| Page | Source locator | Suggestion |", "|---|---|---|");
    for (const sug of r.suggestions) out.push(`| ${sug.page} | \`${cell(sug.locator)}\` | \`${cell(sug.suggestion)}\` |`);
    out.push("");
  }
  out.push(`## Transformations (${r.transformations.length})`, "", "| Kind | IR ref | Detail |", "|---|---|---|");
  for (const t of r.transformations) out.push(`| ${t.kind} | ${t.stepId ? `\`${t.stepId}\`` : ""} | ${cell(t.detail)} |`);
  out.push("");
  return out.join("\n");
}
