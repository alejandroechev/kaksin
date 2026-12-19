import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";

/**
 * Stored and concurrent sessions, against a server this spec starts itself (so it can
 * restart it): the scripted driver, an isolated HOME (sessions go to
 * <home>/.kaksin/sessions, never the user's), port 4320.
 */

const PORT = 4320;
const BASE = `http://localhost:${PORT}`;
const HOME = path.resolve(".test-workspaces/e2e-sessions-home");
const WS_ROOT = path.join(HOME, "KaksinWorkspace");
const SHOTS = path.resolve("docs/screenshots");

let server: ChildProcess | undefined;

async function startServer(): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC_|OPENAI_|AZURE_OPENAI_|GEMINI_|GOOGLE_API|OPENROUTER_|GROQ_|KAKSIN_)/.test(k)) delete env[k];
  Object.assign(env, {
    HOME,
    KAKSIN_AGENT: "fake",
    KAKSIN_PORT: String(PORT),
    KAKSIN_NO_OPEN: "1",
    KAKSIN_WORKSPACE_ROOT: WS_ROOT,
    KAKSIN_SKIP_COPILOT_DETECT: "1",
    KAKSIN_DETECT_LOCAL: "0",
  });
  const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server = child;
  child.stderr?.on("data", (d) => process.stderr.write(`[sessions server] ${d}`));
  const end = Date.now() + 30_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {
      /* not yet */
    }
    if (Date.now() > end) throw new Error("the sessions server did not start");
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Stops the server this spec started (by its PID), letting it save its sessions. */
async function stopServer(): Promise<void> {
  const child = server;
  server = undefined;
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await Promise.race([exited, new Promise((r) => setTimeout(r, 8000))]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    // Gone before the next server takes the folder (one server per settings folder).
    await exited;
  }
}

test.describe.configure({ mode: "serial" });

/** A fresh HOME (no sessions) and a server on it. */
async function freshServer(): Promise<void> {
  await stopServer();
  await fs.rm(HOME, { recursive: true, force: true });
  await fs.mkdir(WS_ROOT, { recursive: true });
  // The repo's package.json is ESM; the fake driver's files are CommonJS.
  await fs.writeFile(path.join(WS_ROOT, "package.json"), '{ "type": "commonjs" }\n');
  await startServer();
}

test.afterAll(async () => {
  await stopServer();
});

type Hooks = { __kaksin: { editorText(): string } };
const editorText = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__kaksin.editorText());
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __speech: { spoken: string[] } }).__speech.spoken.length);
const idOf = (page: Page) => /\/s\/([\w-]+)$/.exec(page.url())?.[1] ?? "";
const row = (page: Page, title: string) => page.locator(".session-row", { has: page.locator(".session-title", { hasText: title }) });

async function newPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(installSpeechMocks, { msPerChar: 8 });
  return page;
}

