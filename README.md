# pw-migrate — Test Migration Converter (PoC)

Standalone library + CLI that converts legacy UI tests into **Playwright TypeScript**.
Spec: [`docs/studio-test-migration-converter.md`](docs/studio-test-migration-converter.md).

It is an **assisted migration accelerator, not a 100% transpiler**: whatever it cannot model is
carried as an `unknown` step, marked `// TODO (migration)` in the code and listed in the report —
never guessed. Nothing is executed and no browser is started. There is no behavioral-equivalence
guarantee: review and run the converted tests.

**PoC scope:** Selenium-Java (JUnit 4/5, TestNG) → Playwright TypeScript, rules-based.

## Quick start

```console
npm install                 # installs dependencies and builds dist/
npm run demo:analyze        # try it on the bundled sample project
npm run demo:convert        # → .tmp/demo/playwright + .tmp/demo/conversion-report.md

npm run analyze -- --from selenium-java --in ./legacy
npm run convert -- --from selenium-java --in ./legacy --out ./playwright --verify
```

**Full guide: [`docs/usage.md`](docs/usage.md)**: installation, the migration workflow, CLI
reference, npm scripts, the generated project, reading the report, the programmatic API and
troubleshooting.

The CLI is also available as `node dist/cli/main.js …`, or as `pw-migrate …` after `npm link`.

| Command | Purpose |
|---|---|
| `frameworks` | list supported sources |
| `analyze --from <src> --in <dir>` | read-only scan: counts, locator catalog, wait classes, coverage estimate (`--json` for the full report) |
| `convert --from <src> --in <dir> --out <dir>` | write the Playwright project + `conversion-report.md/.json` |
| `report [--input <report.json>]` | re-render a saved report |

`convert` flags: `--to playwright-ts` (default), `--report <path>` (default `./conversion-report.md` + `.json`),
`--locators semantic|passthrough` (default `semantic`: Playwright-recommended locators where equivalent),
`--semantic-locators` (further suggestions only, never applied), `--emit-ir` (`<out>/ir.json`), `--verify`
(`tsc --noEmit` + `playwright test --list` in the output, using locally installed binaries only — run
`npm install` in the output first; without it verification is skipped with instructions),
`--dry-run` (write nothing), `--on-unknown comment|skip`.

Exit codes: `0` fully converted · `1` done, items need review (unknowns, unparseable files or failed verification) · `2` usage/error.

`convert` overwrites files it generates in `--out` but never deletes other files there. It refuses an
`--out` that is, or contains, the source directory.

## Output layout

```
playwright.config.ts   baseURL = most common origin in the source navigations
tests/*.spec.ts        one spec per source test class (source package folders preserved)
pages/*.ts             one page object per page/component + pages/app.ts aggregator
fixtures/test.ts       `user` fixture: { page, app }
data/test-data.ts      centralized values with provenance comments
```

Test bodies stay thin — `await user.app.cartPage.clickApplyCoupon(); // By.id("apply-coupon")` —
with assertions as `expect…` page-object methods and a provenance comment at every transformation.

## Architecture

```
src/
  ir/types.ts                     IR contract (single source of truth)
  frontends/types.ts              FrameworkParser interface
  frontends/java/                 Java lexer + parser (no external dependency)
  frontends/selenium-java/        Selenium-Java → IR (symbolic evaluation, follows page objects/helpers)
  passes/                         waits → locator catalog/page assembly → dataset extraction
  emitter/playwright-ts/          IR → Playwright TS project (pure: returns files)
  report/                         coverage, transformations, review list (md + json)
  cli/                            pw-migrate
```

Frontends and emitters only share the IR. A new source (Selenium-JS, Cypress, …) is a new folder
under `src/frontends/` implementing `FrameworkParser`, registered in `src/index.ts`; the IR and the
emitter do not change.

### IR extensions over the spec sketch (§5)

