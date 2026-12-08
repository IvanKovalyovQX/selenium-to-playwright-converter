import type { Annotation, ClassDecl, CompilationUnit, FieldDecl, MethodDecl } from "../java/ast.js";
import { baseTypeName } from "../java/ast.js";
import { parseJava } from "../java/parser.js";
import type { SourceFile } from "../types.js";

export interface ClassInfo {
  decl: ClassDecl;
  file: SourceFile;
  unit: CompilationUnit;
}

export const TEST_ANNOTATIONS = new Set(["Test", "ParameterizedTest", "RepeatedTest"]);
export const HOOK_ANNOTATIONS: Record<string, "beforeEach" | "afterEach" | "beforeAll" | "afterAll"> = {
  Before: "beforeEach", BeforeEach: "beforeEach", BeforeMethod: "beforeEach",
  After: "afterEach", AfterEach: "afterEach", AfterMethod: "afterEach",
  BeforeClass: "beforeAll", BeforeAll: "beforeAll", BeforeTest: "beforeAll", BeforeSuite: "beforeAll",
  AfterClass: "afterAll", AfterAll: "afterAll", AfterTest: "afterAll", AfterSuite: "afterAll",
};

/** Index of every class in the source project, so calls can be followed into page objects/helpers. */
export class ProjectIndex {
  readonly classes = new Map<string, ClassInfo>();
  readonly parseErrors: { file: string; message: string }[] = [];

  constructor(files: SourceFile[]) {
    for (const file of files) {
      try {
        const unit = parseJava(file.content);
        const add = (decl: ClassDecl): void => {
          if (!this.classes.has(decl.name)) this.classes.set(decl.name, { decl, file, unit });
          decl.nested.forEach(add);
        };
        unit.types.forEach(add);
      } catch (err) {
        this.parseErrors.push({ file: file.path, message: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  get(type: string): ClassInfo | undefined {
    return this.classes.get(baseTypeName(type));
  }

  /** The class and its project superclasses, nearest first. */
  hierarchy(name: string): ClassInfo[] {
    const chain: ClassInfo[] = [];
    let current = this.classes.get(name);
    while (current && !chain.includes(current)) {
      chain.push(current);
      current = current.decl.extends ? this.get(current.decl.extends) : undefined;
    }
    return chain;
  }

  findMethod(cls: string, name: string, argCount: number): { method: MethodDecl; owner: ClassInfo } | undefined {
    for (const owner of this.hierarchy(cls)) {
      const method = owner.decl.methods.find((m) => m.name === name && m.returnType !== undefined && arityMatches(m, argCount));
      if (method) return { method, owner };
    }
    return undefined;
  }

  findConstructor(cls: string, argCount: number): MethodDecl | undefined {
    return this.classes.get(cls)?.decl.methods.find((m) => m.returnType === undefined && arityMatches(m, argCount));
  }

  findField(cls: string, name: string): { field: FieldDecl; owner: ClassInfo } | undefined {
    for (const owner of this.hierarchy(cls)) {
      const field = owner.decl.fields.find((f) => f.name === name);
      if (field) return { field, owner };
    }
    return undefined;
  }

  isTestClass(info: ClassInfo): boolean {
    if (info.decl.kind !== "class") return false;
    return info.decl.methods.some((m) => isTestMethod(m));
  }

  testFramework(info: ClassInfo): "junit4" | "junit5" | "testng" {
    const imports = this.hierarchy(info.decl.name).flatMap((c) => c.unit.imports).join("\n");
    if (imports.includes("org.testng")) return "testng";
    if (imports.includes("org.junit.jupiter")) return "junit5";
    return "junit4";
  }
}

function arityMatches(m: MethodDecl, argCount: number): boolean {
  const last = m.params[m.params.length - 1];
  if (last?.type.endsWith("...")) return argCount >= m.params.length - 1;
  return m.params.length === argCount;
}

export function isTestMethod(m: MethodDecl): boolean {
  return m.annotations.some((a) => TEST_ANNOTATIONS.has(a.name));
}

export function annotation(list: Annotation[], name: string): Annotation | undefined {
  return list.find((a) => a.name === name);
}
