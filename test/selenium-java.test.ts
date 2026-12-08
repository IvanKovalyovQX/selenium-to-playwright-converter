import { describe, expect, it } from "vitest";
import { analyzeJava, testngClass, testSteps } from "./helpers.js";

const SPEC_EXAMPLE = `
import org.testng.Assert;
import org.testng.annotations.Test;
public class CartTest {
  private WebDriver driver;
  @Test public void addEmptyCoupon() {
    driver.get("https://shop.example.com/cart");
    new WebDriverWait(driver, Duration.ofSeconds(10))
      .until(ExpectedConditions.visibilityOfElementLocated(By.id("apply-coupon")));
    driver.findElement(By.id("apply-coupon")).click();
    Assert.assertEquals(driver.findElement(By.cssSelector(".coupon-error")).getText(),
                        "Please enter a coupon");
  }
}`;

const strip = (steps: object[]) => steps.map((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== "meta")));

describe("Selenium-Java frontend → IR (spec §13 example)", () => {
  const { suite } = analyzeJava({ "CartTest.java": SPEC_EXAMPLE });
  const steps = testSteps(suite);

  it("produces navigate, redundant wait, click and a dataset-backed text assertion", () => {
    expect(suite.baseUrl).toBe("https://shop.example.com");
    expect(strip(steps)).toMatchObject([
      { navigate: "/cart" },
      { wait: { kind: "visible", target: { strategy: "id", value: "apply-coupon" }, timeoutMs: 10000 }, class: "redundant" },
      { action: "click", target: { strategy: "id", value: "apply-coupon", name: "applyCoupon" } },
      {
        assert: "textEquals",
        target: { strategy: "css", value: ".coupon-error" },
        value: { kind: "dataset", value: "couponErrorText", original: "Please enter a coupon", origin: "CartTest.addEmptyCoupon" },
      },
    ]);
  });

  it("gives every step a stable IR reference and source location", () => {
    expect(steps.map((s) => s.meta.id)).toEqual(["CartTest.addEmptyCoupon#1", "CartTest.addEmptyCoupon#2", "CartTest.addEmptyCoupon#3", "CartTest.addEmptyCoupon#4"]);
    expect(steps[2]!.meta.source).toMatchObject({ file: "CartTest.java", line: 10 });
    expect(steps.every((s) => s.meta.confidence === "auto")).toBe(true);
  });

  it("de-duplicates the repeated locator into one catalog entry", () => {
    const entry = suite.catalog.find((e) => e.locator.value === "apply-coupon")!;
    expect(entry.usages).toHaveLength(2);
    expect(entry.page).toBe("CartPage");
  });
});

describe("unknown handling — never guessed", () => {
  it.each([
    ["if (x) { driver.findElement(By.id(\"a\")).click(); }", "'if' statement"],
    ["for (int i = 0; i < 2; i++) { }", "'for' statement"],
    ["((JavascriptExecutor) driver).executeScript(\"x\");", "JavaScript execution"],
    ["driver.switchTo().frame(\"f\");", "driver.switchTo()"],
    ["driver.findElement(By.id(\"a\")).submit();", "submit()"],
    ["Assert.assertNotEquals(driver.getTitle(), \"x\");", "assertNotEquals"],
    ["driver.findElement(By.id(\"a\"));", "no recognized effect"],
  ])("%s → unknown", (body, reason) => {
    const { suite } = analyzeJava({ "SampleTest.java": testngClass(body) });
    const step = testSteps(suite)[0]!;
    expect("unknown" in step && step.unknown.reason).toContain(reason);
    expect(step.meta.confidence).toBe("manual");
    expect("unknown" in step && step.unknown.source).toBe(body);
  });

  it("carries calls into code outside the project as an IR call step", () => {
    const { suite } = analyzeJava({ "SampleTest.java": testngClass('Helpers.login(driver, "bob");') });
    expect(testSteps(suite)[0]).toMatchObject({ call: "Helpers.login", args: [{ kind: "param", value: "driver" }, { kind: "literal", value: "bob" }] });
  });

  it("drops partial steps when a statement fails midway", () => {
    const { suite } = analyzeJava({ "SampleTest.java": testngClass('Assert.assertEquals(driver.findElement(By.id("a")).getText().toUpperCase(), "X");') });
    expect(testSteps(suite)).toHaveLength(1);
    expect("unknown" in testSteps(suite)[0]!).toBe(true);
  });
});

