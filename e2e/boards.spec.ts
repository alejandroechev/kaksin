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
const SHOTS = path.resolve("docs/screenshots");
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

/** Sends a message and waits for the driver's turn to start and end. */
async function turn(page: Page, text: string, timeout = 60_000) {
  await send(page, text);
  await expect(status(page)).not.toHaveText("1× · Idle", { timeout: 10_000 });
  await expect(status(page)).toHaveText("1× · Idle", { timeout });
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
  await page.locator('.rail-btn[data-pane="boards"]').click();
  await page.screenshot({ path: path.join(SHOTS, "29-notes-board.png") });
});

type SketchHooks = { __kaksin: { sketchElements(): Array<{ id: string; type: string; text?: string; containerId?: string | null; x: number; y: number; width: number; height: number; groupIds?: string[] }>; sketchLoaded(): boolean } };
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

type Sample = { t: number; count: number; saying: boolean; ids: string[]; arrowsOk: boolean };
/** Samples the canvas every 100 ms (in the page) until the driver is idle again. */
async function sampleDrawing(page: Page, maxMs = 60_000): Promise<Sample[]> {
  return page.evaluate(async (maxMs) => {
    const hooks = (window as unknown as { __kaksin: { sketchElements(): Array<{ id: string; type: string; startBinding?: { elementId: string } | null; endBinding?: { elementId: string } | null }>; status(): string } }).__kaksin;
    const out: Array<{ t: number; count: number; saying: boolean; ids: string[]; arrowsOk: boolean }> = [];
    const start = performance.now();
    let idleSince = 0;
    while (performance.now() - start < maxMs) {
      const els = hooks.sketchElements();
      const ids = new Set(els.map((e) => e.id));
      const arrowsOk = els.filter((e) => e.type === "arrow").every((a) => (!a.startBinding || ids.has(a.startBinding.elementId)) && (!a.endBinding || ids.has(a.endBinding.elementId)));
      const card = document.getElementById("say-card")!;
      out.push({ t: performance.now() - start, count: els.filter((e) => e.type !== "text").length, saying: !card.hidden && card.dataset.role === "agent", ids: [...ids], arrowsOk });
      if (hooks.status() === "idle" && out.length > 5) {
        idleSince ||= performance.now();
        if (performance.now() - idleSince > 1200) break;
      } else idleSince = 0;
      await new Promise((r) => setTimeout(r, 100));
    }
    return out;
  }, maxMs);
}

// AT-8: Mermaid drawn element by element, narrated first; a chapter in Changes.
test("AT-8: the agent draws a Mermaid flow element by element after narrating it; arrows after their ends; a chapter", async ({ page }) => {
  await idleSession(page, "boards-at8");
  await createBoard(page, "flow", "sketch");
  await expect(page.locator("#sketch-host canvas.interactive")).toBeVisible({ timeout: 20_000 });
  await send(page, "draw the login flow on board flow");
  const samples = await sampleDrawing(page);
  const counts = [...new Set(samples.map((s) => s.count))];
  expect(counts.filter((c) => c > 0).length).toBeGreaterThanOrEqual(4);
  expect(counts.every((c, i) => i === 0 || c > counts[i - 1]!)).toBe(true);
  const firstSaying = samples.findIndex((s) => s.saying);
  const firstElement = samples.findIndex((s) => s.count > 0);
  expect(firstSaying).toBeGreaterThanOrEqual(0);
  expect(firstElement).toBeGreaterThan(firstSaying);
  expect(samples.every((s) => s.arrowsOk)).toBe(true);
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await expect(page.locator("#changes-list")).toContainText("Draw the login flow");
  expect((await sketchElements(page)).filter((e) => e.type === "arrow").length).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: path.join(SHOTS, "31-sketch-flow.png") });
});

