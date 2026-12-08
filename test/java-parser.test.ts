import { describe, expect, it } from "vitest";
import { parseJava } from "../src/frontends/java/parser.js";
import { decodeJavaString, tokenize } from "../src/frontends/java/lexer.js";

describe("Java lexer", () => {
  it("drops comments and keeps line numbers", () => {
    const tokens = tokenize("// c\n/* a\n b */ int x = 1;");
    expect(tokens[0]).toMatchObject({ type: "keyword", value: "int", line: 3 });
  });

  it("decodes string escapes and text blocks", () => {
    expect(decodeJavaString('"a\\"b\\n"')).toBe('a"b\n');
    expect(decodeJavaString('"""\n    hello\n      world\n    """')).toBe("hello\n  world\n");
  });
});

describe("Java parser", () => {
  const unit = parseJava(`
package com.shop;
import org.testng.annotations.Test;
import static org.junit.Assert.*;

@Deprecated
public class LoginTest extends BaseTest implements Foo<Bar> {
  @FindBy(how = How.ID, using = "user") private WebElement user;
  private final By btn = By.id("go"), other = By.name("x");
  static final String URL = "https://x.test";

  public LoginTest() { super(); }

  @Test(groups = {"smoke", "fast"}, enabled = false)
  public void login() throws Exception {
    List<WebElement> rows = driver.findElements(By.cssSelector("tr"));
    ((JavascriptExecutor) driver).executeScript("1");
    rows.forEach(r -> r.click());
    if (rows.size() > 0) { rows.get(0).click(); } else return;
    for (int i = 0; i < 3; i++) {}
    try { a(); } catch (Exception e) { b(); } finally { c(); }
    int[] arr = new int[]{1, 2};
    new Thread() { public void run() {} };
    x = cond ? 1 : 2;
  }

  private <T> T generic(Class<T> type) { return null; }
  enum Kind { A, B; void m() {} }
}`);
  const cls = unit.types[0]!;

  it("reads package, imports and the class header", () => {
    expect(unit.packageName).toBe("com.shop");
    expect(unit.imports).toEqual(["org.testng.annotations.Test", "static org.junit.Assert.*"]);
    expect(cls).toMatchObject({ name: "LoginTest", kind: "class", extends: "BaseTest" });
    expect(cls.nested.map((n) => n.name)).toEqual(["Kind"]);
  });

  it("reads fields with annotations and multiple declarators", () => {
    expect(cls.fields.map((f) => f.name)).toEqual(["user", "btn", "other", "URL"]);
    expect(cls.fields[0]!.annotations[0]!.name).toBe("FindBy");
    expect(Object.keys(cls.fields[0]!.annotations[0]!.args)).toEqual(["how", "using"]);
  });

  it("reads methods, constructors and annotation arrays", () => {
    expect(cls.methods.map((m) => [m.name, m.returnType])).toEqual([["LoginTest", undefined], ["login", "void"], ["generic", "T"]]);
    const groups = cls.methods[1]!.annotations[0]!.args["groups"];
    expect(groups?.k).toBe("arrayInit");
  });

  it("models statements and keeps unsupported ones as compound (never fatal)", () => {
    const kinds = cls.methods[1]!.body!.map((s) => s.k);
    expect(kinds).toEqual(["local", "expr", "expr", "if", "compound", "compound", "local", "expr", "expr"]);
    const cast = cls.methods[1]!.body![1]!;
    expect(cast.k === "expr" && cast.expr.k === "call" && cast.expr.target?.k).toBe("cast");
  });

  it("turns an unparseable statement into an invalid statement and continues", () => {
    const u = parseJava("class A { void m() { a(; b(); } }");
    expect(u.types[0]!.methods[0]!.body!.map((s) => s.k)).toEqual(["invalid", "expr"]);
  });
});
