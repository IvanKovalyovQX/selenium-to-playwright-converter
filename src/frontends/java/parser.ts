import type { Annotation, ClassDecl, CompilationUnit, Expr, FieldDecl, MethodDecl, Param, Stmt } from "./ast.js";
import { ExpressionParser, ParseError } from "./expressions.js";
import { tokenize, type Token } from "./lexer.js";

const MODIFIERS = new Set([
  "public", "protected", "private", "static", "final", "abstract", "synchronized", "native",
  "transient", "volatile", "strictfp", "default",
]);
const COMPOUND = new Set(["if", "for", "while", "do", "try", "switch", "synchronized", "throw", "break", "continue", "assert"]);

/** Parses one Java compilation unit. Statements that fail to parse become `invalid` (never fatal). */
export function parseJava(source: string): CompilationUnit {
  return new JavaParser(tokenize(source)).parseUnit();
}

class JavaParser extends ExpressionParser {
  constructor(tokens: Token[]) {
    super(tokens);
  }

  parseUnit(): CompilationUnit {
    const unit: CompilationUnit = { imports: [], types: [] };
    if (this.isAnnotatedPackage()) this.skipAnnotations();
    if (this.accept("package")) {
      unit.packageName = this.qualifiedName();
      this.expect(";");
    }
    while (this.is("import")) {
      this.next();
      const isStatic = this.accept("static");
      let name = this.qualifiedName();
      if (this.accept(".")) {
        this.expect("*");
        name += ".*";
      }
      this.expect(";");
      unit.imports.push(isStatic ? `static ${name}` : name);
    }
    while (this.peek().type !== "eof") {
      if (this.accept(";")) continue;
      unit.types.push(this.parseTypeDecl(this.parseAnnotations(), this.parseModifiers()));
    }
    return unit;
  }

  private isAnnotatedPackage(): boolean {
    let i = 0;
    while (this.is("@", i)) {
      i += 2;
      while (this.is(".", i)) i += 2;
      if (this.is("(", i)) return false;
    }
    return i > 0 && this.is("package", i);
  }

  private skipAnnotations(): void {
    this.parseAnnotations();
  }

  private qualifiedName(): string {
    let name = this.ident();
    while (this.is(".") && this.peek(1).type === "ident") {
      this.next();
      name += `.${this.ident()}`;
    }
    return name;
  }

  private parseAnnotations(): Annotation[] {
    const result: Annotation[] = [];
    while (this.is("@") && !this.is("interface", 1)) {
      this.next();
      const name = this.qualifiedName().split(".").pop() as string;
      const args: Record<string, Expr> = {};
      if (this.accept("(")) {
        while (!this.is(")")) {
          if (this.peek().type === "ident" && this.is("=", 1)) {
            const key = this.ident();
            this.next();
            args[key] = this.parseExpression();
          } else {
            args["value"] = this.parseExpression();
          }
          if (!this.accept(",")) break;
        }
        this.expect(")");
      }
      result.push({ name, args });
    }
    return result;
  }

  private parseModifiers(): string[] {
    const mods: string[] = [];
    while (MODIFIERS.has(this.peek().value) && this.peek().type === "keyword" && !this.is("(", 1)) {
      mods.push(this.next().value);
    }
    return mods;
  }

  private parseTypeDecl(annotations: Annotation[], _modifiers: string[]): ClassDecl {
    const line = this.peek().line;
    let kind: ClassDecl["kind"];
    if (this.accept("class")) kind = "class";
    else if (this.accept("interface")) kind = "interface";
    else if (this.accept("enum")) kind = "enum";
    else if (this.is("@") && this.is("interface", 1)) {
      this.next();
      this.next();
      kind = "interface";
    } else if (this.peek().value === "record") {
      this.next();
      kind = "record";
    } else throw new ParseError("Expected type declaration", this.peek());
    const name = this.ident();
    this.skipTypeArguments();
    if (kind === "record" && this.is("(")) this.skipBalanced();
    const decl: ClassDecl = { name, kind, annotations, fields: [], methods: [], nested: [], line };
    if (this.accept("extends")) {
      decl.extends = this.parseType();
      while (this.accept(",")) this.parseType();
    }
    if (this.accept("implements") || this.peek().value === "permits") {
      if (this.peek().value === "permits") this.next();
      do this.parseType();
      while (this.accept(","));
    }
    this.parseClassBody(decl);
    return decl;
  }

