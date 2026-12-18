/** "Take the wheel": the navigator drives, edits code directly, then hands back. */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { resetSettings } from "./settings";
import { FAKE_FIZZBUZZ } from "../src/server/agent/fakeAgent";

const WS_ROOT = path.resolve(".test-workspaces/e2e");
const SHOTS = path.resolve("docs/screenshots");

type View = { behind: boolean; position: number; live: number; chapters: Array<{ author: string; card: { title: string } }> };
type Hooks = { __pairspective: { editorText(): string; view(): View } };
const editorText = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__pairspective.editorText());
const playerView = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__pairspective.view());
const readDisk = (file: string) => fs.readFile(file, "utf8").catch(() => null);
const fakeLog = async (page: Page) => (await (await page.request.get("/api/fake/log")).json()) as { received: string[]; log: string[] };
const status = (page: Page) => page.locator("#player-status");
const ask = (page: Page) => page.locator("#ask-input");
const wheelText = (page: Page) => page.locator("#wheel-text");

async function freshWorkspace(name: string): Promise<string> {
  const dir = path.join(WS_ROOT, `${name}-${Date.now()}`);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "package.json"), '{ "type": "commonjs" }\n');
  return dir;
}

async function startSession(page: Page, workspace: string, cps: number) {
  await page.addInitScript(installSpeechMocks, { msPerChar: 8 });
  await page.goto("/");
  await expect(page.locator("#home:visible, #start-screen:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  await page.locator("#task").fill("Build FizzBuzz in JavaScript and run it");
  await page.locator("#speed").evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.value = String(v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, cps);
  await page.locator("#workspace-input").fill(workspace);
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
}

async function send(page: Page, text: string) {
  await ask(page).fill(text);
  await ask(page).press("Enter");
}

/** Types at the end of line `n` (1-based) of the editor. */
async function typeAtLineEnd(page: Page, n: number, text: string) {
  await page.locator(".cm-line").nth(n - 1).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

test.beforeEach(async ({ request }) => {
  await resetSettings(request);
});

test.describe.configure({ mode: "serial" });

test("take the wheel after the current step: drive, edit, autosave, create a file, hand back with a note", async ({ page }) => {
  test.setTimeout(150_000);
  const ws = await freshWorkspace("wheel");
  const file = path.join(ws, "fizzbuzz.js");
  await startSession(page, ws, 20);
  await expect(page.locator("#wheel-btn")).toHaveText("Take the wheel");
  await expect.poll(async () => (await editorText(page)).length, { timeout: 30_000 }).toBeGreaterThan(10);

  // An agreement, not a cut: the agent finishes its step first.
  await page.locator("#wheel-btn").click();
  await expect(wheelText(page)).toHaveText("Handing over after this step…");
  await expect(status(page)).toHaveText("Handing over after this step…");
  await expect(page.locator("#wheel-now-btn")).toBeVisible();
  expect(await readDisk(file)).toBeNull();
  await expect.poll(() => readDisk(file), { timeout: 60_000 }).toBe(FAKE_FIZZBUZZ);
  await expect(wheelText(page)).toHaveText("You're driving — the agent is waiting. Hand back when done.");
  await expect(status(page)).toHaveText("You're driving");
  await expect(page.locator("#wheel-btn")).toHaveText("Hand back");
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "true");
  await expect(page.locator("#editor-area")).toHaveClass(/driving/);
  await expect(ask(page)).toHaveAttribute("placeholder", /Note for the agent/);

  // The agent waits: its next step (its question) doesn't start; nothing reaches it.
  const received = (await fakeLog(page)).received.length;
  await page.waitForTimeout(1500);
  expect((await fakeLog(page)).received.length).toBe(received);
  await expect(page.locator("#subtitle")).toBeHidden();
  // The agent isn't thinking, it's held: no thinking card over the editor.
  await expect(page.locator("#thinking-card")).toBeHidden();
  await expect(page.locator("#editor-area")).not.toHaveClass(/thinking/);
  // The player's controls are off: no rewind.
  await expect(page.locator("#pp-restart")).toBeDisabled();
  await page.keyboard.press("Alt+ArrowLeft");
  await page.waitForTimeout(300);
  expect((await playerView(page)).behind).toBe(false);

  // Edit a line the agent wrote; it autosaves.
  await expect.poll(() => editorText(page)).toBe(FAKE_FIZZBUZZ);
  await typeAtLineEnd(page, 1, " // the navigator was here");
  await expect.poll(() => readDisk(file), { timeout: 5_000 }).toContain("function fizzbuzz(n) { // the navigator was here");
  await expect(page.locator("#wheel-saved")).toHaveText("Saved");
  // Their change is theirs: a navigator chapter, navigator marks.
  await expect(page.locator('.tl-seg[data-author="navigator"]')).toHaveCount(1);
  await expect(page.locator('.edit-row[data-author="navigator"]')).toContainText("You edited fizzbuzz.js");
  await expect(page.locator(".pp-gutter-nav")).toHaveCount(1);
  await expect(page.locator(".pp-gutter-nav")).toHaveAttribute("title", "Changed by you");

  // Create a file from the file explorer.
  await page.keyboard.press("ControlOrMeta+KeyP");
  await page.locator("#fx-search").fill("notes.md");
  await expect(page.locator('.fx-row[data-kind="create"]')).toHaveText("Create notes.md");
  await page.keyboard.press("Enter");
  await expect(page.locator("#fh-path")).toHaveText("notes.md");
  await expect.poll(() => readDisk(path.join(ws, "notes.md"))).toBe("");
  // The new file's editor has the focus (not the ask box): the typing goes there.
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.type("Remember the edge cases.\n");
  await expect.poll(() => readDisk(path.join(ws, "notes.md")), { timeout: 5_000 }).toBe("Remember the edge cases.\n");
  await ask(page).fill("Look at my comment\nand the notes.");
  await page.screenshot({ path: path.join(SHOTS, "21-driving.png") });

  // Hand back with the note: the held step isn't run, the agent hears what changed and goes on.
  await ask(page).press("ControlOrMeta+Enter");
  await expect(page.locator("#wheel-btn")).toHaveText("Take the wheel");
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await expect.poll(async () => (await fakeLog(page)).received.some((r) => r.startsWith("NOT RUN: the navigator took the wheel")), { timeout: 15_000 }).toBe(true);
  const notRun = (await fakeLog(page)).received.find((r) => r.startsWith("NOT RUN"))!;
  expect(notRun).toContain("fizzbuzz.js (edited, +1 −1)");
  expect(notRun).toContain("notes.md (created, +1)");
  expect(notRun).toContain("+function fizzbuzz(n) { // the navigator was here");
  expect(notRun).toContain('Their note: "Look at my comment\nand the notes."');
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator(".msg.agent", { hasText: "Thanks for driving. I see you changed fizzbuzz.js, notes.md" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 20_000 });
  expect(await readDisk(file)).toContain("// the navigator was here");
});

test("while handing over (the agent finishing its step), the speed still works: −/+ and the keys", async ({ page }) => {
  test.setTimeout(120_000);
  const ws = await freshWorkspace("wheel-speed");
  await startSession(page, ws, 15);
  await expect.poll(async () => (await editorText(page)).length, { timeout: 30_000 }).toBeGreaterThan(10);
  await page.locator("#wheel-btn").click();
  await expect(wheelText(page)).toHaveText("Handing over after this step…");
  await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-speed")).toHaveText("1.25×");
  await page.keyboard.press("Alt+Equal");
  await expect(page.locator("#pp-speed")).toHaveText("1.5×");
  await page.getByTestId("pp-normal-speed").click();
  await expect(page.locator("#pp-speed")).toHaveText("1×");
  await page.keyboard.press("Alt+Equal");
  await page.keyboard.press("Alt+Digit0");
  await expect(page.locator("#pp-speed")).toHaveText("1×");
  await page.keyboard.press("Alt+Minus");
  await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-speed")).toHaveText("1×");
  await expect(wheelText(page)).toHaveText("Handing over after this step…");
  await page.locator("#wheel-now-btn").click();
  await expect(wheelText(page)).toHaveText("You're driving — the agent is waiting. Hand back when done.", { timeout: 10_000 });
  await page.locator("#wheel-back-btn").click();
  await expect(page.locator("#wheel-btn")).toHaveText("Take the wheel");
});

test("“Take it now” ends the step early; the agent finishes it after the hand back", async ({ page }) => {
  test.setTimeout(120_000);
  const ws = await freshWorkspace("wheel-now");
  const file = path.join(ws, "fizzbuzz.js");
  await startSession(page, ws, 15);
  await expect.poll(async () => (await editorText(page)).length, { timeout: 30_000 }).toBeGreaterThan(10);
  await page.locator("#wheel-btn").click();
  await page.locator("#wheel-now-btn").click();
  await expect(wheelText(page)).toHaveText("You're driving — the agent is waiting. Hand back when done.", { timeout: 10_000 });
  const partial = await readDisk(file);
  expect(partial && FAKE_FIZZBUZZ.startsWith(partial) && partial !== FAKE_FIZZBUZZ).toBe(true);
  await expect.poll(async () => (await fakeLog(page)).received.some((r) => r.startsWith("INTERRUPTED: the navigator took the wheel."))).toBe(true);
  await page.locator("#wheel-back-btn").click();
  await expect(page.locator("#wheel-btn")).toHaveText("Take the wheel");
  await expect.poll(() => readDisk(file), { timeout: 60_000 }).toBe(FAKE_FIZZBUZZ);
});

test("an idle agent: the navigator drives at once; the hand back is its next prompt", async ({ page }) => {
  test.setTimeout(120_000);
  const ws = await freshWorkspace("wheel-idle");
  const file = path.join(ws, "fizzbuzz.js");
  await startSession(page, ws, 80);
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 40_000 });
  await send(page, "no runner, thanks");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  await page.keyboard.press("Alt+KeyH");
  await expect(wheelText(page)).toHaveText("You're driving — the agent is waiting. Hand back when done.");
  const onDisk = (await readDisk(file))!;
  await expect.poll(() => editorText(page)).toBe(onDisk);
  await typeAtLineEnd(page, 2, " // results");
  await expect.poll(() => readDisk(file), { timeout: 5_000 }).toContain("const out = []; // results");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(async () => (await fakeLog(page)).received.some((r) => r.startsWith("The navigator drove and changed: Files:\n- fizzbuzz.js (edited, +1 −1)")), { timeout: 15_000 }).toBe(true);
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator(".msg.agent", { hasText: "Thanks for driving. I see you changed fizzbuzz.js" })).toBeVisible({ timeout: 15_000 });
});