// AT-9: the wireframe kit (the "reads as a form" judgement is a human's).
test("AT-9: the agent sketches a login screen with the wireframe kit: labelled components, each a group of plain shapes, none overlapping", async ({ page }) => {
  await idleSession(page, "boards-at9");
  await createBoard(page, "login", "sketch");
  await turn(page, "sketch a login screen on board login");
  await expect.poll(async () => (await sketchElements(page)).filter((e) => e.type === "text").map((e) => e.text), { timeout: 20_000 }).toEqual(expect.arrayContaining(["Email", "Password", "Remember me", "Sign in"]));
  const els = (await sketchElements(page)) as Array<{ id: string; type: string; groupIds?: string[]; x: number; y: number; width: number; height: number }>;
  expect(new Set(els.map((e) => e.type))).toEqual(new Set(["rectangle", "text"]));
  const groups = new Map<string, typeof els>();
  for (const e of els) {
    expect(e.groupIds?.length).toBe(1);
    groups.set(e.groupIds![0]!, [...(groups.get(e.groupIds![0]!) ?? []), e]);
  }
  expect(groups.size).toBe(5);
  const boxes = [...groups.values()].map((g) => ({ x1: Math.min(...g.map((e) => e.x)), y1: Math.min(...g.map((e) => e.y)), x2: Math.max(...g.map((e) => e.x + e.width)), y2: Math.max(...g.map((e) => e.y + e.height)) }));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i]!;
    const b = boxes[j]!;
    expect(a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2).toBe(false);
  }
  // The whole wireframe in view (Excalidraw's zoom to fit, Shift+1).
  const canvasBox = (await page.locator("#sketch-host canvas.interactive").boundingBox())!;
  await page.mouse.click(canvasBox.x + canvasBox.width - 60, canvasBox.y + canvasBox.height - 120);
  await page.keyboard.press("Shift+Digit1");
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SHOTS, "30-sketch-wireframe.png") });
});

// AT-10: pause and speed apply to drawing.
test("AT-10: nothing is drawn while paused; drawing at 2× takes clearly less time than at 1×", async ({ page }) => {
  await idleSession(page, "boards-at10");
  await createBoard(page, "s", "sketch");
  const ten = "1 2 3 4 5 6 7 8 9 10";
  await send(page, `draw boxes ${ten} on board s`);
  await expect.poll(async () => (await sketchElements(page)).filter((e) => e.type === "rectangle").length, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
  await page.locator("#pp-play").click();
  await expect(page.locator("#pp-play")).toHaveAttribute("aria-label", "Play");
  await page.waitForTimeout(400);
  const held: number[] = [];
  for (let i = 0; i < 10; i++) {
    held.push((await sketchElements(page)).length);
    await page.waitForTimeout(200);
  }
  expect(new Set(held).size).toBe(1);
  await page.locator("#pp-play").click();
  await expect.poll(async () => (await sketchElements(page)).filter((e) => e.type === "rectangle").length, { timeout: 60_000 }).toBe(10);
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 60_000 });
  const timed = async (board: string) => {
    await send(page, `draw boxes ${ten} on board ${board}`);
    const samples = await sampleDrawing(page);
    // From the first box to the tenth (the view may still show the board before for a moment).
    const first = samples.findIndex((s) => s.count === 1);
    const last = samples.findIndex((s, i) => i > first && s.count === 10);
    return samples[last]!.t - samples[first]!.t;
  };
  await createBoard(page, "one", "sketch");
  const one = await timed("one");
  await page.locator("#pp-faster").click();
  await page.locator("#pp-faster").click();
  await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-speed")).toHaveText("2×");
  await createBoard(page, "two", "sketch");
  const two = await timed("two");
  expect(two).toBeLessThanOrEqual(one * 0.7);
});

const fakeLog = async (page: Page) => (await (await page.request.get("/api/fake/log")).json()) as { received: string[]; log: string[] };

// AT-11: the agent changes elements by id (paced and narrated); an unknown id changes nothing.
test("AT-11: the agent resizes, relabels and erases by id, each narrated; an unknown id is an error and changes nothing", async ({ page }) => {
  await idleSession(page, "boards-at11");
  await createBoard(page, "ui", "sketch");
  await turn(page, "draw a sidebar and a button on board ui");
  await send(page, "make the sidebar narrower on board ui");
  // The relabel is typed: "Save" appears a few letters at a time.
  await expect.poll(async () => (await sketchElements(page)).find((e) => e.containerId === "btn")?.text, { timeout: 30_000 }).toBe("Save");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 60_000 });
  await turn(page, "erase the third box on board ui");
  const scene = JSON.parse((await boardsApi(page, "ui")).content) as { elements: Array<{ id: string; width: number; isDeleted?: boolean; containerId?: string; text?: string }> };
  const live = scene.elements.filter((e) => !e.isDeleted);
  expect(live.find((e) => e.id === "sidebar")!.width).toBe(200);
  expect(live.find((e) => e.containerId === "btn")!.text).toBe("Save");
  expect(live.some((e) => e.id === "third")).toBe(false);
  expect((await sketchElements(page)).some((e) => e.id === "third")).toBe(false);
  // Each change was narrated.
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator("#transcript")).toContainText("Making the sidebar narrower and renaming the button to Save.");
  await expect(page.locator("#transcript")).toContainText("Erasing the extra box.");
  const before = (await boardsApi(page, "ui")).content;
  await send(page, "change a missing element on board ui");
  await expect.poll(async () => (await fakeLog(page)).received.some((r) => r.startsWith('ERROR: no element with id "no-such-element"')), { timeout: 30_000 }).toBe(true);
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 60_000 });
  expect((await boardsApi(page, "ui")).content).toBe(before);
});