  private parseClassBody(decl: ClassDecl): void {
    this.expect("{");
    if (decl.kind === "enum") this.skipEnumConstants();
    while (!this.is("}")) {
      if (this.peek().type === "eof") throw new ParseError("Unexpected end of file", this.peek());
      if (this.accept(";")) continue;
      const annotations = this.parseAnnotations();
      const modifiers = this.parseModifiers();
      if (this.is("{")) {
        this.skipBalanced();
        continue;
      }
      if (this.is("class") || this.is("interface") || this.is("enum") || (this.is("@") && this.is("interface", 1)) ||
        (this.peek().value === "record" && this.peek(1).type === "ident" && this.is("(", 2))) {
        decl.nested.push(this.parseTypeDecl(annotations, modifiers));
        continue;
      }
      this.skipTypeArguments();
      this.parseMember(decl, annotations, modifiers);
    }
    this.expect("}");
  }

  private skipEnumConstants(): void {
    while (!this.is(";") && !this.is("}")) {
      if (this.is("(") || this.is("{")) this.skipBalanced();
      else this.next();
    }
    this.accept(";");
  }

  private parseMember(decl: ClassDecl, annotations: Annotation[], modifiers: string[]): void {
    const line = this.peek().line;
    if (this.peek().type === "ident" && this.is("(", 1)) {
      const name = this.ident();
      decl.methods.push(this.parseMethodRest({ name, annotations, modifiers, line, params: [] }));
      return;
    }
    const type = this.parseType();
    const name = this.ident();
    if (this.is("(")) {
      decl.methods.push(this.parseMethodRest({ name, returnType: type, annotations, modifiers, line, params: [] }));
      return;
    }
    let current = name;
    for (;;) {
      while (this.is("[")) this.skipBalanced();
      const field: FieldDecl = { name: current, type, annotations, modifiers, line };
      if (this.accept("=")) field.init = this.parseExpression();
      decl.fields.push(field);
      if (!this.accept(",")) break;
      current = this.ident();
    }
    this.expect(";");
  }

  private parseMethodRest(method: MethodDecl): MethodDecl {
    method.params = this.parseParams();
    while (this.is("[")) this.skipBalanced();
    if (this.accept("throws")) {
      do this.parseType();
      while (this.accept(","));
    }
    if (this.accept("default")) {
      this.parseExpression();
    }
    if (this.is("{")) method.body = this.parseBlockBody();
    else this.expect(";");
    return method;
  }

  private parseParams(): Param[] {
    this.expect("(");
    const params: Param[] = [];
    while (!this.is(")")) {
      this.parseAnnotations();
      this.parseModifiers();
      const type = this.parseType();
      params.push({ type, name: this.ident() });
      while (this.is("[")) this.skipBalanced();
      if (!this.accept(",")) break;
    }
    this.expect(")");
    return params;
  }

  private parseBlockBody(): Stmt[] {
    this.expect("{");
    const body: Stmt[] = [];
    while (!this.is("}")) {
      if (this.peek().type === "eof") throw new ParseError("Unexpected end of file in block", this.peek());
      body.push(this.parseStatement());
    }
    this.expect("}");
    return body;
  }

