export class UsageError extends Error {}

export interface ParsedArgs {
  command?: string;
  flags: Map<string, string | true>;
}

const VALUE_FLAGS = new Set(["--from", "--in", "--out", "--to", "--report", "--on-unknown", "--input", "--locators"]);
const BOOLEAN_FLAGS = new Set(["--semantic-locators", "--emit-ir", "--verify", "--dry-run", "--help", "-h", "--version", "-v", "--json"]);

export function parseArgs(argv: string[]): ParsedArgs {
  const flags = new Map<string, string | true>();
  let command: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i] as string;
    const [name, inline] = raw.startsWith("--") && raw.includes("=") ? [raw.slice(0, raw.indexOf("=")), raw.slice(raw.indexOf("=") + 1)] : [raw, undefined];
    if (VALUE_FLAGS.has(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${name} needs a value`);
      flags.set(name, value);
    } else if (BOOLEAN_FLAGS.has(name)) {
      flags.set(name, true);
    } else if (name.startsWith("-")) {
      throw new UsageError(`unknown option ${name}`);
    } else if (!command) {
      command = name;
    } else {
      throw new UsageError(`unexpected argument ${name}`);
    }
  }
  return command ? { command, flags } : { flags };
}

export function required(args: ParsedArgs, flag: string): string {
  const v = args.flags.get(flag);
  if (typeof v !== "string") throw new UsageError(`${flag} is required`);
  return v;
}

export function optional(args: ParsedArgs, flag: string): string | undefined {
  const v = args.flags.get(flag);
  return typeof v === "string" ? v : undefined;
}

export const HELP = `pw-migrate — assisted migration of legacy UI tests to Playwright TypeScript

Usage:
  pw-migrate frameworks
      List supported source frameworks.
  pw-migrate analyze --from <src> --in <dir> [--locators semantic|passthrough] [--semantic-locators] [--json]
      Dry inspection: findings + coverage estimate. Writes nothing.
  pw-migrate convert --from <src> --in <dir> --out <dir> [options]
      Convert to a Playwright project + conversion report.
  pw-migrate report [--input <report.json>]
      Re-render a conversion report (default ./conversion-report.json).

Convert options:
  --to playwright-ts          Target (default and only target in this version)
  --report <path>             Report path (default ./conversion-report.md, plus .json)
  --locators semantic|passthrough
                              semantic (default): use getByRole/getByTestId/getByLabel/getByPlaceholder
                              where equivalent to the source locator; passthrough: keep them verbatim
  --semantic-locators         Also list upgrades that are not equivalent, as suggestions (never applied)
  --emit-ir                   Also write <out>/ir.json
  --verify                    Run tsc --noEmit and playwright test --list on the output
  --dry-run                   Compute and print the summary; write nothing
  --on-unknown comment|skip   How unconvertible steps appear in code (default comment)

  --help, --version

Exit codes: 0 fully converted · 1 done, items need review · 2 usage/error`;