// AT-12: read_board — text everywhere, a PNG (rendered by the page) for Copilot. The adapters' part (only Copilot's
// result carries the image) is covered by tests/copilotAgent.test.ts and tests/claudeAgent.test.ts.
test("AT-12: read_board gives a sketch as text (ids, labels, positions, sizes, the labelled connection) and a real PNG; a note as its Markdown", async ({ page }) => {
  await idleSession(page, "boards-at12");
  await createBoard(page, "pair", "sketch");
  await turn(page, "draw joined boxes A B on board pair");
  await turn(page, "read board pair");
  /** What read_board returned last: its text and the image line after it. */
  const lastRead = (received: string[]) => {
    const at = received.findLastIndex((r) => r.startsWith("IMAGE ") || r === "NO IMAGE");
    return { text: received[at - 1]!, image: received[at]! };
  };
  const { text, image } = lastRead((await fakeLog(page)).received);
  expect(text).toMatch(/- box-a: rectangle "A" at \(-?\d+, -?\d+\) size \d+×\d+/);
  expect(text).toMatch(/- box-b: rectangle "B" at \(-?\d+, -?\d+\) size \d+×\d+/);
  expect(text).toMatch(/- box-a-to-box-b-[a-z0-9]{6}: A → B \(next\) — from box-a to box-b/);
  expect(image).toMatch(/^IMAGE image\/png iVBORw0KGgo/);
  expect(image.length).toBeGreaterThan(200);
  // A note reads as its Markdown.
  await createBoard(page, "plan", "notes");
  await turn(page, "write the plan on board plan");
  await turn(page, "read board plan");
  const after = lastRead((await fakeLog(page)).received);
  expect(after.text).toBe((await boardsApi(page, "plan")).content);
  expect(after.image).toBe("NO IMAGE");
});

const editRow = (page: Page, title: string) => page.locator("#changes-list .edit-row").filter({ hasText: title });

// AT-13: rewinding shows a board as it was (Sketch and Notes), live shows it now.
test("AT-13: rewinding to a board chapter's start shows the board as it was; going live shows it now", async ({ page }) => {
  await idleSession(page, "boards-at13");
  await createBoard(page, "s", "sketch");
  await createBoard(page, "n", "notes");
  await page.locator("#follow-btn").click();
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "true");
  await turn(page, "draw boxes A B C on board s");
  await turn(page, "draw boxes D E F on board s");
  await turn(page, "write the plan on board n");
  await turn(page, "rewrite the plan on board n");
  await page.locator('.rail-btn[data-pane="changes"]').click();
  const shapes = async () => (await sketchElements(page)).filter((e) => e.type === "rectangle").length;
  // The sketch's second chapter, from its start: 3 elements.
  await editRow(page, "Boxes D E F").click();
  await expect(page.locator("#behind-chip")).toBeVisible();
  await expect(page.locator("#fh-path")).toHaveText("board:s");
  await expect.poll(shapes, { timeout: 15_000 }).toBe(3);
  // The note's second chapter, from its start: version 1.
  await editRow(page, "Plan, version two").click();
  await expect(page.locator("#fh-path")).toHaveText("board:n");
  await expect.poll(() => editorText(page)).toContain("# Login plan\n");
  expect(await editorText(page)).not.toContain("v2");
  await expect(page.getByTestId("pp-notes-preview").locator("li")).toHaveCount(3);
  // Live: the latest of each.
  await page.locator("#behind-chip").click();
  await expect(page.locator("#behind-chip")).toBeHidden();
  await expect.poll(() => editorText(page)).toContain("# Login plan v2");
  await openBoards(page);
  await boardRow(page, "s").locator(".bd-open").click();
  await expect.poll(shapes, { timeout: 15_000 }).toBe(6);
});