  private parseStatement(): Stmt {
    const first = this.peek();
    const span = { start: first.start, line: first.line };
    const saved = this.pos;
    try {
      if (this.is("{")) return { k: "block", body: this.parseBlockBody(), ...span, end: this.prevEnd() };
      if (this.accept(";")) return { k: "empty", ...span, end: first.end };
      if (this.is("if")) {
        this.next();
        this.expect("(");
        const test = this.parseExpression();
        this.expect(")");
        const then = this.parseStatement();
        const otherwise = this.accept("else") ? this.parseStatement() : undefined;
        return { k: "if", test, then, ...(otherwise ? { else: otherwise } : {}), ...span, end: this.prevEnd() };
      }
      if (first.type === "keyword" && COMPOUND.has(first.value)) {
        this.skipCompound();
        return { k: "compound", keyword: first.value, ...span, end: this.prevEnd() };
      }
      if (this.accept("return")) {
        const expr = this.is(";") ? undefined : this.parseExpression();
        this.expect(";");
        return { k: "return", ...(expr ? { expr } : {}), ...span, end: this.prevEnd() };
      }
      if (this.is("class") || (this.is("final") && this.is("class", 1))) {
        this.parseModifiers();
        this.parseTypeDecl([], []);
        return { k: "compound", keyword: "local class", ...span, end: this.prevEnd() };
      }
      const local = this.tryLocal();
      if (local) return { ...local, ...span, end: this.prevEnd() };
      const expr = this.parseExpression();
      this.expect(";");
      return { k: "expr", expr, ...span, end: this.prevEnd() };
    } catch (err) {
      if (!(err instanceof ParseError)) throw err;
      this.pos = saved;
      this.recover();
      return { k: "invalid", message: err.message, ...span, end: this.prevEnd() };
    }
  }

  private tryLocal(): { k: "local"; type: string; vars: { name: string; init?: Expr }[] } | undefined {
    const saved = this.pos;
    this.parseAnnotations();
    while (this.is("final")) this.next();
    const isDecl = this.looksLikeTypeThen((t) => t.type === "ident" || (t.type === "keyword" && t.value === "var"));
    if (!isDecl) {
      this.pos = saved;
      return undefined;
    }
    const type = this.parseType();
    const vars: { name: string; init?: Expr }[] = [];
    do {
      const name = this.ident();
      while (this.is("[")) this.skipBalanced();
      vars.push(this.accept("=") ? { name, init: this.parseExpression() } : { name });
    } while (this.accept(","));
    this.expect(";");
    return { k: "local", type, vars };
  }

  /** Consumes an if/for/while/do/try/switch/... statement without modelling it. */
  private skipCompound(): void {
    const kw = this.next().value;
    switch (kw) {
      case "if":
        this.skipBalanced();
        this.parseStatement();
        if (this.accept("else")) this.parseStatement();
        return;
      case "for":
      case "while":
        this.skipBalanced();
        this.parseStatement();
        return;
      case "do":
        this.parseStatement();
        this.expect("while");
        this.skipBalanced();
        this.expect(";");
        return;
      case "try":
        if (this.is("(")) this.skipBalanced();
        this.skipBalanced();
        while (this.accept("catch")) {
          this.skipBalanced();
          this.skipBalanced();
        }
        if (this.accept("finally")) this.skipBalanced();
        return;
      case "switch":
      case "synchronized":
        this.skipBalanced();
        this.skipBalanced();
        return;
      default:
        this.skipToSemicolon();
    }
  }

  private skipToSemicolon(): void {
    while (!this.is(";")) {
      if (this.peek().type === "eof" || this.is("}")) return;
      if (this.is("(") || this.is("{") || this.is("[")) this.skipBalanced();
      else this.next();
    }
    this.next();
  }

  /** Error recovery: skip to the `;` ending the current statement (brace-aware, never throws). */
  private recover(): void {
    let depth = 0;
    for (;;) {
      const t = this.peek();
      if (t.type === "eof") return;
      if (t.type === "op" && t.value === "}") {
        if (depth === 0) return;
        depth--;
      } else if (t.type === "op" && t.value === "{") {
        depth++;
      } else if (t.type === "op" && t.value === ";" && depth === 0) {
        this.next();
        return;
      }
      this.next();
    }
  }
}
