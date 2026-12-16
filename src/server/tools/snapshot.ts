import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const IGNORED = new Set(["node_modules", ".git", ".DS_Store", ".venv", "__pycache__"]);
/** Bigger files are compared by size and mtime instead of content. */
const HASH_LIMIT = 2 * 1024 * 1024;

/**
 * Workspace-relative path → content hash, to tell what a command changed.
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

/**
 * The renames in a snapshot diff (a `git mv`): a file deleted and another added with the
 * same content. Each deleted file pairs with at most one added one.
 */
export function findRenames(changes: readonly FileChange[], before: Record<string, string>, after: Record<string, string>): { renames: Array<{ from: string; to: string }>; rest: FileChange[] } {
  const added = changes.filter((c) => c.change === "added");
  const used = new Set<string>();
  const renames: Array<{ from: string; to: string }> = [];
  for (const d of changes.filter((c) => c.change === "deleted")) {
    const to = added.find((a) => !used.has(a.path) && after[a.path] === before[d.path]);
    if (!to) continue;
    used.add(to.path);
    used.add(d.path);
    renames.push({ from: d.path, to: to.path });
  }
  return { renames, rest: changes.filter((c) => !used.has(c.path)) };
}

/** A file in a content snapshot: its size and mtime, and its text when small enough to keep. */
export interface SnapFile {
  size: number;
  mtimeMs: number;
  /** The text (small text files, within the budget); undefined: not kept. */
  content?: string;
}

export const SNAPSHOT_LIMITS = { files: 3000, fileBytes: 256 * 1024, totalBytes: 8 * 1024 * 1024, depth: 8 } as const;

/**
 * The workspace's files (the ignored folders skipped), with the text of the small ones —
 * before and after a backend's own shell command, to show what it changed. Capped: past
 * the budgets, files are compared by size and mtime only.
 */
export async function snapshotContents(root: string, limits: Partial<typeof SNAPSHOT_LIMITS> = {}): Promise<Map<string, SnapFile>> {
  const lim = { ...SNAPSHOT_LIMITS, ...limits };
  const out = new Map<string, SnapFile>();
  let budget = lim.totalBytes;
  async function walk(dir: string, depth: number): Promise<void> {
    if (out.size >= lim.files || depth > lim.depth) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (IGNORED.has(e.name) || out.size >= lim.files) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs, depth + 1);
      else if (e.isFile()) {
        const rel = path.relative(root, abs).split(path.sep).join("/");
        try {
          const st = await fs.stat(abs);
          const f: SnapFile = { size: st.size, mtimeMs: st.mtimeMs };
          if (st.size <= lim.fileBytes && st.size <= budget) {
            const buf = await fs.readFile(abs);
            if (!buf.includes(0)) {
              f.content = buf.toString("utf8");
              budget -= st.size;
            }
          }
          out.set(rel, f);
        } catch {
          /* vanished meanwhile */
        }
      }
    }
  }
  await walk(path.resolve(root), 0);
  return out;
}

/** A content snapshot as hashes (size and mtime where the text wasn't kept), for diffSnapshots / findRenames. */
export function snapshotHashes(snap: Map<string, SnapFile>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [p, f] of snap) out[p] = f.content !== undefined ? createHash("sha1").update(f.content).digest("hex") : `size:${f.size}:${f.mtimeMs}`;
  return out;
}

/** What changed between two content snapshots: each file's text before (null: new; undefined: not kept) and after (null: deleted). */
export function contentChanges(before: Map<string, SnapFile>, after: Map<string, SnapFile>): Array<{ path: string; before: string | null | undefined; after: string | null | undefined }> {
  const out: Array<{ path: string; before: string | null | undefined; after: string | null | undefined }> = [];
  for (const [p, a] of after) {
    const b = before.get(p);
    if (!b) out.push({ path: p, before: null, after: a.content });
    else if (a.content !== undefined && b.content !== undefined ? a.content !== b.content : a.size !== b.size || a.mtimeMs !== b.mtimeMs) out.push({ path: p, before: b.content, after: a.content });
  }
  for (const [p, b] of before) if (!after.has(p)) out.push({ path: p, before: b.content, after: null });
  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}