// AT-5: the agent creates a board; every prompt lists the boards; list_boards has a last-change time.
test("AT-5: the agent creates a Sketch board (listed and shown); my next prompt lists it; list_boards returns it with a time", async ({ page }) => {
  await idleSession(page, "boards-at5");
  await openBoards(page);
  await expect(page.locator("#bd-list .bd-row")).toHaveCount(0);
  await turn(page, "create the sketch board checkout");
  await expect(boardRow(page, "checkout")).toHaveAttribute("data-type", "sketch");
  await expect(page.locator("#fh-path")).toHaveText("board:checkout");
  await expect(page.getByTestId("pp-sketch")).toBeVisible();
  await turn(page, "list the boards");
  const got = (await fakeLog(page)).received;
  const prompt = got.findLast((r) => r.startsWith('The navigator says: "list the boards"'))!;
  expect(prompt).toContain("[Boards] checkout (sketch, changed");
  expect(got.find((r) => r.startsWith("1 board:"))).toMatch(/^1 board:\n- checkout \(sketch, changed [^,]+, \d{4}-\d{2}-\d{2}T[\d:.]+Z\)$/);
});

/** Where a scene point is on screen (the canvas's current scroll and zoom). */
async function sceneToScreen(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ x, y }) => {
      const hooks = (window as unknown as { __kaksin: { sketchViewport(): { x: number; y: number; width: number; height: number } } }).__kaksin;
      const vp = hooks.sketchViewport();
      const box = document.querySelector("#sketch-host canvas.interactive")!.getBoundingClientRect();
      const zoom = box.width / vp.width;
      return { x: box.left + (x - vp.x) * zoom, y: box.top + (y - vp.y) * zoom };
    },
    { x, y },
  );
}

// AT-15: drawing while the agent drives takes the wheel; handing back tells the agent what I changed.
test("AT-15: drawing on a sketch while the agent works takes the wheel; the hand back describes the added and moved elements and my note", async ({ page }) => {
  await idleSession(page, "boards-at15");
  await createBoard(page, "s", "sketch");
  await turn(page, "draw boxes Header on board s");
  await expect.poll(async () => (await sketchElements(page)).some((e) => e.id === "box-header")).toBe(true);
  await send(page, "think slowly about it");
  await expect(page.locator("#tc-title")).toBeVisible({ timeout: 10_000 });
  await drawLabelledBox(page, "Search", { x: 520, y: 120 });
  await expect(status(page)).toHaveText("You're driving", { timeout: 10_000 });
  // Move "Header".
  const header = (await sketchElements(page)).find((e) => e.id === "box-header")!;
  const from = await sceneToScreen(page, header.x + header.width / 2, header.y + 8);
  await page.keyboard.press("Escape");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 140, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await sketchElements(page)).find((e) => e.id === "box-header")!.y, { timeout: 10_000 }).toBeGreaterThan(header.y + 60);
  await expect(page.locator("#wheel-saved")).toHaveText("Saved", { timeout: 10_000 });
  await ask(page).fill("add search");
  await page.locator("#wheel-back-btn").click();
  // The held call is answered NOT RUN with what I changed (or, its turn over, the next prompt says it).
  const handback = (r: string) => r.startsWith("NOT RUN: the navigator took the wheel") || r.startsWith("The navigator drove and changed");
  await expect.poll(async () => (await fakeLog(page)).received.find(handback) ?? JSON.stringify((await fakeLog(page)).received.slice(-3)), { timeout: 30_000 }).toContain('added rectangle "Search"');
  const notice = (await fakeLog(page)).received.find(handback)!;
  expect(notice).toMatch(/rectangle "Header" \(box-header\): moved from/);
  expect(notice).toMatch(/Their note: "add search"|Note: add search\./);
});

async function clickElement(page: Page, id: string, modifiers: Array<"Shift"> = []) {
  const el = (await sketchElements(page)).find((e) => e.id === id)!;
  // Its label, in the middle (a transparent shape's inside isn't clickable).
  const at = await sceneToScreen(page, el.x + el.width / 2, el.y + el.height / 2);
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.click(at.x, at.y);
  for (const m of modifiers) await page.keyboard.up(m);
}
const lastPrompt = async (page: Page, words: string) => (await fakeLog(page)).received.findLast((r) => r.startsWith(`The navigator says: "${words}`)) ?? "";

