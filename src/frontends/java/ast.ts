/** Small Java AST — only what the Selenium frontend needs; everything else is `opaque`. */

interface Span {
  start: number;
  end: number;
  line: number;
}

export type Expr = Span &
  (
    | { k: "lit"; type: "string" | "char" | "number" | "boolean" | "null"; value: string }
    | { k: "name"; name: string }
    | { k: "this" }
    | { k: "field"; target: Expr; name: string }
    | { k: "call"; target?: Expr; name: string; args: Expr[] }
    | { k: "new"; type: string; args: Expr[]; hasBody: boolean }
    | { k: "binary"; op: string; left: Expr; right: Expr }
    | { k: "unary"; op: string; operand: Expr }
    | { k: "cond"; test: Expr; then: Expr; else: Expr }
    | { k: "cast"; type: string; expr: Expr }
    | { k: "assign"; op: string; target: Expr; value: Expr }
    | { k: "arrayInit"; elements: Expr[] }
    | { k: "classLit"; type: string }
    | { k: "opaque"; what: string }
  );

export type Stmt = Span &
  (
    | { k: "expr"; expr: Expr }
    | { k: "local"; type: string; vars: { name: string; init?: Expr }[] }
    | { k: "block"; body: Stmt[] }
    | { k: "return"; expr?: Expr }
    | { k: "if"; test: Expr; then: Stmt; else?: Stmt }
    | { k: "compound"; keyword: string }
    | { k: "invalid"; message: string }
    | { k: "empty" }
  );

export interface Annotation {
  name: string;
  /** Single-element annotations store their value under `value`. */
  args: Record<string, Expr>;
}

export interface FieldDecl {
  name: string;
  type: string;
  annotations: Annotation[];
  modifiers: string[];
  init?: Expr;
  line: number;
}

export interface Param {
  name: string;
  type: string;
}

export interface MethodDecl {
  name: string;
  /** `undefined` for constructors. */
  returnType?: string;
  params: Param[];
  annotations: Annotation[];
  modifiers: string[];
  body?: Stmt[];
  line: number;
}

export interface ClassDecl {
  name: string;
  kind: "class" | "interface" | "enum" | "record";
  extends?: string;
  annotations: Annotation[];
  fields: FieldDecl[];
  methods: MethodDecl[];
  nested: ClassDecl[];
  line: number;
}

export interface CompilationUnit {
  packageName?: string;
  imports: string[];
  types: ClassDecl[];
}

/** `List<WebElement>` → `List`; `a.b.Foo[]` → `Foo`. */
export function baseTypeName(type: string): string {
  const noGenerics = type.replace(/<.*>/s, "").replace(/\[\]/g, "").trim();
  return noGenerics.split(".").pop() ?? noGenerics;
}

/** `List<WebElement>` → `WebElement`. */
export function typeArgument(type: string): string | undefined {
  const m = /<\s*([\w.]+)\s*>/.exec(type);
  return m?.[1] ? baseTypeName(m[1]) : undefined;
}
