/**
 * Choosing a session's workspace: a folder, a new folder (optionally a git repository), or
 * a new git worktree of a repository. Shared by the server (which does it) and the page.
 */
/** A git repository (or not), as the chooser shows it. */
export interface GitInfo {
  repo: boolean;
  /** The repository's top folder. */
  root?: string;
  /** The checked-out branch ("HEAD" when detached). */
  branch?: string;
  /** It has at least one commit (a worktree needs one). */
  commits?: boolean;
}

/** A folder as the folder browser shows it. */
export interface FolderListing {
  path: string;
  /** null at the file system's root. */
  parent: string | null;
  home: string;
  entries: Array<{ name: string; path: string; git: boolean }>;
  git: GitInfo;
}

/** A new worktree: a new branch from `base`, checked out at `path`. */
export interface WorktreeRequest {
  repo: string;
  branch: string;
  base: string;
  path: string;
}

/** Lowercase ASCII words joined by dashes, at most `max` characters ("session" when nothing is left). */
export function slugify(text: string, max = 40): string {
  const s = String(text ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cut = s.slice(0, max).replace(/-+$/, "");
  return cut || "session";
}

/** `pairspective/<slug of the task>`, with -2, -3… until `taken` says no. */
export function suggestBranch(task: string, taken: (branch: string) => boolean): string {
  const base = `pairspective/${slugify(task)}`;
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

/** A branch as one folder name: pairspective/x → pairspective-x. */
export function branchSlug(branch: string): string {
  return branch.replace(/[\\/]+/g, "-").replace(/^[.-]+/, "") || "worktree";
}

/** Why `name` can't be a new folder's name (null: it can). */
export function folderNameError(name: string): string | null {
  const n = String(name ?? "").trim();
  if (!n) return "Give the folder a name.";
  if (n === "." || n === "..") return "That isn't a folder name.";
  if (/[\\/\0]/.test(n)) return "A folder name can't contain / or \\.";
  if (n.toLowerCase() === ".git") return "Not inside .git.";
  if (n.length > 200) return "That name is too long.";
  return null;
}

/** Does the chooser offer a new worktree for `path`: yes, not until the repository has a commit, or not at all (not a repository's top folder). */
export function worktreeOption(git: GitInfo, path: string): "ok" | "no-commits" | "none" {
  if (!git.repo || !git.root || git.root !== path) return "none";
  return git.commits ? "ok" : "no-commits";
}