// AT-16: selections on boards travel as chips; a removed chip doesn't.
test("AT-16: selected sketch elements and selected note lines become chips; their ids/labels or lines go with my message; a removed chip doesn't", async ({ page }) => {
  await idleSession(page, "boards-at16");
  await createBoard(page, "login", "sketch");
  await turn(page, "draw boxes Email Password Submit on board login");
  await page.keyboard.press("Escape");
  await clickElement(page, "box-email");
  await clickElement(page, "box-password", ["Shift"]);
  await expect(page.locator(".sel-chip")).toHaveCount(1);
  await expect(page.locator(".sel-chip")).toContainText("2 elements · login");
  await turn(page, "make these wider");
  const p1 = await lastPrompt(page, "make these wider");
  expect(p1).toContain("They selected 2 elements on board:login:");
  expect(p1).toContain('- box-email: rectangle "Email"');
  expect(p1).toContain('- box-password: rectangle "Password"');
  // A chip removed before sending isn't sent.
  await page.keyboard.press("Escape");
  await clickElement(page, "box-submit");
  await expect(page.locator(".sel-chip")).toContainText("1 element · login");
  await page.locator(".sel-chip .chip-x").click();
  await expect(page.locator(".sel-chip")).toHaveCount(0);
  await turn(page, "never mind");
  expect(await lastPrompt(page, "never mind")).not.toContain("box-submit");
  // Lines of a note.
  await createBoard(page, "n", "notes");
  await turn(page, "write the plan on board n");
  await page.locator('.rail-btn[data-pane="boards"]').click();
  await page.locator('.rail-btn[data-pane="boards"]').click();
  const l3 = (await page.locator("#editor .cm-line").nth(2).boundingBox())!;
  const l4 = (await page.locator("#editor .cm-line").nth(3).locator("span, :scope").last().boundingBox())!;
  await page.mouse.click(l3.x + 1, l3.y + l3.height / 2);
  await page.keyboard.down("Shift");
  await page.mouse.click(l4.x + l4.width - 1, l4.y + l4.height / 2);
  await page.keyboard.up("Shift");
  await expect(page.locator(".sel-chip")).toContainText("board:n:3–4");
  await turn(page, "shorten");
  const p2 = await lastPrompt(page, "shorten");
  expect(p2).toContain("They selected board:n lines 3–4:");
  expect(p2).toContain("<<<SELECTION board:n:3–4\n- Email field\n-");
});

type ViewHooks = { __kaksin: { sketchViewport(): { x: number; y: number; width: number; height: number }; sketchOutline(): { x: number; y: number; width: number; height: number } | null; view(): { chapters: unknown[] } } };
const inView = (page: Page, ids: string[]) =>
  page.evaluate((ids) => {
    const h = (window as unknown as ViewHooks & SketchHooks).__kaksin;
    const vp = h.sketchViewport();
    return h.sketchElements().filter((e) => ids.includes(e.id)).every((e) => e.x >= vp.x && e.y >= vp.y && e.x + e.width <= vp.x + vp.width && e.y + e.height <= vp.y + vp.height);
  }, ids);
const outline = (page: Page) => page.evaluate(() => (window as unknown as ViewHooks).__kaksin.sketchOutline());

// AT-17: show_board points at elements without changing anything; the outline replays on rewind.
test("AT-17: show_board glides to off-screen elements and outlines them; nothing changes, no chapter; the outline is there again on rewind", async ({ page }) => {
  await idleSession(page, "boards-at17");
  await createBoard(page, "far", "sketch");
  await turn(page, "draw far boxes on board far");
  // Scroll far away from the targets.
  const canvas = page.locator("#sketch-host canvas.interactive");
  await canvas.hover();
  for (let i = 0; i < 8; i++) await page.mouse.wheel(-1500, -1500);
  await expect.poll(() => inView(page, ["far-1", "far-2"])).toBe(false);
  const before = (await boardsApi(page, "far")).content;
  const chapters = (await page.evaluate(() => (window as unknown as ViewHooks).__kaksin.view().chapters.length)) as number;
  await turn(page, "point at the far boxes on board far");
  await expect.poll(() => inView(page, ["far-1", "far-2"]), { timeout: 10_000 }).toBe(true);
  expect(await outline(page)).not.toBeNull();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, "32-show-board.png") });
  expect((await boardsApi(page, "far")).content).toBe(before);
  expect(await page.evaluate(() => (window as unknown as ViewHooks).__kaksin.view().chapters.length)).toBe(chapters);
  // Back before it (no outline), then to it again.
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await editRow(page, "Far boxes").click();
  await expect.poll(() => outline(page)).toBeNull();
  await page.locator('.tl-marker[data-kind="tool"]').last().click();
  await expect.poll(() => outline(page), { timeout: 10_000 }).not.toBeNull();
  await expect.poll(() => inView(page, ["far-1", "far-2"]), { timeout: 10_000 }).toBe(true);
});

