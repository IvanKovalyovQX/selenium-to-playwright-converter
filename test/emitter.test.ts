import { describe, expect, it } from "vitest";
import { convertJava, testngClass } from "./helpers.js";

const SOURCE = testngClass(`
  driver.get("https://shop.example.com/cart");
  new WebDriverWait(driver, Duration.ofSeconds(10)).until(ExpectedConditions.visibilityOfElementLocated(By.id("apply-coupon")));
  driver.findElement(By.id("apply-coupon")).click();
  Assert.assertEquals(driver.findElement(By.cssSelector(".coupon-error")).getText(), "Please enter a coupon");
  ((JavascriptExecutor) driver).executeScript("x");`);

describe("Playwright TS emitter", () => {
  const { files } = convertJava({ "SampleTest.java": SOURCE });
  const file = (p: string) => files.find((f) => f.path === p)?.content ?? "";

  it("emits the standard Playwright layout", () => {
    expect(files.map((f) => f.path).sort()).toEqual([
      "data/test-data.ts", "fixtures/test.ts", "package.json", "pages/app.ts", "pages/cart-page.ts",
      "playwright.config.ts", "tests/sample.spec.ts", "tsconfig.json",
    ]);
    expect(file("playwright.config.ts")).toContain('baseURL: "https://shop.example.com"');
  });

  it("keeps test bodies thin: page-object calls, data references and provenance comments only", () => {
    const spec = file("tests/sample.spec.ts");
    expect(spec).toContain("await user.app.cartPage.openPage();");
    expect(spec).toContain('// migration: removed wait visible(By.id("apply-coupon")) 10000ms');
    expect(spec).toContain('await user.app.cartPage.clickApplyCoupon(); // By.id("apply-coupon")');
    expect(spec).toContain("await user.app.cartPage.expectCouponErrorText(testData.couponErrorText);");
    expect(spec).not.toMatch(/page\.locator|waitForTimeout|"Please enter a coupon"/);
  });

  it("marks every unknown with a TODO referencing the IR entry and original snippet", () => {
    const spec = file("tests/sample.spec.ts");
    expect(spec).toContain("// TODO (migration): JavaScript execution (JavascriptExecutor) needs manual migration [IR SampleTest.sample#5]");
    expect(spec).toContain('//   original: ((JavascriptExecutor) driver).executeScript("x");');
  });

  it("encapsulates assertions as expect… page-object methods", () => {
    const page = file("pages/cart-page.ts");
    expect(page).toContain("async expectCouponErrorText(expected: string): Promise<void> {");
    expect(page).toContain("await expect(this.couponError).toHaveText(expected);");
    expect(file("data/test-data.ts")).toContain('couponErrorText: "Please enter a coupon",');
  });

  it("omits TODO markers with --on-unknown skip (they stay in the report)", () => {
    const skipped = convertJava({ "SampleTest.java": SOURCE }, { onUnknown: "skip" });
    expect(skipped.files.find((f) => f.path === "tests/sample.spec.ts")!.content).not.toContain("TODO (migration)");
    expect(skipped.report.review).toHaveLength(1);
  });

  it("never produces a Gherkin/BDD artifact", () => {
    expect(files.some((f) => /\.feature$|gherkin/i.test(f.path))).toBe(false);
  });
});

describe("data-driven output (acceptance finding N2)", () => {
  it("emits one test per row and the rows into data/", () => {
    const { files } = convertJava({
      "T.java": `import org.junit.jupiter.params.*; class LoginTest { WebDriver driver;
        @ParameterizedTest @ValueSource(ints = {1, 2}) void pick(int n) { Assertions.assertEquals(driver.findElements(By.cssSelector("li")).size(), n); } }`,
    });
    const spec = files.find((f) => f.path === "tests/login.spec.ts")!.content;
    expect(spec).toContain("for (const [index, row] of testData.pickRows.entries()) {");
    expect(spec).toContain("test(`pick (row ${index + 1})`, async ({ user }) => {");
    expect(spec).toContain("expectLiCount(row.n)");
    expect(files.find((f) => f.path === "data/test-data.ts")!.content).toContain("pickRows: [\n    { n: 1 },\n    { n: 2 },\n  ],");
  });
});
