/**
 * Design boards (Notes and Sketch) with the fake driver: the Boards pane, the agent's board
 * tools (typing notes, drawing, editing by id, reading, pointing, exporting), timeline and
 * rewind, Follow file, the wheel and selection chips. Each test is mapped to the acceptance
 * tests (AT-n) of the design-boards feature.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { E2E_TOKEN, resetSettings } from "./settings";

const WS_ROOT = path.resolve(".test-workspaces/e2e");
const status = (page: Page) => page.locator("#player-status");
const ask = (page: Page) => page.locator("#ask-input");
const boardRow = (page: Page, name: string) => page.locator(`#bd-list .bd-row[data-name="${name}"]`);

test.beforeEach(async ({ request }) => {
  await resetSettings(request);
});
test.describe.configure({ mode: "serial" });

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

async function idleSession(page: Page, name: string): Promise<string> {
  const ws = path.join(WS_ROOT, `${name}-${Date.now()}`);
  await fs.mkdir(ws, { recursive: true });
  await fs.writeFile(path.join(ws, "package.json"), '{ "type": "commonjs" }\n');
  await page.addInitScript(installSpeechMocks, { msPerChar: 8 });
  await page.goto("/");
  await expect(page.locator("#home:visible, #start-screen:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  await page.locator("#task").fill("Build FizzBuzz in JavaScript and run it");
  await page.locator("#speed").evaluate((el) => {
    (el as HTMLInputElement).value = "80";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#workspace-input").fill(ws);
  await page.locator("#start-btn").click();
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 40_000 });
  await send(page, "no runner, thanks");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  return ws;
}

async function send(page: Page, text: string) {
  await ask(page).fill(text);
  await ask(page).press("Enter");
}

async function openBoards(page: Page) {
  if (!(await page.locator("#pane-boards").isVisible())) await page.locator('.rail-btn[data-pane="boards"]').click();
  await expect(page.locator("#pane-boards")).toBeVisible();
}

async function createBoard(page: Page, name: string, type: "notes" | "sketch") {
  await openBoards(page);
  await page.getByTestId("pp-board-new").click();
  await page.locator(`[data-board-type="${type}"]`).click();
  await page.locator("#bd-name").fill(name);
  await page.locator("#bd-create").click();
  await expect(boardRow(page, name)).toBeVisible();
}

const sessionId = (page: Page) => decodeURIComponent(new URL(page.url()).pathname.split("/").pop()!);
async function boardsApi(page: Page, name?: string) {
  const res = await page.request.get(`/api/sessions/${encodeURIComponent(sessionId(page))}/boards${name ? `/${encodeURIComponent(name)}` : ""}`, { headers: { "x-kaksin-token": E2E_TOKEN } });
  return res.json();
}

// AT-1 (create, list, open; nothing in the workspace) and AT-3 (rename, delete).
test("AT-1/AT-3: I create a Notes and a Sketch board, open them, rename and delete one; the workspace gets nothing", async ({ page }) => {
  const ws = await idleSession(page, "boards-list");
  const before = await listing(ws);
  await createBoard(page, "plan", "notes");
  await expect(page.locator("#fh-path")).toHaveText("board:plan");
  await expect(page.getByTestId("pp-board-kind")).toHaveText("Notes board");
  await createBoard(page, "login", "sketch");
  await expect(page.locator("#fh-path")).toHaveText("board:login");
  await expect(page.getByTestId("pp-board-kind")).toHaveText("Sketch board");
  await expect(page.locator("#bd-list .bd-row")).toHaveCount(2);
  await expect(boardRow(page, "plan")).toHaveAttribute("data-type", "notes");
  await expect(boardRow(page, "login")).toHaveAttribute("data-type", "sketch");
  await expect(boardRow(page, "login")).toHaveAttribute("aria-current", "true");
  await boardRow(page, "plan").locator(".bd-open").click();
  await expect(page.locator("#fh-path")).toHaveText("board:plan");
  expect((await boardsApi(page)).map((b: { name: string }) => b.name)).toEqual(["login", "plan"]);

  page.once("dialog", (d) => void d.accept("roadmap"));
  await boardRow(page, "plan").locator(".bd-rename").click();
  await expect(boardRow(page, "roadmap")).toBeVisible();
  await expect(boardRow(page, "plan")).toHaveCount(0);
  await expect(page.locator("#fh-path")).toHaveText("board:roadmap");
  page.once("dialog", (d) => void d.accept());
  await boardRow(page, "roadmap").locator(".bd-delete").click();
  await expect(boardRow(page, "roadmap")).toHaveCount(0);
  await expect(page.locator("#fh-path")).not.toHaveText("board:roadmap");
  expect((await boardsApi(page)).map((b: { name: string }) => b.name)).toEqual(["login"]);
  expect(await listing(ws)).toEqual(before);
});

// US-2 (the Notes view): Markdown with a live preview; Mermaid renders as a diagram.
test("a Notes board: I write Markdown while the agent is idle; the preview shows the list and the Mermaid diagram", async ({ page }) => {
  const ws = await idleSession(page, "boards-notes");
  const before = await listing(ws);
  await createBoard(page, "plan", "notes");
  await expect(page.getByTestId("pp-notes-preview")).toBeVisible();
  await page.locator("#editor .cm-content").click();
  await page.keyboard.insertText("# Login plan\n\n- Email field\n- Password field\n\n```mermaid\nflowchart TD\n  A[Login] --> B[Home]\n```\n");
  const preview = page.getByTestId("pp-notes-preview");
  await expect(preview.locator("li")).toHaveText(["Email field", "Password field"]);
  await expect(preview.locator(".mermaid-block svg")).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => (await boardsApi(page, "plan")).content, { timeout: 10_000 }).toContain("- Password field");
  // My edit is a chapter of mine.
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await expect(page.locator("#changes-list")).toContainText("You edited board:plan");
  expect(await listing(ws)).toEqual(before);
});

type Hooks = { __kaksin: { editorText(): string } };
const editorText = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__kaksin.editorText());

// AT-4: the agent types a plan into a Notes board at human pace, with marks and a live preview; Follow file brings it forward.
test("AT-4: the agent types a plan into a Notes board gradually; it comes forward, with marks, and the preview renders the list and the diagram", async ({ page }) => {
  const ws = await idleSession(page, "boards-at4");
  const before = await listing(ws);
  await createBoard(page, "plan", "notes");
  // Back to following the driver (opening the board turned it off): its file shows again.
  await page.locator("#follow-btn").click();
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  await send(page, "write the plan on board plan");
  await expect(page.locator("#fh-path")).toHaveText("board:plan", { timeout: 20_000 });
  const samples: number[] = [];
  let marks = false;
  for (let i = 0; i < 60 && samples.length < 12; i++) {
    const len = (await editorText(page)).length;
    if (len > 0 && len !== samples.at(-1)) samples.push(len);
    if (!marks) marks = (await page.locator(".pp-gutter-mark").count()) > 0;
    await page.waitForTimeout(120);
  }
  expect(samples.length).toBeGreaterThanOrEqual(3);
  expect(samples.every((n, i) => i === 0 || n > samples[i - 1]!)).toBe(true);
  expect(marks).toBe(true);
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  const preview = page.getByTestId("pp-notes-preview");
  await expect(preview.locator("li")).toHaveText(["Email field", "Password field", "Sign in button"]);
  await expect(preview.locator(".mermaid-block svg")).toBeVisible({ timeout: 20_000 });
  expect((await boardsApi(page, "plan")).content).toContain("flowchart TD");
  expect(await listing(ws)).toEqual(before);
});

type SketchHooks = { __kaksin: { sketchElements(): Array<{ id: string; type: string; text?: string; containerId?: string | null; x: number; y: number; width: number; height: number }>; sketchLoaded(): boolean } };
const sketchElements = (page: Page) => page.evaluate(() => (window as unknown as SketchHooks).__kaksin.sketchElements());

/** Draws a rectangle (Excalidraw's R tool) and types `label` into it. */
async function drawLabelledBox(page: Page, label: string, at = { x: 300, y: 250 }) {
  const canvas = page.locator("#sketch-host canvas.interactive");
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  const box = (await canvas.boundingBox())!;
  await page.keyboard.press("Escape");
  await canvas.click({ position: { x: box.width - 120, y: box.height - 160 } });
  await page.keyboard.press("r");
  await page.mouse.move(box.x + at.x, box.y + at.y);
  await page.mouse.down();
  await page.mouse.move(box.x + at.x + 160, box.y + at.y + 70, { steps: 8 });
  await page.mouse.up();
  // Enter on a selected shape edits its label.
  await page.keyboard.press("Enter");
  await page.keyboard.type(label);
  await page.keyboard.press("Escape");
}