async function exportShown(page: Page, format: string) {
  await page.getByTestId("pp-board-export").click();
  await page.locator("#export-format").selectOption(format);
  await page.locator("#export-go").click();
  await expect(page.locator("#banner")).toContainText("Exported board:", { timeout: 20_000 });
  await expect(page.locator("#banner")).toContainText(`.${format}`);
}

// AT-18: export into the repo, by me or by the agent when asked.
test("AT-18: I export a note as .md and a sketch as .excalidraw, .svg and .png into design/; the agent exports when asked; each shows as a file and a change", async ({ page }) => {
  const ws = await idleSession(page, "boards-at18");
  await createBoard(page, "plan", "notes");
  await turn(page, "write the plan on board plan");
  await createBoard(page, "login", "sketch");
  await turn(page, "draw boxes Sign on board login");
  await boardRow(page, "plan").locator(".bd-open").click();
  await expect(page.locator("#fh-path")).toHaveText("board:plan");
  await exportShown(page, "md");
  await boardRow(page, "login").locator(".bd-open").click();
  await expect(page.locator("#fh-path")).toHaveText("board:login");
  for (const f of ["excalidraw", "svg", "png"]) await exportShown(page, f);
  expect(await fs.readFile(path.join(ws, "design/plan.md"), "utf8")).toBe((await boardsApi(page, "plan")).content);
  const exc = JSON.parse(await fs.readFile(path.join(ws, "design/login.excalidraw"), "utf8"));
  expect(exc.type).toBe("excalidraw");
  expect(exc.elements.some((e: { text?: string }) => e.text === "Sign")).toBe(true);
  expect((await fs.readFile(path.join(ws, "design/login.svg"), "utf8")).startsWith("<svg")).toBe(true);
  expect([...(await fs.readFile(path.join(ws, "design/login.png"))).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  // In the explorer and the Changes pane.
  await page.locator('.rail-btn[data-pane="files"]').click();
  await page.locator("#fx-search").fill("design/");
  for (const f of ["plan.md", "login.excalidraw", "login.svg", "login.png"]) await expect(page.locator(`.fx-row[data-path="design/${f}"]`)).toBeVisible();
  await page.locator('.rail-btn[data-pane="changes"]').click();
  for (const f of ["plan.md", "login.excalidraw", "login.svg", "login.png"]) await expect(editRow(page, `→ design/${f}`).first()).toBeVisible();
  // The agent, asked.
  await fs.rm(path.join(ws, "design/login.excalidraw"));
  await turn(page, "put the login sketch in the repo");
  expect((await fakeLog(page)).received).toContain("exported board:login to design/login.excalidraw");
  expect(JSON.parse(await fs.readFile(path.join(ws, "design/login.excalidraw"), "utf8")).type).toBe("excalidraw");
});

// AT-14: Follow file follows the agent onto boards, or not.
test("AT-14: with Follow file on, the agent's board comes forward; with it off, my file stays shown", async ({ page }) => {
  await idleSession(page, "boards-at14");
  await createBoard(page, "flow", "sketch");
  await page.locator("#follow-btn").click();
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  await send(page, "draw boxes A on board flow");
  await expect(page.locator("#fh-path")).toHaveText("board:flow", { timeout: 20_000 });
  await expect(page.getByTestId("pp-sketch")).toBeVisible();
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 60_000 });
  // Follow file off: I open the code file; the agent draws again; my file stays.
  await page.locator('.rail-btn[data-pane="files"]').click();
  await page.locator('.fx-row[data-path="fizzbuzz.js"]').last().click();
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "false");
  await turn(page, "draw boxes B on board flow");
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  await expect(page.getByTestId("pp-sketch")).toBeHidden();
});

// ---- review round 1 regressions ----

test("review r1 f1: switching from a sketch to a note right after drawing saves the drawing to the sketch, never the note", async ({ page }) => {
  await idleSession(page, "boards-r1f1");
  await createBoard(page, "plan", "notes");
  await createBoard(page, "s", "sketch");
  const canvas = page.locator("#sketch-host canvas.interactive");
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width - 120, y: box.height - 160 } });
  await page.keyboard.press("r");
  await page.mouse.move(box.x + 300, box.y + 250);
  await page.mouse.down();
  await page.mouse.move(box.x + 460, box.y + 320, { steps: 6 });
  await page.mouse.up();
  // At once (before the canvas hands its change over), another board.
  await boardRow(page, "plan").locator(".bd-open").click();
  await expect(page.locator("#fh-path")).toHaveText("board:plan");
  await expect.poll(async () => JSON.parse((await boardsApi(page, "s")).content).elements.filter((e: { type: string }) => e.type === "rectangle").length, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(1500);
  expect((await boardsApi(page, "plan")).content).toBe("");
  expect(await editorText(page)).toBe("");
});