async function startFrom(page: Page, task: string): Promise<string> {
  await page.goto(BASE);
  await expect(page.locator("#home:visible, #start-screen:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  await expect(page.locator("#start-screen")).toBeVisible();
  await page.locator("#task").fill(task);
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await expect(page).toHaveURL(/\/s\/[\w-]+$/);
  return idOf(page);
}

/** The editor keeps growing (the driver types) over `ms`. */
async function grows(page: Page, ms = 1500): Promise<boolean> {
  const a = (await editorText(page)).length;
  await page.waitForTimeout(ms);
  return (await editorText(page)).length > a;
}

test("two sessions run at once in two tabs, isolated: typing or rewinding in one never holds the other; only the focused tab speaks", async ({ context }) => {
  await freshServer();
  const a = await newPage(context);
  const b = await newPage(context);
  const idA = await startFrom(a, "Session one: FizzBuzz");
  await expect(a.locator("#subtitle")).toContainText("Hi! I'll drive.");
  // The second tab: the sessions home lists the first one, running.
  await b.goto(BASE);
  await expect(b.locator("#home")).toBeVisible();
  await expect(row(b, "Session one: FizzBuzz").locator(".status-badge")).toHaveText("Running");
  const idB = await startFrom(b, "Session two: FizzBuzz again");
  expect(idB).not.toBe(idA);
  await expect(b).toHaveTitle(/^Session two: FizzBuzz again · Running — Kaksin$/);
  await expect(a).toHaveTitle(/^Session one: FizzBuzz · Running — Kaksin$/);
  await expect(b.locator("#fh-marker")).toHaveAttribute("data-marker", "typing", { timeout: 20_000 });
  await expect(a.locator("#fh-marker")).toHaveAttribute("data-marker", "typing", { timeout: 20_000 });

  // Typing in A's ask box pauses A only.
  await a.locator("#ask-input").fill("wait");
  await expect(a.locator("#player-status")).toHaveText("Paused");
  expect(await grows(a)).toBe(false);
  expect(await grows(b)).toBe(true);
  await a.locator("#ask-input").fill("");
  await expect.poll(() => grows(a)).toBe(true);

  // Rewinding B holds B only.
  await b.locator("#ask-input").focus();
  await b.keyboard.press("Alt+Space");
  await b.keyboard.press("Alt+ArrowLeft");
  await expect(b.locator("#behind-chip")).toBeVisible();
  const behind = (await b.evaluate(() => (window as unknown as { __kaksin: { view(): { live: number } } }).__kaksin.view().live)) as number;
  expect(await grows(a)).toBe(true);
  await b.keyboard.press("Alt+KeyL");
  await expect(b.locator("#behind-chip")).toBeHidden();
  await expect(b.locator("#player-status")).not.toHaveText("Paused");
  expect(behind).toBeGreaterThan(0);

  // B loses focus: it stops speaking (subtitles only); A keeps its voice.
  await b.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event("blur"));
  });
  const [a0, b0] = [await spoken(a), await spoken(b)];
  await expect(a.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 30_000 });
  await expect(b.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 30_000 });
  expect(await spoken(a)).toBeGreaterThan(a0);
  expect(await spoken(b)).toBe(b0);

  // A is answered and finishes; B keeps waiting for its navigator.
  await a.locator("#ask-input").fill("yes please");
  await a.locator("#ask-input").press("Enter");
  await expect(a.locator("#player-status")).toHaveText("1× · Idle", { timeout: 45_000 });
  await expect(b).toHaveTitle(/^● Session two: FizzBuzz again · Waiting for you — Kaksin$/);
  expect(await fs.readFile(path.join(WS_ROOT, (await a.locator("#workspace-path").getAttribute("title"))!.split("/").pop()!, "fizzbuzz.js"), "utf8")).toContain("require.main === module");

  // The sessions home lists both, newest activity first, with their status.
  await a.goto(BASE);
  await expect(a.locator("#home")).toBeVisible();
  await expect(row(a, "Session one: FizzBuzz").locator(".status-badge")).toHaveText("Idle");
  await expect(row(a, "Session two: FizzBuzz again").locator(".status-badge")).toHaveText("Waiting for you");
  await expect(row(a, "Session one").locator(".session-ws")).toContainText("~/");
  await expect(row(a, "Session one").locator(".session-backend")).toContainText("Scripted demo · fake-driver");

  // Rename (inline).
  await row(a, "Session one: FizzBuzz").locator(".s-rename").click();
  await a.locator(".session-title-input").fill("FizzBuzz kata");
  await a.locator(".session-title-input").press("Enter");
  await expect(row(a, "FizzBuzz kata")).toHaveCount(1);
  await expect(row(b, "FizzBuzz kata")).toHaveCount(0);
  await b.goto(BASE);
  await expect(row(b, "FizzBuzz kata")).toHaveCount(1);
  await a.setViewportSize({ width: 1100, height: 720 });
  await a.locator("#home .home-card").screenshot({ path: path.join(SHOTS, "10-sessions-home.png") });
  await a.close();
  await b.close();
});