test("a file changed on disk under my draft: the draft stays — keep mine or take disk; the hand back waits for the saves (review #5)", async ({ page }) => {
  test.setTimeout(150_000);
  const ws = await freshWorkspace("wheel-conflict");
  const file = path.join(ws, "fizzbuzz.js");
  await startSession(page, ws, 80);
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 40_000 });
  await send(page, "no runner, thanks");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  await page.keyboard.press("Alt+KeyH");
  await expect(wheelText(page)).toHaveText("You're driving — the agent is waiting. Hand back when done.");
  await expect.poll(async () => (await editorText(page)).startsWith("function fizzbuzz(n) {")).toBe(true);
  await typeAtLineEnd(page, 1, " // mine");
  await expect.poll(() => readDisk(file), { timeout: 5_000 }).toContain("// mine");

  // Someone else changes the file; my next save is refused, and my draft stays.
  await fs.writeFile(file, "// someone else\n");
  await typeAtLineEnd(page, 1, " too");
  await expect(page.locator("#wheel-problem")).toBeVisible({ timeout: 5_000 });
  await expect(page.locator("#wheel-problem-text")).toContainText("fizzbuzz.js changed on disk");
  expect(await editorText(page)).toContain("// mine too");
  expect(await readDisk(file)).toBe("// someone else\n");
  // The hand back can't go until it's resolved: the wheel stays mine.
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator("#banner")).toContainText("Resolve it, then hand back");
  await expect(page.locator("#wheel-btn")).toHaveText("Hand back");
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "true");

  // Keep mine: saved over theirs.
  await page.locator("#wheel-keep-btn").click();
  await expect.poll(() => readDisk(file), { timeout: 5_000 }).toContain("// mine too");
  await expect(page.locator("#wheel-problem")).toBeHidden();

  // Again — and this time take disk: the editor shows theirs; nothing of mine is saved over it.
  await fs.writeFile(file, "// theirs again\n");
  await typeAtLineEnd(page, 1, "!");
  await expect(page.locator("#wheel-problem")).toBeVisible({ timeout: 5_000 });
  await page.locator("#wheel-disk-btn").click();
  await expect.poll(() => editorText(page)).toBe("// theirs again\n");
  expect(await readDisk(file)).toBe("// theirs again\n");

  // A hand back with an unsaved edit: editing freezes, the save goes first, then the hand back.
  await typeAtLineEnd(page, 1, " + last");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator("#wheel-btn")).toHaveText("Take the wheel", { timeout: 10_000 });
  expect(await readDisk(file)).toBe("// theirs again + last\n");
  await expect.poll(async () => (await fakeLog(page)).received.some((r) => r.startsWith("The navigator drove and changed:") && r.includes("+// theirs again + last")), { timeout: 15_000 }).toBe(true);
});