describe("page objects and helpers are followed", () => {
  const files = {
    "LoginPage.java": `
      public class LoginPage {
        private WebDriver driver;
        @FindBy(id = "user") private WebElement user;
        private By submit = By.cssSelector("button[type=submit]");
        public LoginPage(WebDriver driver) { this.driver = driver; PageFactory.initElements(driver, this); }
        public HomePage login(String name) { user.clear(); user.sendKeys(name); driver.findElement(submit).click(); return new HomePage(driver); }
      }`,
    "HomePage.java": `
      public class HomePage {
        private WebDriver driver;
        public HomePage(WebDriver driver) { this.driver = driver; }
        public String greeting() { return driver.findElement(By.id("greet")).getText(); }
      }`,
    "LoginTest.java": `
      import org.junit.jupiter.api.*;
      import static org.junit.jupiter.api.Assertions.*;
      class LoginTest {
        WebDriver driver;
        LoginPage loginPage;
        @BeforeEach void setUp() { driver = new ChromeDriver(); loginPage = new LoginPage(driver); }
        @Test void greets() {
          HomePage home = loginPage.login("ann");
          assertEquals("Hello ann", home.greeting(), "greeting shown");
        }
      }`,
  };
  const { suite } = analyzeJava(files);
  const steps = testSteps(suite);

  it("inlines page-object methods with parameters bound, and records the call chain", () => {
    expect(strip(steps)).toMatchObject([
      { action: "fill", target: { strategy: "id", value: "user", name: "user", page: "LoginPage" }, value: { kind: "dataset", original: "ann" } },
      { action: "click", target: { strategy: "css", value: "button[type=submit]", name: "submit", page: "LoginPage" } },
      { assert: "textEquals", target: { value: "greet", page: "HomePage" }, value: { kind: "dataset", original: "Hello ann" } },
    ]);
    expect(steps[0]!.meta.via).toEqual(["LoginPage.login"]);
    expect(steps[0]!.meta.caveats).toContain("clear() + sendKeys() merged into fill()");
  });

  it("uses JUnit 5 argument order (expected, actual, message) and keeps the message as provenance", () => {
    expect(steps[2]!.meta.caveats).toContain('assertion message: "greeting shown"');
  });

  it("records driver lifecycle code as removed infrastructure in hooks", () => {
    const hook = suite.files[0]!.hooks[0]!;
    expect(hook.kind).toBe("beforeEach");
    expect(hook.steps.map((s) => ("infra" in s ? s.infra.reason : "other"))).toEqual([
      expect.stringContaining("new ChromeDriver()"),
      expect.stringContaining("PageFactory.initElements"),
    ]);
  });
});

