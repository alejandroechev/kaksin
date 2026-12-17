/** The workspace chooser's API: list folders, make one, a worktree's defaults (token-gated, see appSecurity). */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp, type RunningApp } from "../src/server/app";
import { fakeAgentFactory } from "../src/server/agent/fakeAgent";
import type { FolderListing } from "../src/shared/workspaces";

const ROOT = path.resolve(".test-workspaces", `workspaces-api-${process.pid}`);
let app: RunningApp;
const before = process.env.GIT_CEILING_DIRECTORIES;

beforeAll(async () => {
  process.env.GIT_CEILING_DIRECTORIES = ROOT;
  await fs.mkdir(path.join(ROOT, "static"), { recursive: true });
  await fs.writeFile(path.join(ROOT, "static", "index.html"), "<!doctype html><html><head></head><body></body></html>");
  app = await startApp({ port: 0, factory: fakeAgentFactory, workspaceRoot: path.join(ROOT, "ws"), staticDir: path.join(ROOT, "static") });
});
afterAll(async () => {
  await app.close();
  await fs.rm(ROOT, { recursive: true, force: true });
  if (before === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
  else process.env.GIT_CEILING_DIRECTORIES = before;
});

const get = async (p: string) => {
  const res = await fetch(`${app.url}${p}`, { headers: { "x-pairspective-token": app.token } });
  return { status: res.status, body: (await res.json()) as any };
};
const post = async (p: string, body: unknown) => {
  const res = await fetch(`${app.url}${p}`, { method: "POST", headers: { "x-pairspective-token": app.token, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};

describe("/api/fs", () => {
  it("mkdir (with git init) then list it, marked as a repository; defaults for a worktree of a repo with commits", async () => {
    const made = await post("/api/fs/mkdir", { parent: ROOT, name: "proj", git: true });
    expect(made).toEqual({ status: 200, body: { path: path.join(ROOT, "proj") } });
    const list = (await get(`/api/fs/list?path=${encodeURIComponent(ROOT)}`)).body as FolderListing;
    expect(list.entries).toContainEqual({ name: "proj", path: path.join(ROOT, "proj"), git: true });
    const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "first"], { cwd: path.join(ROOT, "proj"), env });
    const d = await get(`/api/fs/worktree?path=${encodeURIComponent(path.join(ROOT, "proj"))}&task=${encodeURIComponent("Add a test")}`);
    expect(d.body).toMatchObject({ branch: "pairspective/add-a-test", path: path.join(ROOT, "proj.worktrees", "pairspective-add-a-test") });
  });

  it("errors come back as 400 with the reason; no path lists the last used folder's parent, else home", async () => {
    expect((await post("/api/fs/mkdir", { parent: ROOT, name: "../x", git: false })).status).toBe(400);
    expect((await get(`/api/fs/list?path=${encodeURIComponent(path.join(ROOT, "missing"))}`)).body.error).toMatch(/doesn't exist/);
    const home = (await get("/api/fs/list")).body as FolderListing;
    expect(home.path).toBe(home.home);
  });
});