test("two tabs: only the driving tab edits; it may reload and keep driving; closed, the wheel is handed back for it", async ({ page, context }) => {
  test.setTimeout(150_000);
  const ws = await freshWorkspace("wheel-tabs");
  await startSession(page, ws, 80);
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 40_000 });
  await send(page, "no runner, thanks");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  const other = await context.newPage();
  await other.addInitScript(installSpeechMocks, { msPerChar: 8 });
  await other.goto(page.url());
  await expect(other.locator("#wheel-btn")).toBeEnabled();

  await page.locator("#wheel-btn").click();
  await expect(wheelText(page)).toHaveText("You're driving — the agent is waiting. Hand back when done.");
  await expect(other.locator("#wheel-text")).toHaveText("The navigator is driving in another tab.");
  await expect(other.locator("#wheel-btn")).toBeDisabled();
  await expect(other.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  // The watching tab sees the driver's saves.
  await expect.poll(async () => (await editorText(page)).startsWith("function fizzbuzz(n) {")).toBe(true);
  await typeAtLineEnd(page, 1, " // A");
  await expect.poll(() => editorText(other), { timeout: 5_000 }).toContain("function fizzbuzz(n) { // A");

  // A reload keeps the wheel (the tab is the same).
  await page.reload();
  await expect(wheelText(page)).toHaveText("You're driving — the agent is waiting. Hand back when done.");
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "true", { timeout: 10_000 });

  // Closed: after the grace period the wheel is handed back for it.
  const before = (await fakeLog(page)).received.length;
  await page.close();
  await expect(other.locator("#wheel-text")).toHaveText("The navigator is driving in another tab.");
  await expect(other.locator("#wheel-btn")).toBeEnabled({ timeout: 10_000 });
  await expect(other.locator("#wheel-btn")).toHaveText("Take the wheel");
  await expect.poll(async () => (await fakeLog(other)).received.slice(before).some((r) => r.includes("Note: (navigator disconnected)."))).toBe(true);
});
