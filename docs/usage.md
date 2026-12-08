# Using pw-migrate

`pw-migrate` converts legacy UI tests into a Playwright TypeScript project. It reads your test
sources, builds an intermediate representation (IR), and writes a Playwright project plus a
conversion report. Nothing is executed and no browser is started.

It is an **assisted migration**: what it can convert safely, it converts; everything else is marked
`// TODO (migration)` in the code and listed in the report. Expect to review and finish the output.

- [Supported sources](#supported-sources)
- [Installation](#installation)
- [Migration workflow](#migration-workflow)
- [CLI reference](#cli-reference)
- [npm scripts](#npm-scripts)
- [The generated project](#the-generated-project)
- [Reading the report](#reading-the-report)
- [Programmatic API](#programmatic-api)
- [Troubleshooting](#troubleshooting)

## Supported sources

| `--from` | Source |
|---|---|
| `selenium-java` | Selenium WebDriver, Java bindings, with JUnit 4, JUnit 5 or TestNG |

Only plain WebDriver calls are understood (`driver.findElement(By…)`, `driver.get(…)`,
`WebDriverWait`, `@FindBy` page objects…). Wrapper frameworks with their own API — **Selenide**
(`$("…")`, `open(…)`), Serenity, custom DSLs — are not: their calls are flagged for review, so the
coverage will be low. Run `analyze` first to see what to expect.

Requirements: Node.js 20 or newer. Java is **not** needed (the converter has its own Java parser).

## Installation

The package is not published to npm. Pick one of these.

**From a clone (recommended while it is a PoC)**

```console
git clone https://github.com/IvanKovalyovQX/selenium-to-playwright-converter.git
cd selenium-to-playwright-converter
npm install          # also builds dist/ (prepare script)
node dist/cli/main.js --help
```

To get a global `pw-migrate` command from the clone:

```console
npm link
pw-migrate --help
```

**As a dev dependency of another project (installs from GitHub and builds on install)**

```console
npm install --save-dev github:IvanKovalyovQX/selenium-to-playwright-converter
npx pw-migrate --help
```

The examples below write `pw-migrate`; replace it with `node dist/cli/main.js` if you did not link
or install it.

## Migration workflow

Assume the legacy project is in `./legacy` and the Playwright project should go to `./playwright`.

### 1. Analyze (read-only)

```console
pw-migrate analyze --from selenium-java --in ./legacy
```

Output for the bundled sample project (`npm run demo:analyze`):

```text
Scanned 8 tests in 3 files · 30 locators (22 unique)
Waits: 7 (4 redundant · 2 meaningful · 1 unknown) · 18 hardcoded values
Estimated auto-conversion ~89% · 5 steps need review (5 review items)
Next: pw-migrate convert --from selenium-java --in test/fixtures/legacy-shop --out ./playwright
```

Point `--in` at the **project root** (or `src/`), not only at `src/test/java`: page objects and
helpers often live in `src/main/java`, and the converter can only follow calls into classes it
scanned. `node_modules`, `target`, `build`, `out`, `bin` and hidden folders are skipped.

Add `--json` to print the full report as JSON instead of the summary.

### 2. Convert

```console
pw-migrate convert --from selenium-java --in ./legacy --out ./playwright
```

This writes the Playwright project to `./playwright` and the report to `./conversion-report.md`
and `./conversion-report.json` (in the current folder; change with `--report`). Preview first with
`--dry-run`, which writes nothing.

`convert` overwrites the files it generates but never deletes other files in `--out`, so it is safe
to re-run after improving the source or the converter. It refuses an `--out` that is, or contains,
the source folder.

### 3. Review

Open `conversion-report.md`: coverage, every transformation made, and the **review list** — one row
per place that needs a human. In the code, search for `TODO (migration)`; each marker shows the
original source line and an IR reference (`[IR LoginTest.validLogin#3]`) that matches the report.
See [Reading the report](#reading-the-report).

### 4. Verify that the output compiles

```console
cd playwright && npm install && cd ..
pw-migrate convert --from selenium-java --in ./legacy --out ./playwright --verify
```

`--verify` runs `tsc --noEmit` and `playwright test --list` in the output folder, using its locally
installed packages only (nothing is downloaded). Without `npm install` in the output, verification
is skipped and the summary says what to do.

### 5. Run the tests

```console
cd playwright
npx playwright install    # browsers, once
npx playwright test
```

Set `baseURL` in `playwright.config.ts` if the source had no absolute URL, or to target another
environment.

## CLI reference

```text
pw-migrate frameworks
pw-migrate analyze --from <src> --in <dir> [--locators semantic|passthrough] [--semantic-locators] [--json]
pw-migrate convert --from <src> --in <dir> --out <dir> [options]
pw-migrate report  [--input <report.json>]
pw-migrate --help | --version
```

| Command | What it does |
|---|---|
| `frameworks` | Lists the supported `--from` values |
| `analyze` | Scans and prints counts and a coverage estimate; writes nothing |
| `convert` | Writes the Playwright project and the conversion report |
| `report` | Re-renders a saved report as Markdown (default `./conversion-report.json`) |

`convert` options:

| Option | Default | Effect |
|---|---|---|
| `--to playwright-ts` | `playwright-ts` | Target (the only one in this version) |
| `--report <path>` | `./conversion-report.md` | Report location; a `.json` is written next to it |
| `--dry-run` | off | Print the summary and the file count; write nothing |
| `--verify` | off | Run `tsc --noEmit` and `playwright test --list` on the output |
| `--emit-ir` | off | Also write `<out>/ir.json` (the IR, for debugging or tooling) |
| `--locators semantic\|passthrough` | `semantic` | `semantic` uses `getByRole`/`getByTestId`/`getByLabel`/`getByPlaceholder` where they select the same element; `passthrough` keeps every source locator verbatim |
| `--semantic-locators` | off | List further, not exactly equivalent upgrades as comments and in the report; never applied |
| `--on-unknown comment\|skip` | `comment` | `skip` leaves the `TODO (migration)` markers out of the code (they stay in the report) |

Exit codes:

| Code | Meaning |
|---|---|
| `0` | Everything converted automatically |
| `1` | Done, but something needs review: manual steps, unparseable files, or failed verification |
| `2` | Usage error: unknown flag or framework, missing folder, no source files, no test classes |

Exit code `1` is the normal result for a real suite. In CI, treat `2` as a failure and `1` as "report
to review".

## npm scripts

Inside a clone of this repository:

| Script | Does |
|---|---|
| `npm run build` | Compile `src/` to `dist/` |
| `npm run build:clean` | Delete `dist/` and compile again |
| `npm run build:watch` | Recompile on change |
| `npm run typecheck` | Strict type check of `src/` and `test/` |
| `npm test` / `npm run test:watch` | Unit and end-to-end tests (vitest) |
| `npm run check` | Typecheck + tests + build (run before publishing or pushing) |
| `npm run frameworks` | `pw-migrate frameworks` |
| `npm run analyze -- <args>` | `pw-migrate analyze <args>` |
| `npm run convert -- <args>` | `pw-migrate convert <args>` |
| `npm run report -- <args>` | `pw-migrate report <args>` |
| `npm run demo:analyze` | Analyze the bundled sample project (`test/fixtures/legacy-shop`) |
| `npm run demo:convert` | Convert the sample into `.tmp/demo/playwright` (report in `.tmp/demo/`) |

Arguments after `--` go to the CLI:

```console
npm run convert -- --from selenium-java --in ../legacy --out ../playwright --verify
```

npm runs scripts from the repository root, so relative `--in`/`--out`/`--report` paths are resolved
from there, not from your current folder; use absolute paths when in doubt. The CLI scripts use
`dist/`, so run `npm run build` after changing the source. The sample project has
review items on purpose, so `demo:analyze` and `demo:convert` exit with code 1 and npm prints an
error footer; the output above it is the result.

## The generated project

```text
playwright/
  playwright.config.ts   baseURL = most common origin in the source navigations
  package.json           @playwright/test, typescript
  tsconfig.json
  tests/*.spec.ts        one spec per source test class (package folders kept)
  pages/*.ts             one page object per page; pages/app.ts groups them
  fixtures/test.ts       `test` with a `user` fixture: { page, app }
  data/test-data.ts      hardcoded values and data-provider rows, with provenance
  ir.json                only with --emit-ir
```

A converted test from the sample project (`npm run demo:convert`):

```ts
test("valid login shows welcome", async ({ user }) => {
  // from LoginPage.loginAs()
  // migration: clear() + sendKeys() merged into fill()
  await user.app.loginPage.fillUsernameInput(testData.usernameInput); // @FindBy(id = "username")
  // migration: sendKeys() → fill() (fill replaces the field value instead of appending)
  await user.app.loginPage.fillPasswordInput(testData.passwordInput); // @FindBy(css = "input[name='password']")
  await user.app.loginPage.clickSignInButton(); // @FindBy(xpath = "//button[text()='Sign in']")
  await user.app.homePage.expectWelcomeMessageText(testData.welcomeMessageText); // By.cssSelector("[data-testid='welcome']")
  await user.app.loginPage.expectTitle(testData.pageTitle);
  // from HomePage.logout()
  await user.app.homePage.clickLogoutLink(); // By.linkText("Log out")
});
```

Each line keeps the source locator as a comment, and `// migration:` comments explain every change.

Conversion rules in short:

- **Locators** are de-duplicated and placed in page objects. Where a Playwright-recommended locator
  selects the same element, it is used instead of the source one:

  | Source | Generated |
  |---|---|
  | `By.xpath("(//li[@role='tab' and text()='yarn'])[1]")` | `getByRole("tab", { name: "yarn", exact: true }).first()` |
  | `By.xpath("//button[text()='Sign in']")`, `//a[.='…']`, `//h2[normalize-space()='…']` | `getByRole("button" / "link" / "heading", { name, exact: true })` (+ `level` for headings) |
  | `//*[@role='dialog' and @aria-label='Confirm']`, `//a[contains(text(),'Help')]` | `getByRole("dialog", { name: "Confirm", exact: true })`, `getByRole("link", { name: "Help" })` |
  | `By.linkText("Log out")` / `By.partialLinkText("Log")` | `getByRole("link", { name: "Log out", exact: true })` / `{ name: "Log" }` |
  | `[data-testid='x']`, `input[placeholder='x']`, `button[aria-label='x']` | `getByTestId("x")`, `getByPlaceholder("x", { exact: true })`, `getByLabel("x", { exact: true })` |

  Everything else is kept verbatim (`#id`, `[name=…]`, other CSS, `xpath=…`): ids, classes,
  positions (`[2]`) or descendant paths carry no role or accessible name to translate.
  `--locators passthrough` keeps every source locator verbatim; `--semantic-locators` lists the
  remaining upgrades that are not exactly equivalent, as suggestions.
- **Waits**: redundant ones (implicit waits, waits on the element used next, sleeps before an
  interaction) are removed; meaningful ones become web-first `expect(...)` assertions; anything else
  is flagged.
- **Assertions** (JUnit, TestNG, Hamcrest, AssertJ) become `expect…` page-object methods.
- **Values** go to `data/test-data.ts`. Fixed values stay fixed; values the source generated
  (`System.currentTimeMillis()`, `UUID.randomUUID()`) become generator functions. Keys say what
  the value is for: one value per element keeps the element's name (`welcomeMessageText`); when
  an element is checked against several texts, each key is named after its value
  (`headingInstallation`, `headingReleaseNotes`). Numbers and values without letters are numbered
  (`orderTotalText`, `orderTotalText2`).
- **Data-driven tests** whose rows are literals in the source (`@DataProvider` returning
  `new Object[][]{…}`, `@ValueSource`, `@CsvSource`) become one Playwright test per row; other
  providers are flagged.
- **Driver setup and teardown** is removed (configure it in `playwright.config.ts`).
- **Not converted, always flagged**: `if`/loops/`try`, `JavascriptExecutor`, frame/alert/window
  switches (and the steps after them are marked best-effort), calls into code outside the scanned
  folder.

## Reading the report

**Coverage** counts steps and tests as:

| Level | Meaning |
|---|---|
| auto | Converted with no caveat |
| best-effort | Converted, but check it (a caveat explains why, e.g. `sendKeys` → `fill`, a step after an unconverted frame switch) |
| manual | Not converted: a `TODO (migration)` in the code |

A test is manual if any step is manual, best-effort if any step has a caveat.

**Review list**: one row per place to fix. Repeated hits on the same source line (a helper called
from several tests) are grouped under *Also affects*, and so are steps that failed only because of
an earlier unconverted statement. Fixing the first row often fixes its dependents.

**Transformations**: every change the converter made (wait removed, URL made relative, values
extracted…), with the IR reference.

**Files that could not be parsed** are listed separately; the rest of the project still converts.

`conversion-report.json` has the same content for tooling (`coverage`, `summary`, `review`,
`transformations`, `parseErrors`, `verify`).

## Programmatic API

The package is ESM and ships TypeScript types.

```ts
import {
  getFramework, analyze, convert,
  readSources, writeFiles, verifyOutput,
  renderMarkdown, exitCodeFor,
} from "pw-migrate";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const framework = getFramework("selenium-java");
if (!framework) throw new Error("unsupported framework");

const inDir = resolve("legacy");
const outDir = resolve("playwright");
const sources = await readSources(inDir, framework.extensions);

// Read-only: IR + report, nothing written.
const { report: estimate } = analyze(framework, sources, inDir);
console.log(estimate.coverage.steps);

// Full conversion: returns the files; you decide where they go.
const { files, report, suite } = convert(framework, sources, inDir, { outDir, onUnknown: "comment" });
await writeFiles(outDir, files);

report.verify = verifyOutput(outDir); // after `npm install` in outDir; otherwise `skipped` explains why
await writeFile("conversion-report.md", renderMarkdown(report));
process.exitCode = exitCodeFor(report); // 0 or 1, as the CLI
```

| Export | Signature | Purpose |
|---|---|---|
| `frameworks` | `readonly FrameworkParser[]` | Registered source frontends |
| `getFramework` | `(id) => FrameworkParser \| undefined` | Look one up by `--from` id |
| `readSources` | `(root, extensions) => Promise<SourceFile[]>` | Read sources (relative `/` paths, build folders skipped) |
| `analyze` | `(framework, files, sourceRoot, { semanticLocators? }) => { suite, report }` | Parse + passes; no output |
| `convert` | `(framework, files, sourceRoot, { outDir?, onUnknown?, locators?, semanticLocators? }) => { suite, files, report }` | Full pipeline; returns `EmittedFile[]` (`{ path, content }`) |
| `writeFiles` | `(outDir, files) => Promise<void>` | Write emitted files (creates folders, overwrites) |
| `verifyOutput` | `(outDir) => VerifyResult` | `tsc --noEmit` + `playwright test --list` in `outDir` |
| `renderMarkdown` | `(report) => string` | The Markdown report |
| `exitCodeFor` | `(report) => 0 \| 1` | The CLI's exit code for a report |
| `VERSION`, `targets` | | Tool version, supported targets |

Types (`IrSuite`, `IrStep`, `ConversionReport`, `ReviewItem`, `FrameworkParser`, `SourceFile`,
`EmittedFile`, …) are exported too. `convert` and `analyze` never throw on bad source: unparseable
files end up in `report.parseErrors`, unsupported code as manual steps.

Sources do not have to come from disk: `files` is just `{ path, content }[]`, so you can feed them
from git, an archive or a web upload.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `no test classes found in … none has @Test methods` (exit 2) | `--in` points at helpers or page objects only. Point it at the project root or `src/`. |
| `no .java files found in …` (exit 2) | Wrong folder, or the sources are in a skipped folder (`target`, `build`, `out`, `bin`, hidden). |
| Coverage near 0%, many "is not defined in the scanned project" items | The suite uses a wrapper framework (e.g. Selenide) or its page objects were not scanned. Widen `--in`; wrapper APIs are not supported. |
| Steps calling your own helpers are flagged | The helper class is outside `--in`. Include it. |
| `Verify: skipped — …` | Run `npm install` in the output folder, then convert again with `--verify`. |
| `tsc ✗` in verification | Details are in the report's *Verification* section. Please report it: generated code should always compile. |
| `Parse errors: … could not be read` | That file uses syntax the parser does not support. It is listed in the report; the rest is converted. |
| `npm run convert …` says `Cannot find module …/dist/cli/main.js` | Run `npm run build` first. |
