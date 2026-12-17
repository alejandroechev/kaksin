import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { branchSlug, folderNameError, slugify, suggestBranch, worktreeOption } from "../src/shared/workspaces";
import { createFolder, createWorktree, defaultWorktreePath, gitInfo, listFolder, resolveWorkspacePath, worktreeDefaults } from "../src/server/workspaces";

const ROOT = path.resolve(".test-workspaces", `workspaces-${process.pid}`);
// The scratch folders are inside this project's own repository: git mustn't look above them.
process.env.GIT_CEILING_DIRECTORIES = ROOT;
let n = 0;
let dir: string;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
async function repo(name: string, commit = true): Promise<string> {
  const r = path.join(dir, name);
  await fs.mkdir(r, { recursive: true });
  git(r, "init", "-q", "-b", "main");
  if (commit) {
    await fs.writeFile(path.join(r, "a.txt"), "a\n");
    git(r, "add", ".");
    git(r, "commit", "-q", "-m", "first");
  }
  return r;
}
const exists = (p: string) => fs.stat(p).then(() => true, () => false);

beforeEach(async () => {
  dir = path.join(ROOT, `t${++n}`);
  await fs.mkdir(dir, { recursive: true });
});
afterAll(async () => {
  await fs.rm(ROOT, { recursive: true, force: true });
});

describe("the pure helpers", () => {
  it("slugify: lowercase words joined by dashes, capped; empty → session", () => {
    expect(slugify("Build FizzBuzz in JavaScript, then run it!")).toBe("build-fizzbuzz-in-javascript-then-run-it");
    expect(slugify("Ünïcödé   tëxt")).toBe("unicode-text");
    expect(slugify("a".repeat(80)).length).toBeLessThanOrEqual(40);
    expect(slugify("¿?")).toBe("session");
  });

  it("suggestBranch: pairspective/<slug>, made unique", () => {
    expect(suggestBranch("Add a test", () => false)).toBe("pairspective/add-a-test");
    const taken = new Set(["pairspective/add-a-test", "pairspective/add-a-test-2"]);
    expect(suggestBranch("Add a test", (b) => taken.has(b))).toBe("pairspective/add-a-test-3");
  });

  it("the worktree goes next to the repo: <parent>/<name>.worktrees/<branch slug>", () => {
    expect(branchSlug("pairspective/add-a-test")).toBe("pairspective-add-a-test");
    expect(defaultWorktreePath("/code/app", "pairspective/x")).toBe(path.join("/code", "app.worktrees", "pairspective-x"));
  });

  it("folder names: no separators, no . or .., not .git, not empty", () => {
    expect(folderNameError("my-app")).toBeNull();
    for (const bad of ["", "  ", ".", "..", "a/b", "a\\b", ".git", "x\0"]) expect(folderNameError(bad)).not.toBeNull();
  });
});

describe("resolveWorkspacePath", () => {
  it("absolute and normalized (~ expanded); never inside .git; relative refused", () => {
    expect(resolveWorkspacePath("~/x/../y")).toBe(path.join(os.homedir(), "y"));
    expect(resolveWorkspacePath(`${dir}/a/./b/`)).toBe(path.join(dir, "a", "b"));
    expect(() => resolveWorkspacePath("relative/path")).toThrow(/absolute/);
    expect(() => resolveWorkspacePath(`${dir}/r/.git/hooks`)).toThrow(/\.git/);
  });
});

