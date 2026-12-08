import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { VerifyResult } from "./report/report.js";

const REQUIRED_PACKAGES = ["@playwright/test", "typescript"];

/** Packages the emitted project needs but cannot resolve from `outDir` (Node resolution walks up). */
export function missingDependencies(outDir: string): string[] {
  return REQUIRED_PACKAGES.filter((pkg) => {
    for (let dir = resolve(outDir); ; dir = dirname(dir)) {
      if (existsSync(join(dir, "node_modules", pkg, "package.json"))) return false;
      if (dirname(dir) === dir) return true;
    }
  });
}

/**
 * Runs `tsc --noEmit` and `playwright test --list` in the emitted project.
 * Uses locally resolvable binaries only (`npx --no-install`); nothing is downloaded and no browser is launched.
 * When the project's dependencies are not installed, verification is skipped with instructions instead.
 */
export function verifyOutput(outDir: string): VerifyResult {
  const missing = missingDependencies(outDir);
  if (missing.length) {
    const skipped = `dependencies not installed (${missing.join(", ")}) — run \`npm install\` in ${outDir}, then re-run convert with --verify (or run \`npx tsc --noEmit\` and \`npx playwright test --list\` there)`;
    return { skipped, tsc: { ok: false, output: skipped }, list: { ok: false, output: skipped } };
  }
  const run = (args: string[]): { ok: boolean; output: string } => {
    const res = spawnSync("npx", ["--no-install", ...args], { cwd: outDir, encoding: "utf8", timeout: 300_000, shell: process.platform === "win32" });
    const output = `${res.stdout ?? ""}${res.stderr ?? ""}${res.error ? String(res.error) : ""}`.trim();
    return { ok: res.status === 0, output };
  };
  const tsc = run(["tsc", "--noEmit", "-p", "."]);
  const list = run(["playwright", "test", "--list"]);
  const total = /Total:\s+(\d+)\s+tests?/.exec(list.output);
  return { tsc, list: { ...list, ...(total?.[1] ? { tests: Number(total[1]) } : {}) } };
}
