/**
 * The workspace chooser's server side: list folders, make a new one (optionally a git
 * repository), and make a git worktree on a new branch. Paths are absolute and normalized,
 * never inside .git; git runs with execFile (no shell) and a timeout; a failed step leaves
 * nothing behind.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { branchSlug, folderNameError, suggestBranch, type FolderListing, type GitInfo, type WorktreeRequest } from "../shared/workspaces";

export class WorkspaceError extends Error {}

const MAX_ENTRIES = 500;

function expandHome(p: string): string {
  return p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

/** An absolute, normalized path (~ expanded), never inside a .git folder. */
export function resolveWorkspacePath(input: string): string {
  const raw = expandHome(String(input ?? "").trim());
  if (!raw || raw.includes("\0")) throw new WorkspaceError("Choose a folder.");
  if (!path.isAbsolute(raw)) throw new WorkspaceError(`Use an absolute path (like ~/code/app), not "${input}".`);
  const p = path.resolve(raw);
  if (p.split(path.sep).some((part) => part.toLowerCase() === ".git")) throw new WorkspaceError("Not inside a .git folder.");
  return p;
}

/** Where a repository's worktree goes by default: next to it, `<parent>/<name>.worktrees/<branch slug>`. */
export function defaultWorktreePath(repoRoot: string, branch: string): string {
  return path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}.worktrees`, branchSlug(branch));
}

/** Runs git (no shell) in `cwd`: its trimmed stdout, or throws with git's own message. */
function git(cwd: string, args: string[], timeout = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      if (err) reject(new WorkspaceError(String(stderr || err.message).trim().split("\n")[0] || "git failed."));
      else resolve(String(stdout).trim());
    });
  });
}
const ok = (p: Promise<unknown>) => p.then(() => true, () => false);
const exists = (p: string) => ok(fs.lstat(p));

/** Is `dir` in a git repository: its root, branch, and whether it has commits. */
export async function gitInfo(dir: string): Promise<GitInfo> {
  const root = await git(dir, ["rev-parse", "--show-toplevel"], 5_000).catch(() => null);
  if (!root) return { repo: false };
  const [branch, commits] = await Promise.all([git(dir, ["symbolic-ref", "--short", "-q", "HEAD"], 5_000).catch(() => "HEAD"), ok(git(dir, ["rev-parse", "--verify", "-q", "HEAD"], 5_000))]);
  return { repo: true, root: await fs.realpath(root).catch(() => path.resolve(root)), branch, commits };
}

/** A folder's subfolders (not hidden ones, not links), the git repositories marked. */
export async function listFolder(input: string): Promise<FolderListing> {
  const dir = resolveWorkspacePath(input);
  const st = await fs.stat(dir).catch(() => null);
  if (!st) throw new WorkspaceError(`${dir} doesn't exist.`);
  if (!st.isDirectory()) throw new WorkspaceError(`${dir} isn't a folder.`);
  const all = await fs.readdir(dir, { withFileTypes: true }).catch((e: Error) => {
    throw new WorkspaceError(`Can't read ${dir}: ${e.message}`);
  });
  const dirs = all.filter((e) => e.isDirectory() && !e.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })).slice(0, MAX_ENTRIES);
  const entries = await Promise.all(dirs.map(async (e) => ({ name: e.name, path: path.join(dir, e.name), git: await exists(path.join(dir, e.name, ".git")) })));
  const parent = path.dirname(dir);
  const info = await gitInfo(dir);
  // The repository's top folder as this path names it (not through a symbolic link's target).
  if (info.root && info.root === (await fs.realpath(dir).catch(() => dir))) info.root = dir;
  return { path: dir, parent: parent === dir ? null : parent, home: os.homedir(), entries, git: info };
}

