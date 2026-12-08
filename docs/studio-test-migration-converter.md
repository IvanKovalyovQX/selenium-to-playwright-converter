# Test Migration Converter (legacy frameworks → Playwright)

**Feature:** Test Migration Converter — convert legacy tests (Selenium, WebdriverIO, Cypress, Protractor) into Playwright
**Deliverable:** Standalone library + CLI — proof of concept (no Studio integration for now)
**Status:** Draft Specification (PoC)
**Priority:** Medium

---

> **Design note.** The converter is a **standalone library + CLI** (no Studio, no browser, nothing executed). It uses a proven shape: a per-framework **parser** reads source into an **intermediate representation (IR)**, and anything it cannot model is recorded as an `unknown` operation **for review, never guessed**. Emitted TypeScript is validated with the TypeScript compiler. **Target: Playwright TypeScript**; a Playwright Java emitter is possible later. Studio integration is intentionally **out of scope** for this PoC.

## 1. Overview

Teams carry large legacy suites (Selenium in Java/C#/Python/JS, plus WebdriverIO, Cypress, Protractor). This library converts them into Playwright — automatically where it can, with everything else clearly flagged for human review. It is an **assisted migration accelerator**, not a 100% transpiler.

The design is a compiler: each source framework has an **independent frontend** that parses into a shared **structured IR**; analysis passes normalize the IR (locators, waits, data); a single **emitter** produces Playwright TypeScript in a standard Playwright project layout (`tests/`, `pages/`, `fixtures/`, `data/`), plus a **conversion report**.

**Decided:** the IR is the single source of truth and is readable enough on its own — **no Gherkin/BDD mirror** is produced.

## 2. Goal & non-goals

**Goal:** turn a legacy suite into compilable, readable Playwright TypeScript in a standard Playwright layout, with high auto-conversion and honest, reviewable handling of the rest.

**Non-goals / explicit limits:**
- **Not** a 100% automatic transpiler. Realistic auto-conversion is partial; the remainder is flagged, not guessed.
- **No behavioral-equivalence guarantee.** Converted tests must be reviewed and run. The converter preserves intent faithfully but cannot prove parity.
- **Not** a running of the source tests. It reads and transforms code; nothing is executed.

## 3. Scope

| | |
|---|---|
| **Sources (one independent module each)** | Selenium-Java, Selenium-C#, Selenium-Python, Selenium-JS, WebdriverIO, Cypress, Protractor |
| **Target** | Playwright **TypeScript** (primary). Playwright Java — optional later emitter |
| **Independence** | Each source frontend is a self-contained module; adding or removing one never touches another (they only share the IR contract) |

Selenium bindings follow one WebDriver model, so the Selenium frontends share most IR mapping and differ mainly in the **language parser** (TS/Babel for JS, a Java parser, Python `ast`, Roslyn for C#).

**Selenium → Playwright TS, all languages (by design):** the architecture supports converting **every** Selenium language — Java, C#, Python, JS — into Playwright TypeScript; each is a separate language frontend into the same IR, sharing the Selenium→IR mapping, with one TS emitter. **This PoC converts Selenium-Java only**; C#/Python/JS are added later as additional frontends with no change to the IR or the emitter.

## 4. Architecture

Compiler pattern — **N frontends + M emitters**, not N×M converters, decoupled by the IR.

```text
source project
  → frontend (per framework): parse → STRUCTURED IR          [independent module]
  → analysis passes on IR:
        • locator catalog + de-duplication
        • wait classification (redundant / meaningful / unknown)
        • value & dataset extraction
        • structure / page-object assembly
  → emitter: IR → Playwright TypeScript (standard Playwright layout)
  → conversion report (coverage + every transformation)
```

The IR is the single source of truth; emitters and frontends never talk directly.

## 5. IR model (structured)

```ts
interface IrTest { name: string; tags?: string[]; hooks: IrHook[]; steps: IrStep[]; }
type IrStep =
  | { navigate: string }
  | { action: ActionKind; target: IrLocator; value?: IrValue }   // click, fill, select, check, hover, upload, press…
  | { assert: CheckKind; target?: IrLocator; value?: IrValue }
  | { wait: IrWait; class: "redundant" | "meaningful" | "unknown" }
  | { call: string; args: IrValue[] }        // helper/util/page-object call to resolve
  | { unknown: { source: string; reason: string } };  // never guessed; carried for review

interface IrLocator { strategy: "id"|"css"|"xpath"|"name"|"text"|"role"|"testid"; value: string; name?: string; }
interface IrValue  { kind: "literal"|"param"|"dataset"|"generated"; value: string; origin?: string; }
```

- `unknown` steps are first-class: carried through and surfaced, never silently converted.
- `IrLocator.name` feeds the locator catalog; `IrValue.origin` feeds dataset provenance.

## 6. Frontends (per framework)

- One module per source implementing a common `FrameworkParser` → IR.
- Reads with a language-appropriate parser; **nothing is executed**.
- Follows calls into page objects, helpers and utilities within the project where possible.
- What it cannot model becomes an `unknown` step with the original snippet and a reason — **never a guess**.

## 7. Analysis passes (on the IR)

### 7.1 Locator catalog + de-duplication
Collect every locator into a catalog, de-duplicate identical ones, and assemble page objects (a class per page/component), following a standard Page Object Model. **Policy:** faithful **passthrough by default** — a Selenium `By.cssSelector`/`By.xpath`/`By.id` becomes the equivalent Playwright locator unchanged. **Semantic upgrade** (`getByRole`/`getByLabel`/`getByTestId`) is offered as a **reviewable suggestion**, not applied automatically — a wrong "smart" guess breaks the test.

### 7.2 Wait classification
Classify every source wait:
- **redundant** (implicit waits, `WebDriverWait(visible/clickable)`, `sleep` before an interaction) → **removed**, Playwright auto-waits. A provenance comment notes the removal.
- **meaningful** (spinner-gone, poll a value, wait for a response, business timing) → **converted** to a Playwright web-first assertion (`expect(locator).toBeVisible()`, `waitForResponse`, polling `expect`).
- **unknown** → flagged for review, not deleted.

### 7.3 Value & dataset extraction
Hardcoded values and duplicates are centralized into a dataset/fixtures (`data/`), **deterministically** — a fixed value is parameterized, not randomized (randomizing would change what the test verifies); generation is used only where the source itself generated the value. Each extraction carries a provenance comment (what → where).

### 7.4 Structure / page-object assembly
Rebuild the project in the standard Playwright layout: `tests/`, `pages/`, `fixtures/`, `data/`, preserving the source's logical grouping.

## 8. Emitter — Playwright TypeScript

- Emits into the standard Playwright layout with a **readable-test style**: thin test bodies (semantic page-object calls), assertions encapsulated as `expect…` page-object methods, no raw waits/locators/inline data in tests.
- **Provenance comments** at each transformation (locator mapped, wait removed/converted, value → dataset, unknown step).
- Output must typecheck; `playwright test --list` should enumerate the converted tests.

## 9. Unknown / unconvertible handling

- Every `unknown` step emits a clearly-marked `// TODO (migration): <reason>` with a reference to the IR entry (and the original snippet), so a human finishes it.
- **Expectation set honestly:** on real legacy suites this will not be rare — custom utilities, conditional flows and framework magic need review. The unconvertible path is first-class, measured, and reported, not treated as an edge case.

## 10. Conversion report

Per run, a report with:
- **Coverage:** counts/percentages of steps and tests that are **auto-converted**, **best-effort** (converted with a caveat), and **manual** (`unknown`).
- **Transformations log:** every locator mapping, wait removal/conversion, and value→dataset extraction.
- **Review list:** every `unknown`, with file, test and reason.

## 11. Rule-based + optional AI pass

- A **deterministic rule engine** handles the mechanical majority.
- An **optional LLM pass** (any LLM backend) proposes idiomatic rewrites and resolves ambiguous mappings — but anything it is not confident about stays an `unknown`; **nothing is silently guessed**, and AI output is marked for review.

## 12. Delivery (PoC)

- Ships as a **standalone library + CLI**: point it at a legacy project → get a Playwright project + a conversion report. No Studio, no browser, nothing executed.
- **Studio integration is out of scope for this PoC.** The library is self-contained; wrapping it in a product later needs no change to the core.

### 12.1 CLI user flow

Command surface (`pw-migrate`):

| Command | Purpose |
|---|---|
| `pw-migrate frameworks` | list supported sources (PoC: `selenium-java`) |
| `pw-migrate analyze --from <src> --in <dir>` | **dry inspection** — scan and report findings + coverage estimate; writes nothing |
| `pw-migrate convert --from <src> --in <dir> --out <dir> [flags]` | run the conversion → Playwright project + report |
| `pw-migrate report [--input <report.json>]` | re-render the last conversion report |
| `--help`, `--version` | usage / version |

`convert` flags: `--to playwright-ts` (default), `--report <path>`, `--semantic-locators` (include upgrade *suggestions*, never auto-applied), `--emit-ir` (also write `ir.json`), `--verify` (run `tsc --noEmit` + `playwright test --list` after emit), `--dry-run` (compute + report, write nothing), `--on-unknown comment|skip` (default `comment`).

**Step-by-step flow**

1. **Install / invoke:** `npx pw-migrate …` (no install), or install the CLI globally.
2. **Analyze (safe, read-only):** point it at the legacy project. It reports test/file counts, the locator catalog (total vs unique), waits classified (redundant / meaningful / unknown), hardcoded values, an **estimated auto-conversion %**, and the list of likely review items. Nothing is written.
3. **Convert:** run `convert`. It writes the Playwright project to `--out` (`tests/`, `pages/`, `fixtures/`, `data/`) and a `conversion-report.md` + `.json`, and prints a summary.
4. **Review:** open the report — coverage (auto / best-effort / manual), every transformation (locator mapped, wait removed/converted, value → dataset), and every `// TODO (migration)` unknown with its IR reference. Finish the unknowns by hand.
5. **Verify:** with `--verify` (or manually) the converter runs `tsc --noEmit` and `npx playwright test --list` and records the result — the output compiles and the tests enumerate.
6. **Iterate:** re-run with adjusted flags (e.g. `--semantic-locators` for upgrade suggestions, `--emit-ir` to inspect the IR) until satisfied.

**Example session**

```console
$ npx pw-migrate analyze --from selenium-java --in ./legacy
Scanned 128 tests in 34 files · 212 locators (147 unique)
Waits: 96 (84 redundant · 9 meaningful · 3 unknown) · 61 hardcoded values
Estimated auto-conversion ~78% · 14 steps need review
Next: pw-migrate convert --from selenium-java --in ./legacy --out ./playwright

$ npx pw-migrate convert --from selenium-java --in ./legacy --out ./playwright --verify
Converted 128 tests → ./playwright  (tests/ pages/ fixtures/ data/)
Coverage: auto 78% · best-effort 11% · manual 11% (14 steps)
Verify: tsc ✓ · playwright test --list → 128 tests ✓
Report: ./conversion-report.md  (14 items to review)
exit 1   # done, items need review
```

**Exit codes:** `0` fully converted (no unknowns); `1` done, items need review; `2` usage/error.

**Outputs:** the Playwright project at `--out`; `conversion-report.md` (human) + `conversion-report.json` (machine); `ir.json` when `--emit-ir` is set.

## 13. Example (Selenium-Java → IR → Playwright TS)

**Source:**
```java
@Test public void addEmptyCoupon() {
  driver.get("https://shop.example.com/cart");
  new WebDriverWait(driver, Duration.ofSeconds(10))
    .until(ExpectedConditions.visibilityOfElementLocated(By.id("apply-coupon")));
  driver.findElement(By.id("apply-coupon")).click();
  Assert.assertEquals(driver.findElement(By.cssSelector(".coupon-error")).getText(),
                      "Please enter a coupon");
}
```

**IR:**
```jsonc
{ "test": "add empty coupon", "steps": [
  { "navigate": "/cart" },
  { "wait": { "kind": "visible", "target": "#apply-coupon" }, "class": "redundant" },
  { "action": "click", "target": { "strategy": "id", "value": "apply-coupon", "name": "applyCouponButton" } },
  { "assert": "textEquals", "target": { "strategy": "css", "value": ".coupon-error" },
    "value": { "kind": "dataset", "value": "Please enter a coupon", "origin": "addEmptyCoupon" } }
]}
```

**Playwright TS:**
```ts
// data/messages.ts
export const messages = { emptyCoupon: "Please enter a coupon" }; // migrated from addEmptyCoupon (was hardcoded)

test("Cart - apply empty coupon", async ({ user }) => {
  await user.app.cartPage.openPage();
  // migration: removed WebDriverWait visible(#apply-coupon) — Playwright auto-waits
  await user.app.cartPage.clickApplyCouponButton();           // By.id("apply-coupon")
  await user.app.cartPage.expectCouponErrorVisible(messages.emptyCoupon); // By.css(".coupon-error")
});
```

## 14. MVP Scope

### MVP — one source, one target
- **Selenium-Java → Playwright TypeScript**, end to end: frontend → IR → passes (locator catalog, wait classification, dataset extraction) → emitter → report.
- Standalone CLI + the IR contract and `unknown` handling.

### After MVP (independent additions)
- Add frontends one at a time: Selenium-JS, Cypress, WebdriverIO, Protractor, Selenium-Python, Selenium-C#.
- Optional Playwright-Java emitter.
- Semantic-locator upgrade suggestions; LLM-assisted pass.

## 15. Open Questions (with recommendations)

- **Q-01 Source order after MVP:** which framework second? *(Recommended: Selenium-JS or Cypress — JS parser already available, fastest to add.)*
- **Q-02 Playwright-Java emitter:** build it, or TS-only? *(Recommended: TS-only until there's demand to stay in Java.)*
- **Q-03 AI pass in MVP:** include the optional LLM pass in MVP or rules-only first? *(Recommended: rules-only MVP; add the LLM pass once coverage is measured.)*
- **Q-04 Semantic-locator upgrade:** suggest-only (reviewable) vs auto-apply with high confidence? *(Recommended: suggest-only — never auto-change a locator.)*
- **Q-05 Coverage target:** set a minimum auto-conversion % to call the MVP done? *(Recommended: measure first on a real suite, then set a target; don't pre-commit a number.)*

## 16. Acceptance Criteria

- [ ] A Selenium-Java project converts to a compiling Playwright TypeScript project in a standard Playwright layout (`tests/`, `pages/`, `fixtures/`, `data/`).
- [ ] The PoC converts Selenium-Java; the IR and the emitter are unchanged when other Selenium languages (C#/Python/JS) are added later as frontends.
- [ ] The emitted suite typechecks and `playwright test --list` enumerates the converted tests.
- [ ] Locators are catalogued and de-duplicated into page objects; Selenium locators map faithfully (passthrough); semantic upgrades are suggestions only.
- [ ] Redundant Selenium waits are removed; meaningful waits are converted to web-first assertions; unknown waits are flagged.
- [ ] Hardcoded/duplicate values are centralized into `data/` deterministically, with provenance comments.
- [ ] Every transformation has a provenance comment; every unconvertible step is a marked `unknown` referencing the IR, never a silent guess.
- [ ] A conversion report gives auto / best-effort / manual coverage and lists every `unknown`.
- [ ] The converter runs as a standalone CLI without Studio or a browser.
- [ ] No Gherkin/BDD artifact is produced (IR is the single source of truth).

## 17. Final Decisions

| Area | Decision |
|---|---|
| Nature | Assisted migration accelerator — not a 100% transpiler; review-first; no behavioral-parity guarantee |
| Architecture | Compiler pattern: per-framework **frontend → IR → passes → emitter**; IR is the single source of truth |
| Intermediate representation | Structured IR only — **no Gherkin/BDD mirror** (IR is readable enough) |
| Sources | Selenium (Java/C#/Python/JS), WebdriverIO, Cypress, Protractor — one independent module each |
| Selenium languages | All of Java/C#/Python/JS → Playwright TS **by design**; **PoC converts Java only** |
| Target | Playwright TypeScript (primary); Playwright Java optional later |
| Locators | Faithful passthrough default; semantic upgrade suggest-only |
| Waits | Remove redundant; convert meaningful; flag unknown |
| Data | Centralize hardcoded/duplicate values into `data/` deterministically, with provenance |
| Unknowns | First-class, marked, referenced to IR, reported — never guessed |
| Output | Playwright TS in a standard Playwright layout, readable-test style, with provenance comments + a conversion report |
| Delivery | Standalone library + CLI (**PoC**); Studio integration out of scope for now |
| MVP | Selenium-Java → Playwright TypeScript, rules-based |
