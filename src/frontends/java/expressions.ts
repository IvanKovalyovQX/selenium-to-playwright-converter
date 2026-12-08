import type { Expr } from "./ast.js";
import { decodeJavaString, type Token } from "./lexer.js";

export class ParseError extends Error {
  constructor(message: string, readonly token: Token) {
    super(`${message} at line ${token.line} near '${token.value}'`);
  }
}

const BINARY_PRECEDENCE: Record<string, number> = {
  "||": 1, "&&": 2, "|": 3, "^": 4, "&": 5, "==": 6, "!=": 6,
  "<": 7, ">": 7, "<=": 7, ">=": 7, instanceof: 7, "<<": 8,
  "+": 9, "-": 9, "*": 10, "/": 10, "%": 10,
};

const ASSIGN_OPS = new Set(["=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=", ">>>="]);
const PRIMITIVES = new Set(["int", "long", "short", "byte", "char", "boolean", "double", "float", "void"]);

/** Token cursor + Java expression parser (precedence climbing). */
export class ExpressionParser {
  protected pos = 0;

  constructor(protected readonly tokens: Token[]) {}

  protected peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)] as Token;
  }

  protected next(): Token {
    const t = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return t;
  }

  protected is(value: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.value === value && t.type !== "string" && t.type !== "char";
  }

  protected accept(value: string): boolean {
    if (!this.is(value)) return false;
    this.next();
    return true;
  }

  protected expect(value: string): Token {
    if (!this.is(value)) throw new ParseError(`Expected '${value}'`, this.peek());
    return this.next();
  }

  protected ident(): string {
    const t = this.peek();
    if (t.type !== "ident" && !(t.type === "keyword" && t.value === "var")) throw new ParseError("Expected identifier", t);
    return this.next().value;
  }

  /** Skips a balanced `(...)`, `{...}` or `[...]` group starting at the current token. */
  protected skipBalanced(): void {
    const open = this.peek().value;
    const close = open === "(" ? ")" : open === "{" ? "}" : "]";
    let depth = 0;
    do {
      const t = this.next();
      if (t.type === "eof") throw new ParseError(`Unbalanced '${open}'`, t);
      if (t.type === "op" && t.value === open) depth++;
      else if (t.type === "op" && t.value === close) depth--;
    } while (depth > 0);
  }

  protected skipTypeArguments(): void {
    if (!this.is("<")) return;
    let depth = 0;
    do {
      const t = this.next();
      if (t.type === "eof") throw new ParseError("Unbalanced '<'", t);
      if (t.value === "<") depth++;
      else if (t.value === ">") depth--;
    } while (depth > 0);
  }

  /** Parses a type (qualified name, generics, arrays, varargs) and returns its source text. */
  protected parseType(): string {
    const start = this.peek().start;
    while (this.is("@")) this.skipAnnotationInType();
    const first = this.peek();
    if (first.type === "keyword" && PRIMITIVES.has(first.value)) this.next();
    else this.ident();
    this.skipTypeArguments();
    while (this.is(".") && this.peek(1).type === "ident") {
      this.next();
      this.next();
      this.skipTypeArguments();
    }
    while (this.is("[") && this.is("]", 1)) {
      this.next();
      this.next();
    }
    this.accept("...");
    return this.sourceBetween(start, this.tokens[this.pos - 1] as Token);
  }

  private skipAnnotationInType(): void {
    this.expect("@");
    this.ident();
    if (this.is("(")) this.skipBalanced();
  }

  protected sourceBetween(start: number, last: Token): string {
    return this.tokens
      .slice(this.tokens.findIndex((t) => t.start === start), this.tokens.indexOf(last) + 1)
      .map((t) => t.value)
      .join("")
      .replace(/,/g, ", ");
  }

  /** Lookahead without consuming: does a type parse here, followed by `follow`? */
  protected looksLikeTypeThen(follow: (t: Token) => boolean): boolean {
    const saved = this.pos;
    try {
      this.parseType();
      return follow(this.peek());
    } catch {
      return false;
    } finally {
      this.pos = saved;
    }
  }

  parseExpression(): Expr {
    const left = this.parseConditional();
    if (this.peek().type === "op" && ASSIGN_OPS.has(this.peek().value)) {
      const op = this.next().value;
      const value = this.parseExpression();
      return { k: "assign", op, target: left, value, start: left.start, end: value.end, line: left.line };
    }
    return left;
  }

  private parseConditional(): Expr {
    const test = this.parseBinary(1);
    if (!this.accept("?")) return test;
    const then = this.parseExpression();
    this.expect(":");
    const otherwise = this.parseConditional();
    return { k: "cond", test, then, else: otherwise, start: test.start, end: otherwise.end, line: test.line };
  }

  private parseBinary(minPrec: number): Expr {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      const prec = t.type === "string" || t.type === "char" ? undefined : BINARY_PRECEDENCE[t.value];
      if (prec === undefined || prec < minPrec) return left;
      this.next();
      if (t.value === "instanceof") {
        this.parseType();
        if (this.peek().type === "ident") this.next();
        left = { k: "opaque", what: "instanceof", start: left.start, end: this.prevEnd(), line: left.line };
        continue;
      }
      const right = this.parseBinary(prec + 1);
      left = { k: "binary", op: t.value, left, right, start: left.start, end: right.end, line: left.line };
    }
  }

  private parseUnary(): Expr {
    const t = this.peek();
    if (t.type === "op" && ["!", "-", "+", "~", "++", "--"].includes(t.value)) {
      this.next();
      const operand = this.parseUnary();
      return { k: "unary", op: t.value, operand, start: t.start, end: operand.end, line: t.line };
    }
    if (this.is("(") && this.isCast()) {
      this.next();
      const type = this.parseType();
      this.expect(")");
      const expr = this.parseUnary();
      return { k: "cast", type, expr, start: t.start, end: expr.end, line: t.line };
    }
    return this.parsePostfix(this.parsePrimary());
  }

  private isCast(): boolean {
    const saved = this.pos;
    try {
      this.next();
      const first = this.peek();
      this.parseType();
      if (!this.is(")")) return false;
      this.next();
      const after = this.peek();
      if (first.type === "keyword" && PRIMITIVES.has(first.value)) return true;
      return (
        after.type === "ident" || after.type === "string" || after.type === "char" || after.type === "number" ||
        (after.type === "keyword" && ["this", "new", "super", "true", "false", "null"].includes(after.value)) ||
        after.value === "(" || after.value === "!"
      );
    } catch {
      return false;
    } finally {
      this.pos = saved;
    }
  }

  private isLambdaAhead(): boolean {
    if (this.peek().type === "ident" && this.is("->", 1)) return true;
    if (!this.is("(")) return false;
    const saved = this.pos;
    try {
      this.skipBalanced();
      return this.is("->");
    } catch {
      return false;
    } finally {
      this.pos = saved;
    }
  }

  private parsePrimary(): Expr {
    const t = this.peek();
    const span = { start: t.start, line: t.line };
    if (this.isLambdaAhead()) {
      if (this.is("(")) this.skipBalanced();
      else this.next();
      this.expect("->");
      if (this.is("{")) this.skipBalanced();
      else this.parseExpression();
      return { k: "opaque", what: "lambda", ...span, end: this.prevEnd() };
    }
    if (t.type === "string" || t.type === "char") {
      this.next();
      return { k: "lit", type: t.type, value: decodeJavaString(t.value), ...span, end: t.end };
    }
    if (t.type === "number") {
      this.next();
      return { k: "lit", type: "number", value: t.value.replace(/[lLfFdD_]/g, ""), ...span, end: t.end };
    }
    if (t.type === "keyword" && (t.value === "true" || t.value === "false")) {
      this.next();
      return { k: "lit", type: "boolean", value: t.value, ...span, end: t.end };
    }
    if (this.accept("null")) return { k: "lit", type: "null", value: "null", ...span, end: t.end };
    if (this.is("this") || this.is("super")) {
      this.next();
      // Explicit constructor invocation: `this(...)` / `super(...)`.
      if (this.is("(")) return { k: "call", name: t.value, args: this.parseArgs(), ...span, end: this.prevEnd() };
      return t.value === "this" ? { k: "this", ...span, end: t.end } : { k: "name", name: "super", ...span, end: t.end };
    }
    if (this.is("(")) {
      this.next();
      const inner = this.parseExpression();
      this.expect(")");
      return { ...inner, start: t.start, end: this.prevEnd() };
    }
    if (this.is("{")) {
      this.next();
      const elements: Expr[] = [];
      while (!this.is("}")) {
        elements.push(this.parseExpression());
        if (!this.accept(",")) break;
      }
      this.expect("}");
      return { k: "arrayInit", elements, ...span, end: this.prevEnd() };
    }
    if (this.accept("new")) return this.parseNew(span);
    if (t.type === "keyword" && PRIMITIVES.has(t.value) && this.looksLikeTypeThen((n) => n.value === ".")) {
      const type = this.parseType();
      this.expect(".");
      this.expect("class");
      return { k: "classLit", type, ...span, end: this.prevEnd() };
    }
    if (t.type === "ident" || (t.type === "keyword" && t.value === "var")) {
      this.next();
      if (this.is("(")) {
        const args = this.parseArgs();
        return { k: "call", name: t.value, args, ...span, end: this.prevEnd() };
      }
      return { k: "name", name: t.value, ...span, end: t.end };
    }
    throw new ParseError("Unexpected token in expression", t);
  }

  private parseNew(span: { start: number; line: number }): Expr {
    const type = this.parseTypeNoArrays();
    if (this.is("[")) {
      while (this.is("[")) this.skipBalanced();
      // `new T[][] { {..}, {..} }` keeps its initializer (data providers are read from it).
      if (this.is("{")) return { ...this.parsePrimary(), start: span.start, line: span.line };
      return { k: "opaque", what: "array creation", ...span, end: this.prevEnd() };
    }
    const args = this.parseArgs();
    let hasBody = false;
    if (this.is("{")) {
      this.skipBalanced();
      hasBody = true;
    }
    return { k: "new", type, args, hasBody, ...span, end: this.prevEnd() };
  }

  private parseTypeNoArrays(): string {
    const start = this.peek().start;
    if (this.peek().type === "keyword" && PRIMITIVES.has(this.peek().value)) this.next();
    else this.ident();
    this.skipTypeArguments();
    while (this.is(".") && this.peek(1).type === "ident") {
      this.next();
      this.next();
      this.skipTypeArguments();
    }
    return this.sourceBetween(start, this.tokens[this.pos - 1] as Token);
  }

  private parseArgs(): Expr[] {
    this.expect("(");
    const args: Expr[] = [];
    while (!this.is(")")) {
      args.push(this.parseExpression());
      if (!this.accept(",")) break;
    }
    this.expect(")");
    return args;
  }

  private parsePostfix(base: Expr): Expr {
    let expr = base;
    for (;;) {
      if (this.is(".")) {
        this.next();
        this.skipTypeArguments();
        if (this.accept("class")) {
          expr = { k: "classLit", type: exprText(expr), start: expr.start, end: this.prevEnd(), line: expr.line };
          continue;
        }
        if (this.accept("this")) continue;
        if (this.is("new")) {
          this.next();
          expr = this.parseNew({ start: expr.start, line: expr.line });
          continue;
        }
        const name = this.ident();
        if (this.is("(")) {
          const args = this.parseArgs();
          expr = { k: "call", target: expr, name, args, start: expr.start, end: this.prevEnd(), line: expr.line };
        } else {
          expr = { k: "field", target: expr, name, start: expr.start, end: this.prevEnd(), line: expr.line };
        }
      } else if (this.is("::")) {
        this.next();
        this.next();
        expr = { k: "opaque", what: "method reference", start: expr.start, end: this.prevEnd(), line: expr.line };
      } else if (this.is("[")) {
        this.skipBalanced();
        expr = { k: "opaque", what: "array access", start: expr.start, end: this.prevEnd(), line: expr.line };
      } else if (this.is("++") || this.is("--")) {
        const op = this.next().value;
        expr = { k: "unary", op: `post${op}`, operand: expr, start: expr.start, end: this.prevEnd(), line: expr.line };
      } else {
        return expr;
      }
    }
  }

  protected prevEnd(): number {
    return (this.tokens[this.pos - 1] as Token).end;
  }
}

/** Compact, readable rendering of an expression (used for names and messages). */
export function exprText(e: Expr): string {
  switch (e.k) {
    case "name":
      return e.name;
    case "this":
      return "this";
    case "field":
      return `${exprText(e.target)}.${e.name}`;
    case "call":
      return `${e.target ? `${exprText(e.target)}.` : ""}${e.name}(${e.args.map(exprText).join(", ")})`;
    case "lit":
      return e.type === "string" ? JSON.stringify(e.value) : e.value;
    case "new":
      return `new ${e.type}(${e.args.map(exprText).join(", ")})`;
    case "binary":
      return `${exprText(e.left)} ${e.op} ${exprText(e.right)}`;
    case "unary":
      return e.op.startsWith("post") ? `${exprText(e.operand)}${e.op.slice(4)}` : `${e.op}${exprText(e.operand)}`;
    case "cast":
      return `(${e.type}) ${exprText(e.expr)}`;
    default:
      return `<${e.k}>`;
  }
}
