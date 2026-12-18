/**
 * The workspace's files as Pairspective sees them (the file list, and the before/after
 * snapshots that tell what a command changed): never build output or vendored folders
 * (node_modules, .git, dist, build, target, .venv, __pycache__), never what the project's
 * .gitignore ignores. In a git repository git says (`git ls-files -co --exclude-standard`:
 * every .gitignore, .git/info/exclude, the global excludes); otherwise a walk that reads
 * the .gitignore files it meets.
 */
import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/** Always skipped, with or without a .gitignore (as the Workstreams tile). */
export const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "target", ".venv", "__pycache__"]);
export const SKIP_FILES = new Set([".DS_Store"]);

/** A path (relative, forward slashes) under one of {@link SKIP_DIRS}, or a skipped file name. */
export function skippedPath(rel: string): boolean {
  const parts = rel.split("/");
  return parts.slice(0, -1).some((p) => SKIP_DIRS.has(p)) || SKIP_DIRS.has(parts[parts.length - 1]!) || SKIP_FILES.has(parts[parts.length - 1]!);
}

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 15_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

/** The files git lists for `root` (tracked and untracked, not ignored), or null when git can't say (not a repository, or `root` itself is ignored). */
async function gitFiles(root: string): Promise<string[] | null> {
  const top = await git(root, ["rev-parse", "--show-toplevel"]);
  if (top === null) return null;
  // A workspace inside an ignored folder of an outer repository: git would list nothing.
  if ((await git(root, ["check-ignore", "-q", "."])) !== null) return null;
  const out = await git(root, ["ls-files", "-co", "--exclude-standard", "-z", "--", "."]);
  if (out === null) return null;
  return [...new Set(out.split("\0").filter(Boolean))];
}

/** One .gitignore line as a test on a path relative to the .gitignore's folder (null: a comment, blank, or a negation — not supported here). */
function ignoreRule(line: string): { test: (rel: string, dir: boolean) => boolean } | null {
  let p = line.replace(/\s+$/, "");
  if (!p || p.startsWith("#") || p.startsWith("!")) return null;
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  const anchored = p.includes("/");
  if (p.startsWith("/")) p = p.slice(1);
  const re = p
    .split("")
    .map((c, i, a) => (c === "*" ? (a[i + 1] === "*" ? "\u0000" : a[i - 1] === "*" ? "" : "[^/]*") : c === "?" ? "[^/]" : /[.+^${}()|[\]\\]/.test(c) ? `\\${c}` : c))
    .join("")
    .replace(/\u0000\/?/g, "(?:.*/)?")
    .replace(/\(\?:\.\*\/\)\?$/, ".*");
  const rx = new RegExp(anchored ? `^${re}$` : `(?:^|/)${re}$`);
  return { test: (rel, dir) => (!dirOnly || dir) && rx.test(rel) };
}

/** Walks `root` for files, reading the .gitignore files on the way (a fallback when git can't list them). */
async function walkFiles(root: string, limit: number, maxDepth: number): Promise<string[]> {
  const out: string[] = [];
  type Rules = Array<{ base: string; rule: { test: (rel: string, dir: boolean) => boolean } }>;
  async function go(dir: string, relDir: string, depth: number, inherited: Rules): Promise<void> {
    if (out.length >= limit || depth > maxDepth) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    let rules = inherited;
    const gi = await fs.readFile(path.join(dir, ".gitignore"), "utf8").catch(() => null);
    if (gi !== null) rules = [...rules, ...gi.split(/\r?\n/).map(ignoreRule).filter((r): r is NonNullable<typeof r> => !!r).map((rule) => ({ base: relDir, rule }))];
    const ignored = (rel: string, isDir: boolean) => rules.some(({ base, rule }) => (!base || rel.startsWith(`${base}/`)) && rule.test(base ? rel.slice(base.length + 1) : rel, isDir));
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (out.length >= limit) return;
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || ignored(rel, true)) continue;
        await go(path.join(dir, e.name), rel, depth + 1, rules);
      } else if (e.isFile()) {
        if (SKIP_FILES.has(e.name) || ignored(rel, false)) continue;
        out.push(rel);
      }
    }
  }
  await go(path.resolve(root), "", 0, []);
  return out;
}

/** The workspace's files (relative, forward slashes, sorted), at most `limit` and `maxDepth` folders deep. */
export async function workspaceFiles(root: string, opts: { limit?: number; maxDepth?: number } = {}): Promise<string[]> {
  const limit = opts.limit ?? 5000;
  const maxDepth = opts.maxDepth ?? 8;
  const listed = await gitFiles(root);
  if (listed === null) return walkFiles(root, limit, maxDepth);
  return listed
    .filter((f) => !skippedPath(f) && f.split("/").length - 1 <= maxDepth)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, limit);
}
