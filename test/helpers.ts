import { analyze, convert, getFramework, type SourceFile } from "../src/index.js";
import type { IrStep, IrSuite } from "../src/ir/types.js";

export const seleniumJava = getFramework("selenium-java")!;

export function sources(files: Record<string, string>): SourceFile[] {
  return Object.entries(files).map(([path, content]) => ({ path, content }));
}

export function analyzeJava(files: Record<string, string>) {
  return analyze(seleniumJava, sources(files), "/src");
}

export function convertJava(files: Record<string, string>, opts: Parameters<typeof convert>[3] = {}) {
  return convert(seleniumJava, sources(files), "/src", opts);
}

export function testSteps(suite: IrSuite, file = 0, test = 0): IrStep[] {
  return suite.files[file]!.tests[test]!.steps;
}

/** A TestNG test class with one test method wrapping `body`. */
export function testngClass(body: string, extra = ""): string {
  return `
import org.openqa.selenium.*;
import org.openqa.selenium.support.ui.*;
import org.testng.Assert;
import org.testng.annotations.Test;
public class SampleTest {
  private WebDriver driver;
  ${extra}
  @Test public void sample() throws Exception {
    ${body}
  }
}`;
}
