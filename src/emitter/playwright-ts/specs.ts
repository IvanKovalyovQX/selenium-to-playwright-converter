import { posix } from "node:path";
import type { IrHook, IrStep, IrTest, IrTestFile } from "../../ir/types.js";
import { kebabCase } from "../../passes/naming.js";
import { renderStep, type StepContext } from "./steps.js";

type BaseContext = Omit<StepContext, "declared" | "usesData">;

/** Renders one source test class as a Playwright spec file. */
export function renderSpec(file: IrTestFile, specPath: string, base: BaseContext): string {
  const dir = posix.dirname(specPath);
  const rel = (target: string): string => {
    const r = posix.relative(dir, target);
    return r.startsWith(".") ? r : `./${r}`;
  };
  let usesData = false;
  const body: string[] = [];
  const scope = (steps: IrStep[], params?: Map<string, string>): string[] => {
    const ctx: StepContext = { ...base, declared: new Set(), usesData: false, ...(params ? { params } : {}) };
    const lines = renderSteps(steps, ctx);
    usesData ||= ctx.usesData || !!params;
    return lines;
  };

  body.push(`// migrated from ${file.sourceFile} (${file.name}) by pw-migrate — review before relying on it`);
  body.push(`test.describe(${JSON.stringify(file.title)}, () => {`);
  for (const hook of file.hooks) body.push(...indent(renderHook(hook, scope), 1), "");
  const titles = new Set<string>();
  for (const test of file.tests) body.push(...indent(renderTest(test, uniqueTitle(test.name, titles), scope), 1), "");
  if (body[body.length - 1] === "") body.pop();
  body.push("});", "");

  const imports = [`import { test } from ${JSON.stringify(rel("fixtures/test"))};`];
  if (usesData) imports.push(`import { testData } from ${JSON.stringify(rel("data/test-data"))};`);
  return [...imports, "", ...body].join("\n");
}

export function specPathFor(file: IrTestFile, commonDir: string): string {
  const sourceDir = posix.dirname(file.sourceFile);
  const sub = sourceDir === commonDir ? "" : posix.relative(commonDir, sourceDir);
  const name = kebabCase(file.name.replace(/Tests?$|^Test(?=[A-Z])/g, "") || file.name);
  return posix.join("tests", sub, `${name}.spec.ts`);
}

function renderHook(hook: IrHook, scope: (steps: IrStep[]) => string[]): string[] {
  const header = `// hook: ${hook.name}`;
  if (hook.kind === "beforeAll" || hook.kind === "afterAll") {
    const lines = hook.steps.map((s) =>
      "infra" in s || ("wait" in s && s.class === "redundant")
        ? `// migration: ${"infra" in s ? s.infra.reason : `removed wait — ${s.meta.caveats[0] ?? ""}`}`
        : `// TODO (migration): page step in ${hook.kind} hook (Playwright's page is per test) [IR ${s.meta.id}] — ${s.meta.source.snippet}`,
    );
    return [header, ...lines];
  }
  const steps = scope(hook.steps);
  const actionable = steps.some((l) => l.trimStart().startsWith("await") || l.trimStart().startsWith("const"));
  if (!actionable) return [header, ...steps];
  return [header, `test.${hook.kind}(async ({ user }) => {`, ...indent(steps, 1), "});"];
}

function renderTest(test: IrTest, title: string, scope: (steps: IrStep[], params?: Map<string, string>) => string[]): string[] {
  const fn = test.skipped ? "test.skip" : "test";
  const details = test.tags?.length ? `{ tag: ${JSON.stringify(test.tags)} }, ` : "";
  const lines = [`// source: ${test.sourceName}()`];
  if (test.skipped) lines.push("// migration: disabled in the source (@Disabled/@Ignore/enabled=false)");
  const p = test.parameters;
  if (p?.datasetKey) {
    // Data-driven: one Playwright test per row, as the source ran once per row.
    const params = new Map(p.names.map((n, i) => [n, p.types[i] ?? "string"]));
    const titled = `\`${title.replace(/[`\\]/g, "\\$&").replace(/\$\{/g, "\\${")} (row \${index + 1})\``;
    lines.push(`// migration: data-driven (${p.source}) — ${p.rows.length} rows in testData.${p.datasetKey}`);
    lines.push(`for (const [index, row] of testData.${p.datasetKey}.entries()) {`);
    lines.push(...indent([`${fn}(${titled}, ${details}async ({ user }) => {`, ...indent(scope(test.steps, params), 1), "});"], 1), "}");
    return lines;
  }
  lines.push(`${fn}(${JSON.stringify(title)}, ${details}async ({ user }) => {`, ...indent(scope(test.steps), 1), "});");
  return lines;
}

function renderSteps(steps: IrStep[], ctx: StepContext): string[] {
  const lines: string[] = [];
  let via = "";
  for (const step of steps) {
    const chain = step.meta.via?.join(" → ") ?? "";
    if (chain !== via) {
      if (chain) lines.push(`// from ${chain}()`);
      via = chain;
    }
    lines.push(...renderStep(step, ctx));
  }
  return lines;
}

function uniqueTitle(title: string, taken: Set<string>): string {
  let t = title;
  for (let i = 2; taken.has(t); i++) t = `${title} (${i})`;
  taken.add(t);
  return t;
}

function indent(lines: string[], level: number): string[] {
  const pad = "  ".repeat(level);
  return lines.map((l) => (l ? pad + l : l));
}