/** A new folder `name` in `parent` (optionally `git init`-ed); its path. */
export async function createFolder(parentInput: string, name: string, opts: { git: boolean }): Promise<string> {
  const parent = resolveWorkspacePath(parentInput);
  const bad = folderNameError(name);
  if (bad) throw new WorkspaceError(bad);
  const st = await fs.stat(parent).catch(() => null);
  if (!st?.isDirectory()) throw new WorkspaceError(`${parent} isn't a folder.`);
  const target = path.join(parent, name.trim());
  try {
    await fs.mkdir(target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new WorkspaceError(`${target} already exists.`);
    throw new WorkspaceError(`Can't create ${target}: ${(e as Error).message}`);
  }
  if (opts.git) {
    try {
      await git(target, ["init", "-q"]);
    } catch (e) {
      await fs.rm(target, { recursive: true, force: true });
      throw e;
    }
  }
  return target;
}

/** The chooser's defaults for a worktree of the repository at `dir` for `task`. */
export async function worktreeDefaults(dirInput: string, task: string): Promise<WorktreeRequest> {
  const dir = resolveWorkspacePath(dirInput);
  const info = await gitInfo(dir);
  if (!info.repo || !info.root) throw new WorkspaceError(`${dir} is not a git repository.`);
  const branches = new Set((await git(info.root, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).catch(() => "")).split("\n").filter(Boolean));
  const paths = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const b = suggestBranch(task, (x) => branches.has(x) || paths.has(x));
    if (!(await exists(defaultWorktreePath(info.root, b)))) return { repo: info.root, branch: b, base: info.branch ?? "HEAD", path: defaultWorktreePath(info.root, b) };
    paths.add(b);
  }
  throw new WorkspaceError("Couldn't find a free branch name.");
}

/**
 * `git worktree add -b <branch> <path> <base>`, checked first (a repository with commits, a
 * valid new branch, a known base, a path that doesn't exist); if git still fails, the branch
 * and the folder it made are removed.
 */
export async function createWorktree(req: WorktreeRequest): Promise<{ path: string; branch: string }> {
  const repo = resolveWorkspacePath(req.repo);
  const target = resolveWorkspacePath(req.path);
  const branch = String(req.branch ?? "").trim();
  const base = String(req.base ?? "").trim() || "HEAD";
  const info = await gitInfo(repo);
  if (!info.repo || !info.root || info.root !== (await fs.realpath(repo).catch(() => repo))) throw new WorkspaceError(`${repo} is not a git repository (choose its top folder).`);
  if (!info.commits) throw new WorkspaceError("The repository has no commits yet: a worktree needs one. Commit something first, or work in the folder itself.");
  if (!branch || !(await ok(git(repo, ["check-ref-format", "--branch", branch], 5_000))) || branch.startsWith("-")) throw new WorkspaceError(`"${branch}" isn't a valid branch name.`);
  if (await ok(git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], 5_000))) throw new WorkspaceError(`The branch ${branch} already exists.`);
  if (base.startsWith("-") || !(await ok(git(repo, ["rev-parse", "--verify", "-q", `${base}^{commit}`], 5_000)))) throw new WorkspaceError(`Unknown base "${base}".`);
  if (await exists(target)) throw new WorkspaceError(`${target} already exists.`);
  // The folders git creates on the way, so a failure can remove them.
  const made: string[] = [];
  for (let d = path.dirname(target); !(await exists(d)); d = path.dirname(d)) made.push(d);
  try {
    await git(repo, ["worktree", "add", "-q", "-b", branch, "--", target, base], 60_000);
  } catch (e) {
    await git(repo, ["worktree", "remove", "--force", target]).catch(() => undefined);
    await fs.rm(target, { recursive: true, force: true });
    await git(repo, ["worktree", "prune"]).catch(() => undefined);
    if (await ok(git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]))) await git(repo, ["branch", "-D", "--", branch]).catch(() => undefined);
    for (const d of made) await fs.rmdir(d).catch(() => undefined);
    throw e;
  }
  return { path: target, branch };
}

/** Undoes {@link createWorktree} (a session that couldn't start after making it). */
export async function removeWorktree(repo: string, target: string, branch: string): Promise<void> {
  await git(repo, ["worktree", "remove", "--force", target]).catch(() => undefined);
  await fs.rm(target, { recursive: true, force: true });
  await git(repo, ["worktree", "prune"]).catch(() => undefined);
  await git(repo, ["branch", "-D", "--", branch]).catch(() => undefined);
  await fs.rmdir(path.dirname(target)).catch(() => undefined);
}
