import type { IrSuite } from "../ir/types.js";

export interface SourceFile {
  /** Path relative to the source root, using `/` separators. */
  path: string;
  content: string;
}

/**
 * Contract every source-framework frontend implements. Frontends only read
 * source text into the IR — nothing is executed — and never talk to emitters.
 */
export interface FrameworkParser {
  id: string;
  label: string;
  /** File extensions this frontend reads, e.g. `[".java"]`. */
  extensions: string[];
  parse(files: SourceFile[], sourceRoot: string): IrSuite;
}
