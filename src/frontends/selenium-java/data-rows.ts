import type { IrParameters, IrValue } from "../../ir/types.js";
import type { Annotation, Expr, MethodDecl } from "../java/ast.js";
import { annotation, type ClassInfo, type ProjectIndex } from "./project.js";

type ColumnType = IrParameters["types"][number];

/**
 * Reads the rows of a data-driven test when they are plain literals in the source:
 * TestNG `@DataProvider` returning `new Object[][]{...}`, JUnit 5 `@ValueSource` / `@CsvSource`.
 * Anything else returns `undefined` (the test's parameters then stay flagged for review).
 */
export function dataRows(index: ProjectIndex, owner: ClassInfo, method: MethodDecl): IrParameters | undefined {
  const names = method.params.map((p) => p.name);
  const types = method.params.map((p) => columnType(p.type));
  const raw = testngRows(index, owner, method) ?? valueSourceRows(method) ?? csvSourceRows(method);
  if (!raw || !raw.rows.length || raw.rows.some((r) => r.length !== names.length)) return undefined;
  const rows: IrValue[][] = [];
  for (const row of raw.rows) {
    const values = row.map((cell, i) => toValue(cell, types[i] as ColumnType, raw.source));
    if (values.some((v) => !v)) return undefined;
    rows.push(values as IrValue[]);
  }
  return { names, types, rows, source: raw.source };
}

type Cell = { kind: "expr"; expr: Expr } | { kind: "csv"; text: string };

function columnType(javaType: string): ColumnType {
  if (/^(int|long|short|byte|double|float|Integer|Long|Short|Double|Float)$/.test(javaType)) return "number";
  if (/^(boolean|Boolean)$/.test(javaType)) return "boolean";
  return "string";
}

function toValue(cell: Cell, type: ColumnType, origin: string): IrValue | undefined {
  if (cell.kind === "csv") {
    const text = cell.text.trim().replace(/^'(.*)'$/s, "$1");
    if (type === "number" && !Number.isFinite(Number(text))) return undefined;
    if (type === "boolean" && !/^(true|false)$/i.test(text)) return undefined;
    return { kind: "literal", type, value: type === "boolean" ? text.toLowerCase() : text, origin };
  }
  const e = cell.expr;
  const lit = e.k === "unary" && e.op === "-" && e.operand.k === "lit" ? { ...e.operand, value: `-${e.operand.value}` } : e;
  if (lit.k !== "lit" || lit.type === "null") return undefined;
  const litType: ColumnType = lit.type === "number" ? "number" : lit.type === "boolean" ? "boolean" : "string";
  if (litType !== type) return undefined;
  return { kind: "literal", type, value: lit.value, origin };
}

function testngRows(index: ProjectIndex, owner: ClassInfo, method: MethodDecl): { rows: Cell[][]; source: string } | undefined {
  const test = annotation(method.annotations, "Test");
  const providerName = literalString(test?.args["dataProvider"]);
  if (!providerName || test?.args["dataProviderClass"]) return undefined;
  const provider = index.hierarchy(owner.decl.name).flatMap((c) => c.decl.methods).find((m) => {
    const a = annotation(m.annotations, "DataProvider");
    return a && (literalString(a.args["name"]) ?? m.name) === providerName;
  });
  const body = provider?.body;
  if (!body || body.length !== 1 || body[0]?.k !== "return" || body[0].expr?.k !== "arrayInit") return undefined;
  const rows = body[0].expr.elements.map((row) => (row.k === "arrayInit" ? row.elements.map((expr): Cell => ({ kind: "expr", expr })) : undefined));
  if (rows.some((r) => !r)) return undefined;
  return { rows: rows as Cell[][], source: `@DataProvider "${providerName}"` };
}

function valueSourceRows(method: MethodDecl): { rows: Cell[][]; source: string } | undefined {
  const a = annotation(method.annotations, "ValueSource");
  if (!a || !annotation(method.annotations, "ParameterizedTest")) return undefined;
  const values = Object.values(a.args)[0];
  if (!values) return undefined;
  const list = values.k === "arrayInit" ? values.elements : [values];
  return { rows: list.map((expr) => [{ kind: "expr", expr }]), source: "@ValueSource" };
}

function csvSourceRows(method: MethodDecl): { rows: Cell[][]; source: string } | undefined {
  const a: Annotation | undefined = annotation(method.annotations, "CsvSource");
  if (!a || !annotation(method.annotations, "ParameterizedTest") || Object.keys(a.args).some((k) => k !== "value")) return undefined;
  const values = a.args["value"];
  const list = values?.k === "arrayInit" ? values.elements : values ? [values] : [];
  const lines = list.map(literalString);
  if (lines.some((l) => l === undefined)) return undefined;
  return { rows: (lines as string[]).map((line) => splitCsv(line).map((text): Cell => ({ kind: "csv", text }))), source: "@CsvSource" };
}

/** JUnit's default CSV: comma-separated, single quotes group a value. */
function splitCsv(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === "'") quoted = !quoted;
    if (ch === "," && !quoted) {
      cells.push(current);
      current = "";
    } else current += ch;
  }
  cells.push(current);
  return cells;
}

function literalString(e: Expr | undefined): string | undefined {
  return e?.k === "lit" && e.type === "string" ? e.value : undefined;
}
