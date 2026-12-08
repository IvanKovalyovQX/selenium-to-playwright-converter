import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main, shellQuote } from "../src/cli/main.js";

const FIXTURE = resolve("test/fixtures/legacy-shop");
// Inside the repository so the emitted project resolves @playwright/test and typescript from node_modules.
const WORK = mkdtempSync(join(resolve(".tmp-test-")));

async function run(...argv: string[]): Promise<{ code: number; output: string }> {
  const lines: string[] = [];
  const code = await main(argv, (s) => lines.push(s));
  return { code, output: lines.join("\n") };
}

afterAll(() => rmSync(WORK, { recursive: true, force: true }));

describe("pw-migrate CLI", () => {
  it("lists frameworks and prints version/help", async () => {
    expect((await run("frameworks")).output).toContain("selenium-java");
    expect((await run("--version")).output).toBe("0.1.0");
    expect((await run("--help")).code).toBe(0);
  });

  it("exits 2 on usage errors", async () => {
    expect((await run()).code).toBe(2);
    expect((await run("convert", "--from", "cypress", "--in", FIXTURE, "--out", WORK)).code).toBe(2);
    expect((await run("analyze", "--from", "selenium-java")).code).toBe(2);
    expect((await run("convert", "--from", "selenium-java", "--in", FIXTURE, "--out", FIXTURE)).code).toBe(2);
    expect((await run("convert", "--bogus")).code).toBe(2);
  });

  it("analyze is read-only and reports a coverage estimate", async () => {
    const { code, output } = await run("analyze", "--from", "selenium-java", "--in", FIXTURE);
    expect(code).toBe(1);
    expect(output).toMatch(/Scanned 8 tests in 3 files · \d+ locators \(\d+ unique\)/);
    expect(output).toMatch(/Estimated auto-conversion ~\d+% · 5 steps need review \(5 review items\)/);
    // U2: the fixture path contains a space; the suggested command must be copy-pasteable.
    expect(output).toContain(`--in ${shellQuote(FIXTURE)} --out`);
    expect(shellQuote(FIXTURE)).toMatch(/^'.* .*'$/);
  });

  it("converts a BasePage/super(driver)-style project with high auto coverage (D1)", async () => {
    const { output } = await run("analyze", "--from", "selenium-java", "--in", resolve("test/fixtures/base-page"));
    expect(output).toContain("Estimated auto-conversion ~95% · 1 steps need review (1 review items)");
  });

  it("--verify without installed dependencies is skipped with instructions (U1)", async () => {
    const out = mkdtempSync(join(tmpdir(), "pw-migrate-verify-"));
    try {
      const { code, output } = await run("convert", "--from", "selenium-java", "--in", FIXTURE, "--out", out, "--report", join(out, "report"), "--verify");
      expect(code).toBe(1);
      expect(output).toContain("Verify: skipped — dependencies not installed (@playwright/test, typescript) — run `npm install` in");
      expect(readFileSync(join(out, "report.md"), "utf8")).toContain("Skipped: dependencies not installed");
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("--dry-run writes nothing", async () => {
    const out = join(WORK, "dry");
    const { output } = await run("convert", "--from", "selenium-java", "--in", FIXTURE, "--out", out, "--report", join(WORK, "dry-report"), "--dry-run");
    expect(output).toContain("nothing was written");
    expect(output).toMatch(/^Dry run: would convert 8 tests → /); // U3
    expect(existsSync(out)).toBe(false);
    expect(existsSync(join(WORK, "dry-report.md"))).toBe(false);
  });

  it("converts the fixture to a project that typechecks and enumerates (--verify)", async () => {
    const out = join(WORK, "playwright");
    const report = join(WORK, "conversion-report");
    const { code, output } = await run("convert", "--from", "selenium-java", "--in", FIXTURE, "--out", out, "--report", report, "--verify", "--emit-ir");
    expect(output).toContain("Verify: tsc ✓ · playwright test --list → 8 tests ✓");
    expect(code).toBe(1); // done, items need review
    for (const dir of ["tests", "pages", "fixtures", "data"]) expect(existsSync(join(out, dir))).toBe(true);
    expect(existsSync(join(out, "ir.json"))).toBe(true);

    const json = JSON.parse(readFileSync(`${report}.json`, "utf8"));
    expect(json.verify.tsc.ok).toBe(true);
    expect(json.coverage.tests.total).toBe(8);
    expect(json.review.every((r: { id: string; file: string; reason: string }) => r.id && r.file && r.reason)).toBe(true);
    const md = readFileSync(`${report}.md`, "utf8");
    expect(md).toContain("## Coverage");
    expect(md).toContain("## Review list (5)");
    expect(md).toContain("## Transformations");

    const rerendered = await run("report", "--input", `${report}.json`);
    expect(rerendered.output).toBe(md);
  }, 120_000);

  it("refuses an input without test classes and writes nothing (N6)", async () => {
    const out = join(WORK, "no-tests");
    const res = await run("convert", "--from", "selenium-java", "--in", resolve("test/fixtures/base-page/src/test/java/org/acme/pages"), "--out", out);
    expect(res.code).toBe(2);
    expect(existsSync(out)).toBe(false);
  });

  it("exits 0 when everything converts", async () => {
    const { code } = await run("analyze", "--from", "selenium-java", "--in", resolve("test/fixtures/clean"));
    expect(code).toBe(0);
  });
});
