import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/report/render.js";
import { analyzeJava, testngClass } from "./helpers.js";

describe("review list grouping (acceptance finding D3)", () => {
  const helper = `public class Helper { public static void go(WebDriver d) { d.switchTo().frame("f"); } }`;
  const test = testngClass('Helper.go(driver); Helper.go(driver); WebElement el = Other.find(driver); el.click(); el.clear();');
  const { report } = analyzeJava({ "Helper.java": helper, "SampleTest.java": test });

  it("groups repeated hits on one source line and folds dependent steps under their root", () => {
    expect(report.coverage.steps.manual).toBe(5);
    expect(report.review).toHaveLength(2);
    const [frame, find] = report.review;
    expect(frame).toMatchObject({ file: "Helper.java", occurrences: ["SampleTest.sample#1", "SampleTest.sample#2"], dependents: [] });
    expect(find).toMatchObject({ id: "SampleTest.sample#3", dependents: ["SampleTest.sample#4", "SampleTest.sample#5"] });
  });

  it("shows the grouping in the markdown report", () => {
    const md = renderMarkdown(report);
    expect(md).toContain("## Review list (2)");
    expect(md).toContain("1 more call site(s): `SampleTest.sample#2`");
    expect(md).toContain("2 dependent step(s): `SampleTest.sample#4` `SampleTest.sample#5`");
  });
});

describe("convert summary shows parse errors (acceptance finding N4)", () => {
  it("names unparsed files next to the review count", async () => {
    const { renderConvertSummary } = await import("../src/report/render.js");
    const { report } = analyzeJava({ "Broken.java": "class B { void x( {", "SampleTest.java": testngClass('driver.get("https://a.test/");') });
    const summary = renderConvertSummary(report, "r.md");
    expect(summary).toContain("Parse errors: 1 file(s) could not be read: Broken.java");
    expect(summary).toContain("(0 items to review + 1 unparsed file(s))");
  });
});
