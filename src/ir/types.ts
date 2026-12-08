/**
 * Intermediate representation (IR) — the single source of truth between
 * frontends (one per source framework) and emitters (one per target).
 *
 * Step shapes follow spec §5 (key-discriminated). Extensions over the spec
 * sketch are additive and documented inline:
 *  - every step carries `meta` (stable id, source location, confidence);
 *  - `infra` steps record removed driver/browser lifecycle code;
 *  - page-level actions (goBack/reload…) have no `target`;
 *  - `linkText`/`partialLinkText` strategies keep Selenium link semantics.
 */

export type Confidence = "auto" | "best-effort" | "manual";

export interface SourceRef {
  file: string;
  line: number;
  snippet: string;
}

export interface StepMeta {
  /** Stable IR reference, e.g. `CartTest.addEmptyCoupon#2`. */
  id: string;
  source: SourceRef;
  confidence: Confidence;
  /** Why a step is best-effort/manual, or what was transformed. */
  caveats: string[];
  /** Call chain when the step came from a followed page-object/helper call. */
  via?: string[];
  /** For a manual step that only fails because an earlier step failed: that step's id (root cause). */
  dependsOn?: string;
  /** Page object the step runs against (set by the locator-catalog/structure pass). */
  page?: string;
}

export type LocatorStrategy =
  | "id"
  | "css"
  | "xpath"
  | "name"
  | "text"
  | "role"
  | "testid"
  | "linkText"
  | "partialLinkText"
  | "label"
  | "placeholder";

export interface IrLocator {
  strategy: LocatorStrategy;
  value: string;
  /** Readable name (from a source field, or derived by the catalog pass). */
  name?: string;
  /** Page-object owner hint (source page-object class), set by the frontend. */
  page?: string;
  /** Catalog entry id, set by the locator-catalog pass. */
  ref?: string;
  /** Original source expression, e.g. `By.id("apply-coupon")`. */
  origin?: string;
  /** Options of a semantic locator: accessible name, exact match, heading level. */
  options?: { name?: string; exact?: boolean; level?: number };
  /** Pick one match by position (0 = `.first()`), as an XPath `(…)[n]` did. */
  nth?: number;
}

export type GeneratorKind = "timestamp" | "uuid";

export type ValuePart = { literal: string } | { generate: GeneratorKind };

export interface IrValue {
  kind: "literal" | "param" | "dataset" | "generated";
  /** Literal text, param name, dataset key, or readable generator expression. */
  value: string;
  type?: "string" | "number" | "boolean";
  /** Provenance: where the value came from (test, method, variable). */
  origin?: string;
  /** For `generated`: how to build the value. */
  parts?: ValuePart[];
  /** For `generated`: identity of one generation event (shared by reuses). */
  ref?: string;
  /** For `dataset`: the literal that was extracted (kept for review). */
  original?: string;
}

export type ActionKind =
  | "click"
  | "doubleClick"
  | "fill"
  | "clear"
  | "select"
  | "check"
  | "hover"
  | "upload"
  | "press"
  | "goBack"
  | "goForward"
  | "reload";

export type CheckKind =
  | "textEquals"
  | "textContains"
  | "visible"
  | "hidden"
  | "enabled"
  | "disabled"
  | "checked"
  | "unchecked"
  | "valueEquals"
  | "attributeEquals"
  | "count"
  | "titleEquals"
  | "titleContains"
  | "urlEquals"
  | "urlContains";

export type WaitKind =
  | "implicit"
  | "pageLoad"
  | "visible"
  | "clickable"
  | "present"
  | "invisible"
  | "textPresent"
  | "urlContains"
  | "urlEquals"
  | "titleEquals"
  | "titleContains"
  | "sleep"
  | "custom";

export interface IrWait {
  kind: WaitKind;
  target?: IrLocator;
  value?: IrValue;
  timeoutMs?: number;
}

export type WaitClass = "redundant" | "meaningful" | "unknown";

export type SelectBy = "label" | "value" | "index";

export type IrStep =
  | { navigate: string; meta: StepMeta }
  | { action: ActionKind; target?: IrLocator; value?: IrValue; selectBy?: SelectBy; meta: StepMeta }
  | { assert: CheckKind; target?: IrLocator; value?: IrValue; attribute?: string; meta: StepMeta }
  | { wait: IrWait; class: WaitClass; meta: StepMeta }
  | { call: string; args: IrValue[]; meta: StepMeta }
  | { infra: { reason: string }; meta: StepMeta }
  | { unknown: { source: string; reason: string }; meta: StepMeta };

export type HookKind = "beforeEach" | "afterEach" | "beforeAll" | "afterAll";

export interface IrHook {
  kind: HookKind;
  name: string;
  steps: IrStep[];
}

export interface IrTest {
  name: string;
  /** Source method name (stable identifier). */
  sourceName: string;
  tags?: string[];
  skipped?: boolean;
  /** Test-specific hooks (JUnit/TestNG hooks are class-level: see IrTestFile.hooks). */
  hooks: IrHook[];
  steps: IrStep[];
  /** Data-driven test: one run per row; steps reference columns as `param` values. */
  parameters?: IrParameters;
}

export interface IrParameters {
  names: string[];
  types: ("string" | "number" | "boolean")[];
  rows: IrValue[][];
  /** Where the rows came from, e.g. `@DataProvider "users"`. */
  source: string;
  /** Dataset key holding the rows (set by the dataset pass). */
  datasetKey?: string;
}

export interface IrTestFile {
  /** Group name (source class), e.g. `CartTest`. */
  name: string;
  title: string;
  sourceFile: string;
  hooks: IrHook[];
  tests: IrTest[];
}

export interface IrCatalogEntry {
  ref: string;
  page: string;
  name: string;
  locator: IrLocator;
  usages: string[];
  suggestion?: string;
  /** Set when the source locator was rewritten to a Playwright-recommended one: the original `strategy=value`. */
  rewrittenFrom?: string;
}

export interface IrDatasetEntry {
  key: string;
  value: IrValue;
  /** For data-driven tests: the rows, column names first. */
  rows?: { names: string[]; rows: IrValue[][] };
  /** Human-readable provenance: what was extracted from where. */
  provenance: string[];
}

export interface IrTransformation {
  kind: "locator" | "wait-removed" | "wait-converted" | "wait-flagged" | "dataset" | "infra-removed" | "unknown";
  stepId?: string;
  detail: string;
}

export interface IrSuite {
  framework: string;
  sourceRoot: string;
  baseUrl?: string;
  files: IrTestFile[];
  catalog: IrCatalogEntry[];
  dataset: IrDatasetEntry[];
  transformations: IrTransformation[];
  /** Files that could not be parsed at all. */
  parseErrors: { file: string; message: string }[];
}

export function isStep<K extends string>(step: IrStep, key: K): step is Extract<IrStep, Record<K, unknown>> {
  return key in step;
}

export function allSteps(file: IrTestFile): IrStep[] {
  return [...file.hooks.flatMap((h) => h.steps), ...file.tests.flatMap((t) => [...t.hooks.flatMap((h) => h.steps), ...t.steps])];
}
