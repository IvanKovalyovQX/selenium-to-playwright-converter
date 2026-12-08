import type { IrSuite } from "../ir/types.js";
import { extractDataset } from "./dataset.js";
import { buildLocatorCatalog, type CatalogOptions } from "./locator-catalog.js";
import { classifyWaits } from "./waits.js";

/** Runs the analysis passes in order. Each pass mutates the IR in place. */
export function runPasses(suite: IrSuite, opts: CatalogOptions = {}): IrSuite {
  classifyWaits(suite);
  buildLocatorCatalog(suite, opts);
  extractDataset(suite);
  flagSuiteLevelHooks(suite);
  for (const step of suite.files.flatMap((f) => [...f.hooks.flatMap((h) => h.steps), ...f.tests.flatMap((t) => t.steps)])) {
    if ("unknown" in step) suite.transformations.push({ kind: "unknown", stepId: step.meta.id, detail: step.unknown.reason });
    if ("infra" in step) suite.transformations.push({ kind: "infra-removed", stepId: step.meta.id, detail: step.infra.reason });
  }
  return suite;
}

/** Playwright's `page` is test-scoped, so page steps in beforeAll/afterAll hooks need manual migration. */
function flagSuiteLevelHooks(suite: IrSuite): void {
  for (const hook of suite.files.flatMap((f) => f.hooks).filter((h) => h.kind === "beforeAll" || h.kind === "afterAll")) {
    for (const step of hook.steps) {
      if ("infra" in step || ("wait" in step && step.class === "redundant") || step.meta.confidence === "manual") continue;
      step.meta.confidence = "manual";
      step.meta.caveats.push(`page step in a ${hook.kind} hook — Playwright's page fixture is per test; move it to beforeEach or a setup project`);
    }
  }
}