describe("assertion and API mapping", () => {
  const cases: [string, object][] = [
    ['Assert.assertTrue(driver.findElement(By.id("a")).isDisplayed());', { assert: "visible" }],
    ['Assert.assertFalse(driver.findElement(By.id("a")).isDisplayed());', { assert: "hidden" }],
    ['Assert.assertTrue(driver.findElement(By.id("a")).getText().contains("x"));', { assert: "textContains" }],
    ['Assert.assertEquals(driver.findElements(By.css("li")).size(), 3);', {}],
    ['Assert.assertEquals(driver.findElements(By.cssSelector("li")).size(), 3);', { assert: "count", value: { original: "3", type: "number" } }],
    ['Assert.assertEquals(driver.findElement(By.id("q")).getAttribute("value"), "x");', { assert: "valueEquals" }],
    ['Assert.assertEquals(driver.getCurrentUrl(), "https://a.test/b");', { assert: "urlEquals" }],
    ['new Select(driver.findElement(By.id("c"))).selectByValue("de");', { action: "select", selectBy: "value" }],
    ['driver.findElement(By.id("q")).sendKeys(Keys.ENTER);', { action: "press", value: { value: "Enter" } }],
    ['new Actions(driver).doubleClick(driver.findElement(By.id("d"))).perform();', { action: "doubleClick" }],
    ['driver.navigate().refresh();', { action: "reload" }],
    ['driver.findElement(By.id("list")).findElement(By.cssSelector("li.first")).click();', { action: "click", target: { strategy: "css", value: "#list li.first" } }],
  ];
  it.each(cases)("%s", (body, expected) => {
    const { suite } = analyzeJava({ "SampleTest.java": testngClass(body) });
    const step = testSteps(suite)[0]!;
    if (Object.keys(expected).length === 0) expect("unknown" in step).toBe(true);
    else expect(step).toMatchObject(expected);
  });

  it("models source-generated values as generators shared by later uses", () => {
    const { suite } = analyzeJava({
      "SampleTest.java": testngClass('String e = "u" + System.currentTimeMillis(); driver.findElement(By.id("e")).sendKeys(e); Assert.assertEquals(driver.findElement(By.id("o")).getText(), e);'),
    });
    expect(suite.dataset).toHaveLength(1);
    expect(suite.dataset[0]!.value).toMatchObject({ kind: "generated", parts: [{ literal: "u" }, { generate: "timestamp" }] });
  });

  it("accepts an if whose branches are only driver lifecycle code", () => {
    const { suite } = analyzeJava({ "SampleTest.java": testngClass("if (driver != null) { driver.quit(); }") });
    expect(testSteps(suite)[0]).toMatchObject({ infra: {} });
  });

  it("reads TestNG groups, descriptions and disabled tests", () => {
    const { suite } = analyzeJava({
      "T.java": `import org.testng.annotations.Test; public class T { WebDriver driver;
        @Test(groups = {"smoke"}, description = "Nice title", enabled = false) public void x() { driver.navigate().back(); } }`,
    });
    expect(suite.files[0]!.tests[0]).toMatchObject({ name: "Nice title", tags: ["@smoke"], skipped: true });
  });
});

describe("constructor chains (acceptance finding D1)", () => {
  const base = `
    public abstract class BasePage {
      protected WebDriver driver;
      protected WebDriverWait wait;
      public BasePage(WebDriver driver) { this.driver = driver; this.wait = new WebDriverWait(driver, Duration.ofSeconds(20)); }
      protected void click(By locator) { wait.until(ExpectedConditions.elementToBeClickable(locator)).click(); }
    }`;
  const test = (page: string) => ({
    "BasePage.java": base,
    "SearchPage.java": page,
    "SearchTest.java": `import org.junit.*; public class SearchTest { WebDriver driver;
      @Test public void go() { new SearchPage(driver).submit(); } }`,
  });

  it("follows an explicit super(driver) so superclass fields are initialized", () => {
    const { suite } = analyzeJava(test(`public class SearchPage extends BasePage {
      private static final By SUBMIT = By.cssSelector("button.search");
      public SearchPage(WebDriver driver) { super(driver); }
      public void submit() { click(SUBMIT); } }`));
    const steps = testSteps(suite);
    expect(steps.every((s) => s.meta.confidence === "auto")).toBe(true);
    expect(steps.map((s) => ("wait" in s ? `wait:${s.class}` : "action" in s ? s.action : "other"))).toEqual(["wait:redundant", "click"]);
  });

  it("runs the superclass no-arg constructor implicitly", () => {
    const { suite } = analyzeJava({
      "Base.java": "public class Base { protected WebDriver driver; protected By go; public Base() { go = By.id(\"go\"); } }",
      "Page.java": "public class Page extends Base { public Page(WebDriver d) { this.driver = d; } public void run() { driver.findElement(go).click(); } }",
      "T.java": "import org.junit.*; public class T { WebDriver driver; @Test public void t() { new Page(driver).run(); } }",
    });
    expect(testSteps(suite)[0]).toMatchObject({ action: "click", target: { value: "go" } });
  });
});

