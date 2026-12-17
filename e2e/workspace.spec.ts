/**
 * Choosing the workspace on the start screen: browse into a folder, make a new folder (a
 * git repository), or work in a new git worktree of a repository.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { E2E_TOKEN, resetSettings } from "./settings";

const ROOT = path.resolve(".test-workspaces/e2e-ws");
/** How the chooser shows a path: under the home folder as ~/… */
const tilde = (p: string) => (p.startsWith(`${os.homedir()}/`) ? `~${p.slice(os.homedir().length)}` : p);
const exists = (p: string) => fs.stat(p).then(() => true, () => false);
const gitEnv = { ...process.env, GIT_CEILING_DIRECTORIES: path.resolve(".test-workspaces"), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnv }).trim();

async function freshRoot(name: string): Promise<string> {
  const dir = path.join(ROOT, `${name}-${Date.now()}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function startScreen(page: Page, task: string) {
  await page.addInitScript(installSpeechMocks, { msPerChar: 8 });
  await page.goto("/");
  await expect(page.locator("#home:visible, #start-screen:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  await expect(page.locator("#start-screen")).toBeVisible();
  await page.locator("#task").fill(task);
}

async function start(page: Page, workspace: string) {
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await expect(page.locator("#workspace-path")).toHaveAttribute("title", workspace);
}

test.beforeEach(async ({ request }) => {
  await resetSettings(request);
});
test.describe.configure({ mode: "serial" });

test("Browse…: into a folder (repositories marked), Use this folder, start there; it's in Recent next time", async ({ page }) => {
  const root = await freshRoot("browse");
  await fs.mkdir(path.join(root, "app"));
  await fs.mkdir(path.join(root, "repo"));
  git(path.join(root, "repo"), "init", "-q");
  await startScreen(page, "Build FizzBuzz in JavaScript and run it");
  await page.locator("#workspace-input").fill(root);
  await page.locator("#ws-browse").click();
  await expect(page.locator("#ws-browser-path")).toHaveAttribute("title", root);
  await expect(page.locator('.ws-entry[data-name="repo"]')).toHaveAttribute("data-git", "true");
  await expect(page.locator('.ws-entry[data-name="app"]')).toHaveAttribute("data-git", "false");
  await page.locator('.ws-entry[data-name="app"]').click();
  await expect(page.locator("#ws-browser-path")).toHaveAttribute("title", path.join(root, "app"));
  await page.locator("#ws-up").click();
  await expect(page.locator("#ws-browser-path")).toHaveAttribute("title", root);
  await page.locator('.ws-entry[data-name="app"]').click();
  await expect(page.locator("#ws-browser-path")).toHaveAttribute("title", path.join(root, "app"));
  await page.locator("#ws-use").click();
  await expect(page.locator("#workspace-input")).toHaveValue(tilde(path.join(root, "app")));
  await expect(page.locator("#ws-browser")).toBeHidden();
  await start(page, path.join(root, "app"));
  await expect.poll(() => exists(path.join(root, "app", "fizzbuzz.js")), { timeout: 30_000 }).toBe(true);

  await startScreen(page, "Another one");
  await expect(page.locator(".ws-recent-item").first()).toHaveAttribute("title", path.join(root, "app"));
  await expect(page.locator(".ws-recent-item").first()).toHaveText(tilde(path.join(root, "app")));
  await page.locator(".ws-recent-item").first().click();
  await expect(page.locator("#workspace-input")).toHaveValue(tilde(path.join(root, "app")));
});

test("New folder… with git init: made, chosen, and the session starts there", async ({ page }) => {
  const root = await freshRoot("mkdir");
  await startScreen(page, "Build FizzBuzz in JavaScript and run it");
  await page.locator("#workspace-input").fill(root);
  await page.locator("#ws-browse").click();
  await page.locator("#ws-new").click();
  await page.locator("#ws-new-name").fill("../escape");
  await page.locator("#ws-new-create").click();
  await expect(page.locator("#ws-browser-error")).toContainText("can't contain");
  await page.locator("#ws-new-name").fill("fresh");
  await page.locator("#ws-new-git").check();
  await page.locator("#ws-new-create").click();
  const fresh = path.join(root, "fresh");
  await expect(page.locator("#workspace-input")).toHaveValue(tilde(fresh));
  expect(await exists(path.join(fresh, ".git"))).toBe(true);
  // A repository with no commits can't have a worktree yet.
  await expect(page.locator("#ws-worktree-on")).toBeDisabled();
  await start(page, fresh);
  await expect.poll(() => exists(path.join(fresh, "fizzbuzz.js")), { timeout: 30_000 }).toBe(true);
});

test("a repository: Work in a new git worktree makes the branch and the worktree, and the session runs there", async ({ page, request }) => {
  const root = await freshRoot("worktree");
  const repo = path.join(root, "app");
  await fs.mkdir(repo);
  git(repo, "init", "-q", "-b", "main");
  await fs.writeFile(path.join(repo, "package.json"), '{ "type": "commonjs" }\n');
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  await startScreen(page, "Build FizzBuzz in JavaScript and run it");
  await page.locator("#workspace-input").fill(repo);
  await expect(page.locator("#ws-worktree")).toBeVisible();
  await page.locator("#ws-worktree-on").check();
  const branch = "pairspective/build-fizzbuzz-in-javascript-and-run-it";
  const wt = path.join(root, "app.worktrees", "pairspective-build-fizzbuzz-in-javascript-and-run-it");
  await expect(page.locator("#ws-branch")).toHaveValue(branch);
  await expect(page.locator("#ws-base")).toHaveValue("main");
  await expect(page.locator("#ws-wt-path")).toHaveValue(tilde(wt));
  await start(page, wt);
  await expect(page.locator("#workspace-path")).toContainText(`(branch ${branch})`);
  expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branch);
  expect(git(repo, "worktree", "list")).toContain(wt);
  await expect.poll(() => exists(path.join(wt, "fizzbuzz.js")), { timeout: 30_000 }).toBe(true);
  expect(await exists(path.join(repo, "fizzbuzz.js"))).toBe(false);
  const sessions = (await (await request.get("/api/sessions", { headers: { "x-pairspective-token": E2E_TOKEN } })).json()) as Array<{ workspace: string; branch?: string }>;
  expect(sessions.find((s) => s.workspace === wt)?.branch).toBe(branch);
});
