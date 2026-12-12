import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const IGNORED = new Set(["node_modules", ".git", ".DS_Store", ".venv", "__pycache__"]);
/** Bigger files are compared by size and mtime instead of content. */
const HASH_LIMIT = 2 * 1024 * 1024;

/**
 * Workspace-relative path → content hash, so a run_command can be checked for
 * files it changed anyway (the command guard is not a sandbox).
 */
export async function snapshotWorkspace(root: string, limit = 5000, maxDepth = 8): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let count = 0;
  async function walk(dir: string, depth: number): Promise<void> {
    if (count >= limit || depth > maxDepth) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (IGNORED.has(e.name) || count >= limit) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs, depth + 1);
      else if (e.isFile()) {
        count++;
        const rel = path.relative(root, abs).split(path.sep).join("/");
        try {
          const st = await fs.stat(abs);
          out[rel] = st.size > HASH_LIMIT ? `size:${st.size}:${st.mtimeMs}` : createHash("sha1").update(await fs.readFile(abs)).digest("hex");
        } catch {
          /* vanished meanwhile */
        }
      }
    }
  }
  await walk(path.resolve(root), 0);
  return out;
}

export type FileChange = { path: string; change: "added" | "modified" | "deleted" };

/** What changed between two snapshots, sorted by path. */
export function diffSnapshots(before: Record<string, string>, after: Record<string, string>): FileChange[] {
  const out: FileChange[] = [];
  for (const [p, hash] of Object.entries(after)) {
    if (!(p in before)) out.push({ path: p, change: "added" });
    else if (before[p] !== hash) out.push({ path: p, change: "modified" });
  }
  for (const p of Object.keys(before)) if (!(p in after)) out.push({ path: p, change: "deleted" });
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
