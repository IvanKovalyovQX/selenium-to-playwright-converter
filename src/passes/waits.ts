import type { IrLocator, IrStep, IrSuite, IrTransformation, IrWait, WaitClass } from "../ir/types.js";

/**
 * Wait classification (spec §7.2):
 *  - redundant  → removed (Playwright auto-waits);
 *  - meaningful → converted to a web-first assertion;
 *  - unknown    → flagged for review, never deleted silently.
 */
export function classifyWaits(suite: IrSuite): void {
  for (const file of suite.files) {
    for (const hook of file.hooks) classifySteps(hook.steps, suite.transformations);
    for (const test of file.tests) classifySteps(test.steps, suite.transformations);
  }
}

function classifySteps(steps: IrStep[], log: IrTransformation[]): void {
  steps.forEach((step, i) => {
    if (!("wait" in step)) return;
    const next = steps.slice(i + 1).find((s) => !("infra" in s) && !("wait" in s && s.class === "redundant"));
    const { cls, reason } = classify(step.wait, next);
    step.class = cls;
    step.meta.caveats.push(reason);
    if (cls === "unknown") step.meta.confidence = "manual";
    log.push({
      kind: cls === "redundant" ? "wait-removed" : cls === "meaningful" ? "wait-converted" : "wait-flagged",
      stepId: step.meta.id,
      detail: `${describeWait(step.wait)}: ${reason}`,
    });
  });
}

function classify(wait: IrWait, next: IrStep | undefined): { cls: WaitClass; reason: string } {
  switch (wait.kind) {
    case "implicit":
    case "pageLoad":
      return { cls: "redundant", reason: "global timeout — Playwright auto-waits (set timeouts in playwright.config.ts)" };
    case "visible":
    case "clickable":
    case "present":
      if (wait.target && sameTarget(wait.target, next)) {
        return { cls: "redundant", reason: "the next step uses the same element and Playwright auto-waits" };
      }
      return { cls: "meaningful", reason: "converted to a web-first assertion (the element is not used right after the wait)" };
    case "invisible":
    case "textPresent":
    case "urlContains":
    case "urlEquals":
    case "titleEquals":
    case "titleContains":
      return { cls: "meaningful", reason: "converted to a web-first assertion" };
    case "sleep":
      if (next && "action" in next && next.target) {
        return { cls: "redundant", reason: "fixed sleep before an interaction — Playwright auto-waits" };
      }
      return { cls: "unknown", reason: "fixed sleep not followed by an interaction — may encode business timing; review" };
    case "custom":
      return { cls: "unknown", reason: "custom wait condition cannot be classified automatically" };
  }
}

function sameTarget(target: IrLocator, step: IrStep | undefined): boolean {
  if (!step || !("target" in step) || !step.target) return false;
  return step.target.strategy === target.strategy && step.target.value === target.value;
}

export function describeWait(wait: IrWait): string {
  const target = wait.target ? `(${wait.target.origin ?? wait.target.value})` : wait.value ? `(${JSON.stringify(wait.value.value)})` : "";
  const timeout = wait.timeoutMs !== undefined ? ` ${wait.timeoutMs}ms` : "";
  return `${wait.kind}${target}${timeout}`;
}