All additive: `meta` on every step (stable id `Class.method#n`, source file/line/snippet, confidence
`auto|best-effort|manual`, caveats, call chain `via`, owning page, `dependsOn` = root-cause step of a dependent unknown); an `infra` step for removed driver
lifecycle code; page-level actions (`goBack`, `reload`, …) without a target; `linkText` /
`partialLinkText` locator strategies; `generated` values carry `parts` (`literal` / `timestamp` / `uuid`).
Class-level JUnit/TestNG hooks live on `IrTestFile.hooks`.

## Conversion rules (Selenium-Java)

| Source | Result |
|---|---|
| `By.linkText/partialLinkText`; XPath of a role (explicit `@role` or `button`/`a`/`h1-6`) by text or aria-label, incl. `(…)[n]`; CSS `[data-testid]`, `[aria-label]`, `[placeholder]` | Playwright-recommended `getByRole/getByTestId/getByLabel/getByPlaceholder` (+ `.first()`/`.nth()`) |
| other `By.id/cssSelector/xpath/name/className/tagName`, `@FindBy` | passthrough `page.locator(...)` (`#id`, `xpath=…`); `--locators passthrough` keeps all locators verbatim |
| `click`, `sendKeys` (→ `fill`; `clear()+sendKeys()` merged), `Keys.X` (→ `press`), `clear`, `Select.selectBy*`, `Actions.moveToElement/click/doubleClick` | page-object action method |
| JUnit 4/5, TestNG `assertEquals/True/False`, Hamcrest `assertThat(x, equalTo/containsString)`, AssertJ `assertThat(x).isEqualTo/contains/isTrue` on `getText`, `getAttribute`, `isDisplayed/Enabled/Selected`, `findElements().size()`, `getTitle`, `getCurrentUrl` | `expect…` page-object method (web-first assertion) |
| implicit/page-load waits; `WebDriverWait` visible/clickable/present on the element used next; `sleep` before an interaction | **removed** (provenance comment) |
| other visibility waits, invisibility, text, URL and title waits | **converted** to `expect(...)` with the source timeout |
| other sleeps, custom `until(lambda)` | **flagged** (`unknown`) |
| driver creation/quit, window sizing, `PageFactory`, `WebDriverManager`, browser options, logging | removed as infrastructure (comment) |
| `if`/loops/`try`, `JavascriptExecutor`, frames/windows/alerts, data-driven parameters, calls outside the scanned project, anything else | `unknown` / `call` → `// TODO (migration)` + review list |

Values used for input or verification go to `data/test-data.ts`, deduplicated deterministically.
Keys name the purpose (`welcomeMessageText`); several texts for the same element are named after
their value (`headingInstallation`, `headingReleaseNotes`), not numbered. A
fixed value stays fixed; only values the source generated (`System.currentTimeMillis()`,
`UUID.randomUUID()`) become generators. Navigation paths stay in the page objects (`openPage()`).

## Decisions taken for the spec's open questions

Q-02 TS-only · Q-03 rules-only (no LLM pass) · Q-04 semantic locators applied where exactly equivalent
(changed from suggest-only on request; `--locators passthrough` restores verbatim locators), others suggest-only · Q-05 no
coverage target yet (measure first). Q-01 (next frontend) is left open.

## Known limitations (PoC)

- Selenium-Java only. The Java parser is purpose-built: unusual syntax becomes an `unknown` statement or a
  parse error listed in the report — never a crash or a guess.
- Locators of `List<WebElement>` items (`get(i)`), relative locators and `@FindBys/@FindAll` are flagged.
- `beforeAll`/`afterAll` hooks that drive the page are flagged (Playwright's `page` is per test).
- Page context for page-level checks (title/URL) comes from the last navigation, so it may sit on the "previous" page object.

The review list has one row per place to fix: repeated hits on the same source line (a helper reached
from several tests) are grouped, and steps that failed only because of an earlier unconverted statement
are listed as its dependents. Coverage still counts every step.

## Development

```console
npm run check       # typecheck + tests + build
npm test            # vitest: parser, frontend, passes, emitter, CLI (incl. end-to-end tsc + playwright --list)
npm run typecheck   # strict tsc over src + test
npm run build       # or build:clean / build:watch
```
