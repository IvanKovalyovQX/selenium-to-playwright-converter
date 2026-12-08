/** Minimal Java tokenizer: enough for structure + expression parsing. Comments are dropped. */

export type TokenType = "ident" | "keyword" | "string" | "char" | "number" | "op" | "eof";

export interface Token {
  type: TokenType;
  value: string;
  start: number;
  end: number;
  line: number;
}

const KEYWORDS = new Set([
  "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue",
  "default", "do", "double", "else", "enum", "extends", "final", "finally", "float", "for", "goto", "if",
  "implements", "import", "instanceof", "int", "interface", "long", "native", "new", "package", "private",
  "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this",
  "throw", "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null", "var",
]);

const OPERATORS = [
  ">>>=", "<<=", ">>=", "...", "->", "::", "++", "--", "&&", "||", "==", "!=", "<=", ">=", "+=", "-=", "*=",
  "/=", "%=", "&=", "|=", "^=", "<<",
];

export class LexError extends Error {
  constructor(message: string, readonly line: number) {
    super(`${message} (line ${line})`);
  }
}

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  const push = (type: TokenType, start: number, startLine: number): void => {
    tokens.push({ type, value: src.slice(start, i), start, end: i, line: startLine });
  };
  while (i < src.length) {
    const ch = src[i] as string;
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (src.startsWith("//", i)) {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (src.startsWith("/*", i)) {
      const close = src.indexOf("*/", i + 2);
      const end = close === -1 ? src.length : close + 2;
      line += countNewlines(src, i, end);
      i = end;
      continue;
    }
    const start = i;
    const startLine = line;
    if (src.startsWith('"""', i)) {
      const close = src.indexOf('"""', i + 3);
      if (close === -1) throw new LexError("Unterminated text block", line);
      i = close + 3;
      line += countNewlines(src, start, i);
      push("string", start, startLine);
      continue;
    }
    if (ch === '"' || ch === "'") {
      i++;
      while (i < src.length && src[i] !== ch) {
        if (src[i] === "\\") i++;
        if (src[i] === "\n") throw new LexError("Unterminated literal", line);
        i++;
      }
      if (i >= src.length) throw new LexError("Unterminated literal", line);
      i++;
      push(ch === '"' ? "string" : "char", start, startLine);
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      while (i < src.length && /[A-Za-z0-9_$]/.test(src[i] as string)) i++;
      push(KEYWORDS.has(src.slice(start, i)) ? "keyword" : "ident", start, startLine);
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      while (i < src.length && /[0-9A-Za-z_.]/.test(src[i] as string)) {
        if ((src[i] === "e" || src[i] === "E") && (src[i + 1] === "+" || src[i + 1] === "-")) i++;
        i++;
      }
      push("number", start, startLine);
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    i += op ? op.length : 1;
    push("op", start, startLine);
  }
  tokens.push({ type: "eof", value: "", start: src.length, end: src.length, line });
  return tokens;
}

function countNewlines(src: string, from: number, to: number): number {
  let n = 0;
  for (let k = from; k < to; k++) if (src[k] === "\n") n++;
  return n;
}

/** Decodes a Java string/char/text-block literal token into its runtime value. */
export function decodeJavaString(raw: string): string {
  let body: string;
  if (raw.startsWith('"""')) {
    const inner = raw.slice(3, -3).replace(/^[ \t]*\n/, "");
    const lines = inner.split("\n");
    const indents = lines.filter((l) => l.trim() !== "").map((l) => /^[ \t]*/.exec(l)?.[0].length ?? 0);
    const strip = indents.length ? Math.min(...indents) : 0;
    body = lines.map((l) => l.slice(strip).replace(/[ \t]+$/, "")).join("\n");
  } else {
    body = raw.slice(1, -1);
  }
  return body.replace(/\\(u[0-9a-fA-F]{4}|[0-7]{1,3}|.)/g, (_m, esc: string) => {
    if (esc.startsWith("u")) return String.fromCharCode(parseInt(esc.slice(1), 16));
    if (/^[0-7]+$/.test(esc)) return String.fromCharCode(parseInt(esc, 8));
    const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", s: " ", "\\": "\\", "'": "'", '"': '"' };
    return map[esc] ?? esc;
  });
}
