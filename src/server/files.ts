import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const IGNORED = new Set(["node_modules", ".git", "dist", ".DS_Store", ".venv", "__pycache__"]);

/** List workspace files (relative, forward slashes), skipping heavy/vendor dirs. */
export async function listFiles(root: string, limit = 500, maxDepth = 6): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (out.length >= limit || depth > maxDepth) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (IGNORED.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs, depth + 1);
      else if (e.isFile()) out.push(path.relative(root, abs).split(path.sep).join("/"));
      if (out.length >= limit) return;
    }
  }
  await walk(root, 0);
  return out;
}
