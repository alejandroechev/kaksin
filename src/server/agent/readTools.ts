import { SKIP_DIRS, SKIP_FILES } from "../workspaceFiles";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { PathError, resolveInWorkspace } from "../core/paths";

/**
 * Read-only `view`, `glob` and `grep`, confined to the workspace, for backends whose
 * SDK has no built-in file tools (the OpenAI Agents SDK). Output is capped so one
 * call can't flood the model's context. Callers gate them (see gating.gatedRead).
 */
export const READ_LIMITS = {
  viewLines: 2000,
  viewBytes: 200_000,
  lineChars: 2000,
  globResults: 500,
  grepMatches: 200,
  grepLineChars: 300,
  walkFiles: 5000,
  grepFileBytes: 1_000_000,
} as const;

/** Never listed or searched (as the file list and command snapshots): build output and vendored folders. */
const IGNORED = new Set([...SKIP_DIRS, ...SKIP_FILES]);

function resolveTarget(root: string, rel: string | undefined): string {
  const r = (rel ?? "").trim();
  if (r === "" || r === "." || r === "./") return path.resolve(root);
  // A path inside the workspace given as absolute is fine; anything else must stay inside.
  if (path.isAbsolute(r) && path.resolve(r) === path.resolve(root)) return path.resolve(root);
  if (path.isAbsolute(r)) {
    const relative = path.relative(path.resolve(root), path.resolve(r));
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new PathError(`Path "${rel}" is outside the workspace.`);
    return resolveInWorkspace(root, relative);
  }
  return resolveInWorkspace(root, r);
}

/**
 * `abs` (already lexically inside `root`) resolved through any symbolic links must stay
 * inside the workspace too (a missing path is left to the caller's "not found").
 */
async function confined(root: string, abs: string, asked: string | undefined): Promise<string> {
  const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
  let real: string;
  try {
    real = await fs.realpath(abs);
  } catch {
    return abs;
  }
  const relative = path.relative(realRoot, real);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new PathError(`Path "${asked ?? "."}" is outside the workspace (through a symbolic link).`);
  return abs;
}

function rel(root: string, abs: string): string {
  return path.relative(path.resolve(root), abs).split(path.sep).join("/");
}

export async function viewFile(root: string, args: { path: string; start_line?: number | null; end_line?: number | null }): Promise<string> {
  const abs = await confined(root, resolveTarget(root, args.path), args.path);
  let stat;
  try {
    stat = await fs.stat(abs);
  } catch {
    throw new Error(`File not found: ${args.path}`);
  }
  if (stat.isDirectory()) {
    const entries = (await fs.readdir(abs, { withFileTypes: true })).filter((e) => !IGNORED.has(e.name)).sort((a, b) => a.name.localeCompare(b.name));
    const lines = entries.map((e) => (e.isDirectory() ? `${rel(root, path.join(abs, e.name))}/` : rel(root, path.join(abs, e.name))));
    return lines.length ? lines.join("\n") : "(empty directory)";
  }
  const text = (await fs.readFile(abs, "utf8")).slice(0, READ_LIMITS.viewBytes);
  const all = text.replace(/\r?\n$/, "").split(/\r?\n/);
  const start = Math.max(1, Math.floor(args.start_line ?? 1));
  const end = Math.min(all.length, Math.floor(args.end_line ?? all.length));
  const out: string[] = [];
  for (let i = start; i <= end && out.length < READ_LIMITS.viewLines; i++) {
    const line = all[i - 1] ?? "";
    out.push(`${i}\t${line.length > READ_LIMITS.lineChars ? `${line.slice(0, READ_LIMITS.lineChars)}…` : line}`);
  }
  if (end - start + 1 > out.length) out.push(`… (truncated: showing lines ${start}–${start + out.length - 1} of ${all.length}; view a range with start_line / end_line)`);
  return out.join("\n");
}

/** Glob → RegExp: `**` any depth, `*` and `?` within a segment, `{a,b}` alternatives. */
export function globToRegExp(pattern: string): RegExp {
  let re = "";
  let i = 0;
  let brace = 0;
  while (i < pattern.length) {
    const c = pattern[i]!;
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        const slash = pattern[i + 2] === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 3 : 2;
        continue;
      }
      re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      brace++;
      re += "(?:";
    } else if (c === "}" && brace > 0) {
      brace--;
      re += ")";
    } else if (c === "," && brace > 0) re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
    i++;
  }
  return new RegExp(`^${re}$`);
}

async function walk(root: string, start: string, visit: (relPath: string, abs: string) => boolean | Promise<boolean>): Promise<void> {
  let seen = 0;
  async function go(dir: string): Promise<boolean> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (IGNORED.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!(await go(abs))) return false;
      } else if (e.isFile()) {
        if (++seen > READ_LIMITS.walkFiles) return false;
        if (!(await visit(rel(root, abs), abs))) return false;
      }
    }
    return true;
  }
  const st = await fs.stat(start).catch(() => undefined);
  if (st?.isFile()) await visit(rel(root, start), start);
  else await go(start);
}

export async function globFiles(root: string, args: { pattern: string; path?: string | null }): Promise<string> {
  const base = await confined(root, resolveTarget(root, args.path ?? undefined), args.path ?? undefined);
  const re = globToRegExp(args.pattern.replace(/^\.\//, ""));
  const baseRel = rel(root, base);
  const out: string[] = [];
  await walk(root, base, (p) => {
    const inBase = baseRel ? p.slice(baseRel.length + 1) : p;
    if (re.test(inBase)) out.push(p);
    return out.length < READ_LIMITS.globResults;
  });
  if (!out.length) return `No files match ${args.pattern}.`;
  return out.length >= READ_LIMITS.globResults ? `${out.join("\n")}\n… (truncated at ${READ_LIMITS.globResults} files)` : out.join("\n");
}

export async function grepFiles(root: string, args: { pattern: string; path?: string | null; glob?: string | null; ignore_case?: boolean | null }): Promise<string> {
  const base = await confined(root, resolveTarget(root, args.path ?? undefined), args.path ?? undefined);
  const flags = args.ignore_case ? "i" : "";
  let re: RegExp;
  try {
    re = new RegExp(args.pattern, flags);
  } catch {
    re = new RegExp(args.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  }
  const only = args.glob ? globToRegExp(args.glob) : undefined;
  const onlyBasename = args.glob ? !args.glob.includes("/") : false;
  const out: string[] = [];
  await walk(root, base, async (p, abs) => {
    if (only && !(only.test(p) || (onlyBasename && only.test(p.slice(p.lastIndexOf("/") + 1))))) return true;
    const st = await fs.stat(abs);
    if (st.size > READ_LIMITS.grepFileBytes) return true;
    const text = await fs.readFile(abs, "utf8");
    if (text.includes("\0")) return true;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (re.test(line)) {
        out.push(`${p}:${i + 1}:${line.length > READ_LIMITS.grepLineChars ? `${line.slice(0, READ_LIMITS.grepLineChars)}…` : line}`);
        if (out.length >= READ_LIMITS.grepMatches) return false;
      }
    }
    return true;
  });
  if (!out.length) return `No matches for ${args.pattern}.`;
  return out.length >= READ_LIMITS.grepMatches ? `${out.join("\n")}\n… (truncated at ${READ_LIMITS.grepMatches} matches)` : out.join("\n");
}