// AT-6 (I draw; it persists in Excalidraw format) and AT-7 (Excalidraw loads only with a Sketch board).
test("AT-6/AT-7: Excalidraw loads only when a Sketch board opens; I draw a labelled box and it's there after a reload", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await idleSession(page, "boards-sketch");
  await page.waitForTimeout(500);
  const codeOnly = requests.length;
  expect(requests.some((u) => /sketchIsland|excalidraw/i.test(u))).toBe(false);
  expect(await page.evaluate(() => (window as unknown as SketchHooks).__kaksin.sketchLoaded())).toBe(false);
  await createBoard(page, "login", "sketch");
  await expect.poll(() => requests.slice(codeOnly).some((u) => /sketchIsland/.test(u)), { timeout: 20_000 }).toBe(true);
  await drawLabelledBox(page, "Sign in");
  await expect.poll(async () => JSON.parse((await boardsApi(page, "login")).content).elements.some((e: { type: string; text?: string }) => e.type === "text" && e.text === "Sign in"), { timeout: 15_000 }).toBe(true);
  // Nothing came from outside this server (Excalidraw's fonts included).
  expect(requests.filter((u) => !u.startsWith("http://localhost:4318/") && !u.startsWith("data:") && !u.startsWith("blob:"))).toEqual([]);
  await page.reload();
  await openBoards(page);
  await boardRow(page, "login").locator(".bd-open").click();
  await expect.poll(async () => (await sketchElements(page)).map((e) => e.type).sort(), { timeout: 20_000 }).toEqual(["rectangle", "text"]);
  expect((await sketchElements(page)).find((e) => e.type === "text")!.text).toBe("Sign in");
  const scene = JSON.parse((await boardsApi(page, "login")).content);
  expect(scene.type).toBe("excalidraw");
});