describe("listFolder", () => {
  it("lists the subfolders (not files, not hidden), marks the git repos, and says if the folder is one", async () => {
    await repo("app");
    await fs.mkdir(path.join(dir, "plain"));
    await fs.mkdir(path.join(dir, ".hidden"));
    await fs.writeFile(path.join(dir, "file.txt"), "x");
    const l = await listFolder(dir);
    expect(l.path).toBe(dir);
    expect(l.parent).toBe(path.dirname(dir));
    expect(l.entries).toEqual([
      { name: "app", path: path.join(dir, "app"), git: true },
      { name: "plain", path: path.join(dir, "plain"), git: false },
    ]);
    expect(l.git.repo).toBe(false);
    const inRepo = await listFolder(path.join(dir, "app"));
    expect(inRepo.git).toMatchObject({ repo: true, root: path.join(dir, "app"), branch: "main", commits: true });
  });

  it("a missing folder is an error", async () => {
    await expect(listFolder(path.join(dir, "nope"))).rejects.toThrow(/doesn't exist/);
  });
});

describe("createFolder", () => {
  it("makes the folder (optionally a git repo) and returns its path; refuses a bad name or an existing folder", async () => {
    const p = await createFolder(dir, "fresh", { git: true });
    expect(p).toBe(path.join(dir, "fresh"));
    expect((await gitInfo(p)).repo).toBe(true);
    expect(await createFolder(dir, "plain", { git: false })).toBe(path.join(dir, "plain"));
    expect((await gitInfo(path.join(dir, "plain"))).repo).toBe(false);
    await expect(createFolder(dir, "fresh", { git: false })).rejects.toThrow(/already exists/);
    await expect(createFolder(dir, "../escape", { git: false })).rejects.toThrow();
    await expect(createFolder(path.join(dir, "fresh", ".git"), "x", { git: false })).rejects.toThrow(/\.git/);
    expect(await exists(path.join(dir, "escape"))).toBe(false);
  });
});

describe("worktrees", () => {
  it("defaults: a unique pairspective/<task> branch, the current branch as base, the path next to the repo", async () => {
    const r = await repo("app");
    git(r, "branch", "pairspective/add-a-test");
    expect(await worktreeDefaults(r, "Add a test")).toEqual({ repo: r, branch: "pairspective/add-a-test-2", base: "main", path: path.join(dir, "app.worktrees", "pairspective-add-a-test-2") });
  });

  it("creates the worktree on a new branch from the base", async () => {
    const r = await repo("app");
    const wt = path.join(dir, "app.worktrees", "feature");
    const out = await createWorktree({ repo: r, branch: "pairspective/feature", base: "main", path: wt });
    expect(out).toEqual({ path: wt, branch: "pairspective/feature" });
    expect(await fs.readFile(path.join(wt, "a.txt"), "utf8")).toBe("a\n");
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("pairspective/feature");
    expect(git(r, "worktree", "list")).toContain(wt);
  });

  it("errors leave nothing behind: an existing branch, a bad base, a bad name, an existing path, not a repo, no commits", async () => {
    const r = await repo("app");
    git(r, "branch", "taken");
    const wt = (s: string) => path.join(dir, "app.worktrees", s);
    await expect(createWorktree({ repo: r, branch: "taken", base: "main", path: wt("a") })).rejects.toThrow(/already exists/);
    await expect(createWorktree({ repo: r, branch: "ok-1", base: "no-such-base", path: wt("b") })).rejects.toThrow(/base/);
    await expect(createWorktree({ repo: r, branch: "bad..name", base: "main", path: wt("c") })).rejects.toThrow(/branch name/);
    await fs.mkdir(wt("d"), { recursive: true });
    await expect(createWorktree({ repo: r, branch: "ok-2", base: "main", path: wt("d") })).rejects.toThrow(/already exists/);
    await expect(createWorktree({ repo: path.join(dir), branch: "ok-3", base: "main", path: wt("e") })).rejects.toThrow(/not a git repository/);
    const empty = await repo("empty", false);
    await expect(createWorktree({ repo: empty, branch: "ok-4", base: "main", path: path.join(dir, "empty.worktrees", "x") })).rejects.toThrow(/no commits/);
    for (const s of ["a", "b", "c", "e"]) expect(await exists(wt(s))).toBe(false);
    expect(git(r, "branch", "--list", "ok-*")).toBe("");
    expect(git(r, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

describe("worktreeOption: when the chooser offers a new worktree", () => {
  it("only for a repository's top folder, and only once it has a commit", () => {
    expect(worktreeOption({ repo: true, root: "/r", branch: "main", commits: true }, "/r")).toBe("ok");
    expect(worktreeOption({ repo: true, root: "/r", branch: "main", commits: false }, "/r")).toBe("no-commits");
    expect(worktreeOption({ repo: true, root: "/r", branch: "main", commits: true }, "/r/src")).toBe("none");
    expect(worktreeOption({ repo: false }, "/x")).toBe("none");
  });
});