test("a server restart: both sessions still listed (Ended) and resumable — transcript, files and the conversation continue", async ({ context }) => {
  await stopServer();
  const files = await fs.readdir(path.join(HOME, ".kaksin", "sessions"));
  expect(files.filter((f) => f.endsWith(".json")).length).toBe(2);
  expect((await fs.stat(path.join(HOME, ".kaksin", "sessions"))).mode & 0o777).toBe(0o700);
  for (const f of files) expect((await fs.stat(path.join(HOME, ".kaksin", "sessions", f))).mode & 0o777).toBe(0o600);
  await startServer();

  const page = await newPage(context);
  await page.goto(BASE);
  await expect(page.locator("#home")).toBeVisible();
  await expect(row(page, "FizzBuzz kata").locator(".status-badge")).toHaveText("Ended");
  await expect(row(page, "Session two: FizzBuzz again").locator(".status-badge")).toHaveText("Ended");

  await row(page, "FizzBuzz kata").locator(".s-resume").click();
  await expect(page).toHaveURL(/\/s\/[\w-]+$/);
  await expect(page).toHaveTitle(/^FizzBuzz kata · Ended — Kaksin$/);
  await expect(page.locator("#resumed-note")).toHaveText("Resumed — earlier history is in Chat");
  // Its file comes back in the editor (the others in the file explorer); the timeline starts empty.
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  await expect.poll(() => editorText(page)).toContain("require.main === module");
  await page.keyboard.press("ControlOrMeta+KeyP");
  await expect(page.locator('.fx-row[data-kind="file"][data-path="fizzbuzz.js"]').first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("#resumed-note").click();
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "chat");
  await expect(page.locator("#transcript")).toContainText("Hi! I'll drive.");
  await expect(page.locator("#transcript")).toContainText("yes please");
  // Speaking to it resumes its backend: the conversation continues.
  await page.locator("#ask-input").fill("what was the task?");
  await page.locator("#ask-input").press("Enter");
  await expect(page.locator(".msg.agent", { hasText: "You said: what was the task?" })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#transcript")).toContainText("Resumed with fake-driver");
  await expect(page).toHaveTitle(/^FizzBuzz kata · (Idle|Running) — Kaksin$/);

  // The Sessions menu in the header lists the other session.
  await page.locator("#sessions-btn").click();
  await expect(page.locator(".switch-session.current")).toContainText("FizzBuzz kata (this one)");
  await page.locator(".switch-session:not(.current)", { hasText: "Session two" }).click();
  await expect(page).toHaveTitle(/^Session two: FizzBuzz again · Ended — Kaksin$/);
  await expect(page.locator("#transcript")).toContainText("Should I add a little runner");

  // Delete (with a confirmation); the workspace stays on disk.
  const ws2 = (await page.locator("#workspace-path").getAttribute("title"))!;
  await page.locator("#sessions-btn").click();
  await page.locator("#all-sessions").click();
  await expect(page.locator("#home")).toBeVisible();
  await row(page, "Session two").locator(".s-delete").click();
  await expect(row(page, "Session two").locator(".session-confirm-text")).toContainText("Its workspace files stay");
  await row(page, "Session two").locator(".s-confirm-delete").click();
  await expect(row(page, "Session two")).toHaveCount(0);
  await expect(row(page, "FizzBuzz kata")).toHaveCount(1);
  expect((await fs.stat(ws2)).isDirectory()).toBe(true);
  expect((await fs.readdir(path.join(HOME, ".kaksin", "sessions"))).filter((f) => f.endsWith(".json")).length).toBe(1);

  // A deleted session's page lands on the home.
  await page.goto(`${BASE}/s/20260101-000000-deadbeef`);
  await expect(page.locator("#home")).toBeVisible();
  await expect(page).toHaveURL(`${BASE}/`);
});

// ---- design boards: per workspace folder, kept by Kaksin, surviving a restart (AT-1, AT-2, AT-3) ----

async function startIn(page: Page, task: string, folder: string): Promise<string> {
  await page.goto(BASE);
  await expect(page.locator("#home:visible, #start-screen:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  await expect(page.locator("#start-screen")).toBeVisible();
  await page.locator("#task").fill(task);
  await page.locator("#workspace-input").fill(folder);
  await page.locator("#start-btn").click();
  await expect(page).toHaveURL(/\/s\/[\w-]+$/);
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 40_000 });
  return idOf(page);
}

const boardNames = (page: Page) => page.locator("#bd-list .bd-row").evaluateAll((rows) => rows.map((r) => `${(r as HTMLElement).dataset.name}:${(r as HTMLElement).dataset.type}`));
async function boardsPane(page: Page) {
  if (!(await page.locator("#pane-boards").isVisible())) await page.locator('.rail-btn[data-pane="boards"]').click();
}
async function newBoard(page: Page, name: string, type: "notes" | "sketch") {
  await boardsPane(page);
  await page.getByTestId("pp-board-new").click();
  await page.locator(`[data-board-type="${type}"]`).click();
  await page.locator("#bd-name").fill(name);
  await page.locator("#bd-create").click();
  await expect(page.locator(`#bd-list .bd-row[data-name="${name}"]`)).toBeVisible();
}
async function listing(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string, rel: string) {
    for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      out.push(`${rel}${e.name}`);
      if (e.isDirectory()) await walk(path.join(d, e.name), `${rel}${e.name}/`);
    }
  }
  await walk(dir, "");
  return out.sort();
}

