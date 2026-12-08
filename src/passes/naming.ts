import type { IrLocator } from "../ir/types.js";

/** Deterministic identifier helpers shared by the passes and the emitter. */

export function camelCase(text: string, maxWords = 4): string {
  const words = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .slice(0, maxWords);
  const id = words.map((w, i) => (i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())).join("");
  return /^[A-Za-z]/.test(id) ? id : `el${id.charAt(0).toUpperCase()}${id.slice(1)}`;
}

export function pascalCase(text: string): string {
  const c = camelCase(text, 6);
  return c.charAt(0).toUpperCase() + c.slice(1);
}

export function kebabCase(text: string): string {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}

/** Source names become idiomatic TS members: `RESULT_COUNT` → `resultCount`, `_btn` → `btn`. */
export function memberName(name: string): string {
  if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(name)) return camelCase(name, 8);
  const trimmed = name.replace(/^[_$]+|[_$]+$/g, "");
  return trimmed && /^[A-Za-z]/.test(trimmed) ? trimmed : camelCase(name, 8);
}

/** A readable name from the selector itself when the source gave none. */
export function deriveLocatorName(loc: IrLocator): string {
  switch (loc.strategy) {
    case "id":
    case "name":
    case "testid":
      return camelCase(loc.value) || "element";
    case "linkText":
    case "partialLinkText":
      return `${camelCase(loc.value, 3)}Link`;
    case "css": {
      const last = loc.value.trim().split(/\s+|>|\+|~/).filter(Boolean).pop() ?? "";
      const quoted = [...last.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]).join(" ");
      const parts = quoted || last.replace(/\[[^\]]*\]/g, " ").replace(/[#.:]/g, " ");
      return camelCase(parts) || "element";
    }
    case "xpath": {
      const steps = loc.value.split(/\/+/).filter(Boolean);
      const last = steps[steps.length - 1] ?? "";
      const tag = /^([A-Za-z][\w-]*)/.exec(last)?.[1];
      const quoted = [...loc.value.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]).pop();
      return camelCase([quoted, tag && tag !== "*" ? tag : undefined].filter(Boolean).join(" ")) || "element";
    }
    default:
      return camelCase(loc.value) || "element";
  }
}

/** Page-object class name for a URL path: `/cart` → `CartPage`, `/` → `HomePage`. */
export function pageNameForUrl(url: string): string {
  let path = url;
  try {
    path = new URL(url, "http://placeholder.invalid").pathname;
  } catch {
    // keep raw
  }
  const raw = path.split("/").filter((s) => s && !/^\d+$/.test(s));
  if (!raw.length) return "HomePage";
  const segments = raw.map(readableSegment).filter(Boolean).slice(0, 2);
  if (!segments.length) return "PathPage"; // e.g. a non-Latin path: no readable ASCII name
  const name = pascalCase(segments.join(" ").replace(/\.\w+$/, ""));
  if (!/^[A-Za-z]/.test(name)) return "PathPage"; // e.g. a non-Latin path: no readable ASCII name
  return name.endsWith("Page") ? name : `${name}Page`;
}

/** `%C3%BCber` → `uber`: percent-decoded, diacritics stripped (ASCII identifiers only). */
function readableSegment(segment: string): string {
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    // keep as is
  }
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]+/g, " ").trim();
}

/** `CartTest` → `CartPage` (fallback page for steps before any navigation). */
export function pageNameForGroup(group: string): string {
  const base = group.replace(/Tests?$|^Test(?=[A-Z])/g, "") || group;
  return base.endsWith("Page") ? base : `${base}Page`;
}

export function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  taken.add(name);
  return name;
}
