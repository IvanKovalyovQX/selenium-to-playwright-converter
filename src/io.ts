import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { EmittedFile } from "./emitter/playwright-ts/index.js";
import type { SourceFile } from "./frontends/types.js";

const SKIP_DIRS = new Set(["node_modules", ".git", "target", "build", "out", ".gradle", ".idea", "bin"]);

/** Recursively reads source files with the given extensions (sorted, `/`-separated relative paths). */
export async function readSources(root: string, extensions: string[]): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) await walk(full);
      } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
        files.push({ path: relative(root, full).split(sep).join("/"), content: await readFile(full, "utf8") });
      }
    }
  };
  await walk(root);
  return files;
}

export async function writeFiles(outDir: string, files: EmittedFile[]): Promise<void> {
  for (const file of files) {
    const target = join(outDir, ...file.path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content, "utf8");
  }
}