test("AT-1/AT-2/AT-3: boards belong to the workspace folder (shared by its sessions, not another folder's), stay out of the repo, and survive a restart; rename and delete too", async ({ context }) => {
  await freshServer();
  const folderA = path.join(HOME, "proj-a");
  const folderB = path.join(HOME, "proj-b");
  for (const f of [folderA, folderB]) {
    await fs.mkdir(f, { recursive: true });
    await fs.writeFile(path.join(f, "package.json"), '{ "type": "commonjs" }\n');
  }
  const one = await newPage(context);
  const id1 = await startIn(one, "Boards one", folderA);
  await one.locator("#ask-input").fill("no runner");
  await one.locator("#ask-input").press("Enter");
  await expect(one.locator("#player-status")).toHaveText("1× · Idle", { timeout: 40_000 });
  const before = await listing(folderA);
  await newBoard(one, "plan", "notes");
  await newBoard(one, "login", "sketch");
  expect(await boardNames(one)).toEqual(["login:sketch", "plan:notes"]);
  // Kept under the config dir, nothing new in the workspace.
  const stored = await listing(path.join(HOME, ".kaksin", "boards"));
  expect(stored.filter((f) => f.endsWith(".json") && !f.endsWith("workspace.json")).length).toBe(2);
  expect(await listing(folderA)).toEqual(before);

  // Another session on folder A sees them; one on folder B sees none.
  const two = await newPage(context);
  await startIn(two, "Boards two", folderA);
  await boardsPane(two);
  await expect.poll(() => boardNames(two)).toEqual(["login:sketch", "plan:notes"]);
  const three = await newPage(context);
  await startIn(three, "Boards three", folderB);
  await boardsPane(three);
  await expect(three.locator("#bd-list .bd-row")).toHaveCount(0);
  await expect(three.locator("#bd-list")).toContainText("No boards yet");
  await two.close();
  await three.close();

  // A restart: still there, each opens with its view.
  await stopServer();
  await startServer();
  await one.goto(`${BASE}/s/${id1}`);
  await boardsPane(one);
  await expect.poll(() => boardNames(one), { timeout: 20_000 }).toEqual(["login:sketch", "plan:notes"]);
  await one.locator('#bd-list .bd-row[data-name="plan"] .bd-open').click();
  await expect(one.getByTestId("pp-notes-preview")).toBeVisible();
  await one.locator('#bd-list .bd-row[data-name="login"] .bd-open').click();
  await expect(one.locator("#sketch-host canvas.interactive")).toBeVisible({ timeout: 20_000 });

  // Rename and delete: gone after a restart too.
  one.once("dialog", (d) => void d.accept("roadmap"));
  await one.locator('#bd-list .bd-row[data-name="plan"] .bd-rename').click();
  await expect.poll(() => boardNames(one)).toEqual(["login:sketch", "roadmap:notes"]);
  one.once("dialog", (d) => void d.accept());
  await one.locator('#bd-list .bd-row[data-name="roadmap"] .bd-delete').click();
  await expect.poll(() => boardNames(one)).toEqual(["login:sketch"]);
  await stopServer();
  await startServer();
  await one.goto(`${BASE}/s/${id1}`);
  await boardsPane(one);
  await expect.poll(() => boardNames(one), { timeout: 20_000 }).toEqual(["login:sketch"]);
});