test("review r1 f9: a message sent right after typing on a note keeps the edit", async ({ page }) => {
  await idleSession(page, "boards-r1f9");
  await createBoard(page, "plan", "notes");
  await page.locator("#editor .cm-content").click();
  await page.keyboard.insertText("# Keep me\n");
  // At once: my message (the agent starts working).
  await ask(page).fill("thanks");
  await ask(page).press("Enter");
  await expect.poll(async () => (await boardsApi(page, "plan")).content, { timeout: 10_000 }).toBe("# Keep me\n");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  expect((await boardsApi(page, "plan")).content).toBe("# Keep me\n");
});

test("review r1 f10: rewinding to a sketch that's been renamed shows the sketch, not its JSON", async ({ page }) => {
  await idleSession(page, "boards-r1f10");
  await createBoard(page, "flow", "sketch");
  await page.locator("#follow-btn").click();
  await turn(page, "draw boxes A B on board flow");
  page.once("dialog", (d) => void d.accept("renamed"));
  await boardRow(page, "flow").locator(".bd-rename").click();
  await expect(boardRow(page, "renamed")).toBeVisible();
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await editRow(page, "Boxes A B").click();
  await expect(page.locator("#behind-chip")).toBeVisible();
  await expect(page.locator("#fh-path")).toHaveText("board:flow");
  await expect(page.getByTestId("pp-board-kind")).toHaveText("Sketch board (renamed or deleted)");
  await expect(page.getByTestId("pp-sketch")).toBeVisible();
  expect(await editorText(page)).not.toContain('"excalidraw"');
});

test("review r1 f11: the key that takes the wheel on a note is typed; Backspace takes it too", async ({ page }) => {
  await idleSession(page, "boards-r1f11");
  await createBoard(page, "plan", "notes");
  await turn(page, "write the plan on board plan");
  await send(page, "think slowly about it");
  await expect(page.locator("#tc-title")).toBeVisible({ timeout: 10_000 });
  // The caret after "Login plan" on line 1, then a key.
  await page.locator("#editor .cm-line").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("!");
  await expect(status(page)).toHaveText("You're driving", { timeout: 10_000 });
  await expect.poll(() => editorText(page), { timeout: 10_000 }).toMatch(/^# Login plan!\n/);
  await page.keyboard.type("?");
  await expect.poll(() => editorText(page)).toMatch(/^# Login plan!\?\n/);
  await page.locator("#wheel-back-btn").click();
  await expect.poll(async () => (await boardsApi(page, "plan")).content, { timeout: 15_000 }).toMatch(/^# Login plan!\?\n/);
  // Backspace, the agent working again, takes the wheel as well.
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 60_000 });
  await send(page, "think slowly about it");
  await expect(page.locator("#tc-title")).toBeVisible({ timeout: 10_000 });
  await page.locator("#editor .cm-line").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await expect(status(page)).toHaveText("You're driving", { timeout: 10_000 });
  await expect.poll(() => editorText(page), { timeout: 10_000 }).toMatch(/^# Login plan!\n/);
});

test("review r2 f8: exporting right after drawing exports the drawing", async ({ page }) => {
  const ws = await idleSession(page, "boards-r2f8");
  await createBoard(page, "s", "sketch");
  const canvas = page.locator("#sketch-host canvas.interactive");
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width - 120, y: box.height - 160 } });
  await page.keyboard.press("r");
  await page.mouse.move(box.x + 300, box.y + 250);
  await page.mouse.down();
  await page.mouse.move(box.x + 460, box.y + 320, { steps: 6 });
  await page.mouse.up();
  // At once: Export… → .excalidraw.
  await page.getByTestId("pp-board-export").click();
  await page.locator("#export-format").selectOption("excalidraw");
  await page.locator("#export-go").click();
  await expect(page.locator("#banner")).toContainText("Exported board:", { timeout: 20_000 });
  const file = JSON.parse(await fs.readFile(path.join(ws, "design/s.excalidraw"), "utf8"));
  expect(file.elements.filter((e: { type: string }) => e.type === "rectangle").length).toBe(1);
});