describe("dependent unknowns point at their root cause (acceptance finding D3)", () => {
  it("links later uses of a variable from an unconverted statement to that statement", () => {
    const { suite } = analyzeJava({
      "SampleTest.java": testngClass('WebElement el = Helpers.find(driver, "x"); el.clear(); el.sendKeys("y");'),
    });
    const [call, clear, send] = testSteps(suite);
    expect(call).toMatchObject({ call: "Helpers.find" });
    expect(clear!.meta.dependsOn).toBe(call!.meta.id);
    expect(send!.meta.dependsOn).toBe(call!.meta.id);
  });
});

describe("steps after an unconverted context switch (acceptance finding N1)", () => {
  it.each([
    ['driver.switchTo().frame("pay");', "frame"],
    ["driver.switchTo().alert().accept();", "alert"],
    ["String h = driver.getWindowHandle();", "window"],
  ])("%s marks later page steps best-effort and dependent on it", (switchStmt, kind) => {
    const { suite } = analyzeJava({ "SampleTest.java": testngClass(`${switchStmt} driver.findElement(By.id("card")).click();`) });
    const [sw, click] = testSteps(suite);
    expect(click).toMatchObject({ action: "click", meta: { confidence: "best-effort", dependsOn: sw!.meta.id } });
    expect(click!.meta.caveats.join()).toContain(`unconverted ${kind} switch`);
  });

  it("ends a frame context on defaultContent() and on navigation", () => {
    const { suite } = analyzeJava({
      "SampleTest.java": testngClass(`driver.switchTo().frame("f"); driver.switchTo().defaultContent(); driver.findElement(By.id("a")).click();
        driver.switchTo().frame("f"); driver.get("https://a.test/x"); driver.findElement(By.id("b")).click();`),
    });
    const clicks = testSteps(suite).filter((s) => "action" in s);
    expect(clicks.map((s) => s.meta.confidence)).toEqual(["auto", "auto"]);
  });
});

describe("data-driven tests (acceptance finding N2)", () => {
  it("reads literal @DataProvider rows and binds parameters as columns", () => {
    const { suite } = analyzeJava({
      "T.java": `import org.testng.annotations.*; public class T { WebDriver driver;
        @DataProvider(name = "users") public Object[][] users() { return new Object[][] { {"alice", 1}, {"bob", -2} }; }
        @Test(dataProvider = "users") public void login(String user, int n) { driver.findElement(By.id("u")).sendKeys(user); } }`,
    });
    const test = suite.files[0]!.tests[0]!;
    expect(test.parameters).toMatchObject({ names: ["user", "n"], types: ["string", "number"], source: '@DataProvider "users"', datasetKey: "loginRows" });
    expect(test.parameters!.rows.map((r) => r.map((v) => v.value))).toEqual([["alice", "1"], ["bob", "-2"]]);
    expect(test.steps[0]).toMatchObject({ action: "fill", value: { kind: "param", value: "user" } });
  });

  it("reads @CsvSource rows with quoted values", () => {
    const { suite } = analyzeJava({
      "T.java": `import org.junit.jupiter.params.*; class T { WebDriver driver;
        @ParameterizedTest @CsvSource({"'a, b', 3", "c, 4"}) void t(String s, int n) { driver.findElement(By.id("s")).sendKeys(s); } }`,
    });
    expect(suite.files[0]!.tests[0]!.parameters!.rows.map((r) => r.map((v) => v.value))).toEqual([["a, b", "3"], ["c", "4"]]);
  });

  it("keeps parameters flagged when rows are not literal", () => {
    const { suite } = analyzeJava({
      "T.java": `import org.testng.annotations.*; public class T { WebDriver driver;
        @DataProvider public Object[][] p() { return Loader.rows("users.csv"); }
        @Test(dataProvider = "p") public void t(String u) { driver.findElement(By.id("u")).sendKeys(u); } }`,
    });
    expect(suite.files[0]!.tests[0]!.parameters).toBeUndefined();
    expect(suite.files[0]!.tests[0]!.steps[0]).toMatchObject({ unknown: { reason: expect.stringContaining("test parameter 'u'") } });
  });
});
