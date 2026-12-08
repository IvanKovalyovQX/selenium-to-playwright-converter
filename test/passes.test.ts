import { describe, expect, it } from "vitest";
import { suggestSemantic } from "../src/passes/locator-catalog.js";
import { deriveLocatorName, memberName, pageNameForUrl } from "../src/passes/naming.js";
import { analyzeJava, convertJava, testngClass, testSteps } from "./helpers.js";

const waitOf = (body: string) => {
  const { suite } = analyzeJava({ "SampleTest.java": testngClass(body) });
  return testSteps(suite).filter((s) => "wait" in s);
};

describe("wait classification (spec §7.2)", () => {
  it("removes implicit waits and visible/clickable waits on the element used next", () => {
    const waits = waitOf(`
      driver.manage().timeouts().implicitlyWait(10, TimeUnit.SECONDS);
      new WebDriverWait(driver, 5).until(ExpectedConditions.elementToBeClickable(By.id("b"))).click();`);
    expect(waits.map((w) => "wait" in w && [w.wait.kind, w.class, w.wait.timeoutMs])).toEqual([["implicit", "redundant", 10000], ["clickable", "redundant", 5000]]);
  });

  it("converts waits for a different element, spinners and URLs (meaningful)", () => {
    const waits = waitOf(`
      WebDriverWait wait = new WebDriverWait(driver, Duration.ofSeconds(3));
      wait.until(ExpectedConditions.visibilityOfElementLocated(By.id("toast")));
      wait.until(ExpectedConditions.invisibilityOfElementLocated(By.cssSelector(".spinner")));
      wait.until(ExpectedConditions.urlContains("/done"));
      driver.findElement(By.id("other")).click();`);
    expect(waits.map((w) => "wait" in w && w.class)).toEqual(["meaningful", "meaningful", "meaningful"]);
  });

  it("removes a sleep before an interaction but flags other sleeps and custom conditions", () => {
    const waits = waitOf(`
      Thread.sleep(500);
      driver.findElement(By.id("a")).click();
      Thread.sleep(500);
      new WebDriverWait(driver, 5).until(d -> d.getTitle().length() > 0);`);
    expect(waits.map((w) => "wait" in w && w.class)).toEqual(["redundant", "unknown", "unknown"]);
    expect(waits.slice(1).every((w) => w.meta.confidence === "manual")).toBe(true);
  });
});

describe("locator catalog (spec §7.1)", () => {
  it("names locators from the selector when the source gave no name", () => {
    expect(deriveLocatorName({ strategy: "id", value: "apply-coupon" })).toBe("applyCoupon");
    expect(deriveLocatorName({ strategy: "css", value: "form .btn-primary" })).toBe("btnPrimary");
    expect(deriveLocatorName({ strategy: "xpath", value: "//button[text()='Save draft']" })).toBe("saveDraftButton");
    expect(deriveLocatorName({ strategy: "linkText", value: "Log out" })).toBe("logOutLink");
  });

  it("turns source constant names into idiomatic members (acceptance finding D2)", () => {
    expect(memberName("RESULT_COUNT")).toBe("resultCount");
    expect(memberName("QUERY")).toBe("query");
    expect(memberName("_submitBtn")).toBe("submitBtn");
    expect(memberName("applyCouponButton")).toBe("applyCouponButton");
    const { files } = convertJava({ "SampleTest.java": testngClass('Assert.assertEquals(driver.findElement(RESULT_COUNT).getText(), "4");', 'private static final By RESULT_COUNT = By.id("rc");') });
    const spec = files.find((f) => f.path.startsWith("tests/"))!.content;
    expect(spec).toContain("expectResultCountText(testData.resultCountText)");
  });

  it("maps URL paths to page objects", () => {
    expect(pageNameForUrl("/cart")).toBe("CartPage");
    expect(pageNameForUrl("https://x.test/")).toBe("HomePage");
    expect(pageNameForUrl("/account/settings/42?tab=1")).toBe("AccountSettingsPage");
    expect(pageNameForUrl("https://a.test/%C3%BCber")).toBe("UberPage"); // N5
    expect(pageNameForUrl("/%D0%BA%D0%BE%D1%80%D0%B7%D0%B8%D0%BD%D0%B0")).toBe("PathPage");
  });

  it("only suggests semantic locators — and only for unambiguous patterns", () => {
    expect(suggestSemantic({ strategy: "css", value: "[data-testid='save']" })).toBe('getByTestId("save")');
    expect(suggestSemantic({ strategy: "xpath", value: "//button[normalize-space()='Pay']" })).toBe('getByRole("button", { name: "Pay", exact: true })');
    expect(suggestSemantic({ strategy: "css", value: ".save" })).toBeUndefined();
  });

  it("keeps locators passthrough even with --semantic-locators", () => {
    const { files } = convertJava({ "SampleTest.java": testngClass('driver.findElement(By.cssSelector("[data-testid=\'save\']")).click();') }, { semanticLocators: true });
    const page = files.find((f) => f.path.startsWith("pages/sample"))!.content;
    expect(page).toContain(`page.locator("[data-testid='save']")`);
    expect(page).toContain("// suggestion (review, not applied): this.page.getByTestId(\"save\")");
  });
});

describe("URL checks follow baseURL (acceptance finding N3)", () => {
  it("makes URL assertions on the base origin relative", () => {
    const { suite } = analyzeJava({
      "SampleTest.java": testngClass('driver.get("https://shop.test/a"); Assert.assertEquals(driver.getCurrentUrl(), "https://shop.test/b?x=1"); Assert.assertEquals(driver.getCurrentUrl(), "https://idp.test/c");'),
    });
    const values = suite.dataset.map((d) => d.value.value);
    expect(values).toEqual(["/b?x=1", "https://idp.test/c"]);
  });
});

describe("dataset extraction (spec §7.3)", () => {
  const body = `
    driver.findElement(By.id("q")).sendKeys("shoes");
    driver.findElement(By.id("go")).click();
    driver.findElement(By.id("q")).sendKeys("shoes");
    Assert.assertEquals(driver.findElement(By.id("hits")).getText(), "12 results");`;

  it("centralizes literals with provenance and de-duplicates identical values", () => {
    const { suite } = analyzeJava({ "SampleTest.java": testngClass(body) });
    expect(suite.dataset.map((d) => [d.key, d.value.value])).toEqual([["q", "shoes"], ["hitsText", "12 results"]]);
    expect(suite.dataset[0]!.provenance).toEqual(["SampleTest.sample#1", "SampleTest.sample#3"]);
  });

  it("is deterministic: the same input always yields identical output", () => {
    const a = convertJava({ "SampleTest.java": testngClass(body) });
    const b = convertJava({ "SampleTest.java": testngClass(body) });
    expect(a.files).toEqual(b.files);
    expect(a.files.find((f) => f.path === "data/test-data.ts")!.content).toContain('q: "shoes",');
  });
});