test("review r3 f3: a note deleted and made again (in another tab) never shows or carries the old note's text", async ({ page, context }) => {
  await idleSession(page, "boards-r3f3");
  await createBoard(page, "plan", "notes");
  await page.locator("#editor .cm-content").click();
  await page.keyboard.insertText("old text\n");
  await expect.poll(async () => (await boardsApi(page, "plan")).content, { timeout: 10_000 }).toBe("old text\n");
  // Another tab deletes it and makes a new "plan".
  const other = await context.newPage();
  await other.addInitScript(installSpeechMocks, { msPerChar: 8 });
  await other.goto(page.url());
  await openBoards(other);
  other.once("dialog", (d) => void d.accept());
  await boardRow(other, "plan").locator(".bd-delete").click();
  await expect(boardRow(other, "plan")).toHaveCount(0);
  await createBoard(other, "plan", "notes");
  await other.close();
  // Here: the new (empty) plan, and what I type is all it gets.
  await expect(boardRow(page, "plan")).toBeVisible();
  await boardRow(page, "plan").locator(".bd-open").click();
  await expect(page.locator("#fh-path")).toHaveText("board:plan");
  await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe("");
  await page.locator("#editor .cm-content").click();
  await page.keyboard.insertText("new");
  await expect.poll(async () => (await boardsApi(page, "plan")).content, { timeout: 10_000 }).toBe("new");
  await page.waitForTimeout(1500);
  expect((await boardsApi(page, "plan")).content).toBe("new");
});

test("review r3 f4: my note edit refused (the note changed meanwhile) shows what's there now, and I go on from it", async ({ page }) => {
  await idleSession(page, "boards-r3f4");
  await createBoard(page, "plan", "notes");
  await page.locator("#editor .cm-content").click();
  await page.keyboard.insertText("a\n");
  await expect.poll(async () => (await boardsApi(page, "plan")).content, { timeout: 10_000 }).toBe("a\n");
  // Changed behind this tab's back (its record edited on disk): this tab never hears of it.
  const { id } = await boardsApi(page, "plan");
  const config = path.resolve(".test-workspaces/e2e-config/boards");
  let file = "";
  for (const d of await fs.readdir(config)) if (await fs.stat(path.join(config, d, `${id}.json`)).catch(() => null)) file = path.join(config, d, `${id}.json`);
  const rec = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, JSON.stringify({ ...rec, content: "a\nb\n" }));
  // What I type on my stale copy is refused; the note as it is now is shown, and I go on from it.
  await page.locator("#editor .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("x");
  await expect(page.locator("#banner")).toContainText("changed meanwhile", { timeout: 10_000 });
  await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe("a\nb\n");
  await page.locator("#editor .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("c");
  await expect.poll(async () => (await boardsApi(page, "plan")).content, { timeout: 10_000 }).toBe("a\nb\nc");
});

test("review r3 f5: switching boards while an export waits for my drawing's save exports that board, not the one shown", async ({ page }) => {
  // My board saves can be held back on their way to the server (the export waits for them meanwhile).
  let holdSaves = false;
  await page.routeWebSocket(/\/ws\?/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (holdSaves && typeof m === "string" && m.includes('"type":"board_save"')) setTimeout(() => server.send(m), 1500);
      else server.send(m);
    });
    server.onMessage((m) => ws.send(m));
  });
  const ws = await idleSession(page, "boards-r3f5");
  await createBoard(page, "plan", "notes");
  await createBoard(page, "s", "sketch");
  const canvas = page.locator("#sketch-host canvas.interactive");
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width - 120, y: box.height - 160 } });
  await page.keyboard.press("r");
  await page.mouse.move(box.x + 300, box.y + 250);
  await page.mouse.down();
  await page.mouse.move(box.x + 460, box.y + 320, { steps: 6 });
  await page.mouse.up();
  // At once: Export… → .svg (it waits for my drawing's save), and meanwhile the empty note is opened.
  holdSaves = true;
  await page.getByTestId("pp-board-export").click();
  await page.locator("#export-format").selectOption("svg");
  await page.locator("#export-go").click();
  await boardRow(page, "plan").locator(".bd-open").click();
  await expect(page.locator("#fh-path")).toHaveText("board:plan");
  await expect(page.locator("#banner")).toContainText("Exported board:s", { timeout: 20_000 });
  // The sketch's drawing (its rectangle), never the empty note shown meanwhile.
  const svg = await fs.readFile(path.join(ws, "design/s.svg"), "utf8");
  expect(svg).toMatch(/<path/);
});
