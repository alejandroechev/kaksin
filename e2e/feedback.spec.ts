/**
 * Feedback round 1: edit transitions, change marks, chapters and the Changes pane,
 * minimal retyping, the controls' speeds, the thinking card, the ask box and voices.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { E2E_TOKEN, resetSettings } from "./settings";
import { FAKE_LONG, FAKE_TEST } from "../src/server/agent/fakeAgent";

const WS_ROOT = path.resolve(".test-workspaces/e2e");
const SHOTS = path.resolve("docs/screenshots");

type View = { behind: boolean; position: number; live: number; paused: boolean; chapters: Array<{ t: number; n: number; card: { title: string } }> };
type Hooks = { __pairspective: { editorText(): string; view(): View; changes(): Array<{ kind: string; start: number }> } };
const editorText = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__pairspective.editorText());
const playerView = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__pairspective.view());
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __speech: { spoken: string[] } }).__speech.spoken);
const utterances = (page: Page) => page.evaluate(() => (window as unknown as { __speech: { utterances: Array<{ text: string; voice: string | null; rate: number }> } }).__speech.utterances);
const readDisk = (file: string) => fs.readFile(file, "utf8").catch(() => null);
const status = (page: Page) => page.locator("#player-status");
const ask = (page: Page) => page.locator("#ask-input");

async function freshWorkspace(name: string): Promise<string> {
  const dir = path.join(WS_ROOT, `${name}-${Date.now()}`);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "package.json"), '{ "type": "commonjs" }\n');
  return dir;
}

type Voice = { name: string; lang: string; voiceURI?: string };
async function startSession(page: Page, workspace: string, opts: { cps?: number; msPerChar?: number; voices?: Voice[] } = {}) {
  await page.addInitScript(installSpeechMocks, { msPerChar: opts.msPerChar ?? 8, ...(opts.voices ? { voices: opts.voices } : {}) });
  await page.goto("/");
  await expect(page.locator("#home:visible, #start-screen:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  await expect(page.locator("#start-screen")).toBeVisible();
  await page.locator("#task").fill("Build FizzBuzz in JavaScript and run it");
  await page.locator("#speed").evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.value = String(v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, opts.cps ?? 60);
  await page.locator("#workspace-input").fill(workspace);
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
}

async function send(page: Page, text: string) {
  await ask(page).fill(text);
  await ask(page).press("Enter");
}

/** The scripted session up to idle: FizzBuzz written, the runner added and run. */
async function scriptedToIdle(page: Page) {
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 40_000 });
  await send(page, "yes add the runner");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
}

/** Frames the server sent this page (for counting what was typed). */
function recordFrames(page: Page): Array<{ type: string; [k: string]: unknown }> {
  const frames: Array<{ type: string; [k: string]: unknown }> = [];
  page.on("websocket", (ws) => ws.on("framereceived", (f) => typeof f.payload === "string" && frames.push(JSON.parse(f.payload))));
  return frames;
}

test.beforeEach(async ({ request }) => {
  await resetSettings(request);
});

test.describe.configure({ mode: "serial" });

test("edit transitions: the card, the narration in full before typing, the countdown, and the file-switch interstitial", async ({ page }) => {
  const ws = await freshWorkspace("transitions");
  await startSession(page, ws, { cps: 60, msPerChar: 12 });

  // The card slides in; the narration plays in full while nothing is typed yet.
  const card = page.locator("#edit-card");
  await expect(card).toHaveClass(/show/, { timeout: 20_000 });
  await expect(page.locator("#ec-heading")).toHaveText("Edit 1 of 1 · fizzbuzz.js · new file");
  await expect(page.locator("#ec-title")).toHaveText("Write fizzbuzz");
  await expect(page.locator("#fh-title")).toHaveText("· Write fizzbuzz");
  await expect.poll(async () => (await spoken(page)).includes("I'm writing the fizzbuzz function.")).toBe(true);
  expect(await editorText(page)).toBe("");
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, "11-edit-card.png") });
  // Then the countdown ring runs, still before any typing.
  await expect(card).toHaveAttribute("data-counting", "true", { timeout: 15_000 });
  expect(await spoken(page)).toContain("It loops from one to n and checks fifteen first, so FizzBuzz wins over Fizz and Buzz.");
  expect(await editorText(page)).toBe("");
  // Typing starts and the card goes away.
  await expect.poll(async () => (await editorText(page)).length, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect(card).not.toHaveClass(/show/);

  await scriptedToIdle(page);
  // The next edit is in another file: the interstitial, then its card.
  await send(page, "please add a test");
  const sw = page.locator("#file-switch");
  await expect(sw).toHaveClass(/show/, { timeout: 15_000 });
  await expect(page.locator("#fs-from")).toHaveText("fizzbuzz.js");
  await expect(page.locator("#fs-to")).toHaveText("→ fizzbuzz.test.js · new file");
  await expect(page.locator("#fs-why")).toHaveText("“Now a small test so we can prove it works.”");
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOTS, "12-file-switch.png") });
  await expect(page.locator("#ec-heading")).toHaveText("Edit 3 of 3 · fizzbuzz.test.js · new file", { timeout: 10_000 });
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.test.js")), { timeout: 30_000 }).toBe(FAKE_TEST);

  // Rewinding replays the beats: the start of this edit shows its card again.
  await page.keyboard.press("Alt+Space");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#behind-chip")).toBeVisible();
  await expect(card).toHaveClass(/show/);
  await expect(page.locator("#ec-title")).toHaveText("A first test");
  await page.keyboard.press("Alt+KeyL");

  // Settings: no pause between edits and narration during typing.
  await page.locator('.rail-btn[data-pane="settings"]').click();
  await page.locator("#edit-pause").evaluate((el) => {
    (el as HTMLInputElement).value = "0";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#edit-pause-label")).toHaveText("0.0 s");
  await page.locator("#narrate-btn").click();
  await expect(page.locator("#narrate-btn")).toHaveAttribute("aria-pressed", "false");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 20_000 });
  await send(page, "rename n");
  // The narration now runs while it types: the code changes under the subtitle.
  await expect
    .poll(async () => (await page.locator("#subtitle").textContent())?.includes("Renaming n to count") && (await editorText(page)).includes("count"), { timeout: 20_000, intervals: [50] })
    .toBe(true);
  await expect(card).not.toHaveAttribute("data-counting", "true");
  // Back to the defaults (new sessions take the latest settings).
  await page.locator("#edit-pause").evaluate((el) => {
    (el as HTMLInputElement).value = "1.2";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("#narrate-btn").click();
  await expect(page.locator("#narrate-btn")).toHaveAttribute("aria-pressed", "true");
});

test("change marks: added, modified and removed lines against a chosen baseline; inline diff; next change; the ruler", async ({ page }) => {
  const ws = await freshWorkspace("marks");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await expect(page.locator("#pane")).toBeHidden();

  // Since the session started, the new file is all added.
  await expect(page.locator("#chg-counts")).toHaveText(/^\+\d+ −0 ~0 since session start$/);
  await expect(page.locator(".pp-gutter-add").first()).toBeVisible();
  await expect(page.locator(".ruler-tick.add")).toHaveCount(1);

  await send(page, "rename n");
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 20_000 }).toContain("function fizzbuzz(count)");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 20_000 });
  // This edit only: two modified lines (amber bars, a faint tint).
  await page.locator("#chg-baseline").selectOption("edit");
  await expect(page.locator("#chg-counts")).toHaveText("+0 −0 ~2 in this edit");
  await expect(page.locator(".cm-line.pp-chg-mod")).toHaveCount(2);
  await expect(page.locator(".pp-gutter-mod")).toHaveCount(2);
  // Since my last message: the same two lines.
  await page.locator("#chg-baseline").selectOption("message");
  await expect(page.locator("#chg-counts")).toHaveText("+0 −0 ~2 since your last message");
  // The inline diff shows the old lines struck through, between the current ones.
  await page.locator('.seg-btn[data-view="diff"]').click();
  await expect(page.locator(".pp-diff-del-line")).toHaveText(["function fizzbuzz(n) {", "  for (let i = 1; i <= n; i++) {"]);
  await page.screenshot({ path: path.join(SHOTS, "14-inline-diff.png") });
  await page.locator('.seg-btn[data-view="off"]').click();
  await expect(page.locator(".pp-gutter-mark")).toHaveCount(0);
  await expect(page.locator(".pp-diff-del-line")).toHaveCount(0);
  await page.locator('.seg-btn[data-view="marks"]').click();

  // A removal: a red marker whose hover shows the removed text.
  await send(page, "remove the runner");
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 20_000 }).not.toContain("require.main");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 20_000 });
  await page.locator("#chg-baseline").selectOption("edit");
  const del = page.locator(".pp-gutter-del");
  await expect(del).toHaveCount(1);
  await del.hover();
  await expect(page.locator(".pp-del-tip")).toBeVisible();
  await expect(page.locator(".pp-del-tip")).toContainText("if (require.main === module) {");
  await expect(page.locator(".ruler-tick.del")).toHaveCount(1);
  await page.screenshot({ path: path.join(SHOTS, "13-change-marks.png") });
  await page.locator('.seg-btn[data-view="diff"]').click();
  await expect(page.locator(".pp-diff-del-line").filter({ hasText: "console.log(fizzbuzz(15)" })).toHaveCount(1);
  await page.locator('.seg-btn[data-view="marks"]').click();

  // Since the session started, then next / previous change (Option+↓ / ↑ and the button).
  await page.locator("#chg-baseline").selectOption("session");
  await ask(page).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.locator(".cm-line.pp-flash")).toHaveCount(1);
  await page.locator("#chg-next").click();
  await expect(page.locator(".cm-line.pp-flash")).toHaveCount(1);

  // A reload keeps the baseline (the server remembers each file before its first edit).
  await page.reload();
  await page.keyboard.press("ControlOrMeta+KeyP");
  await page.locator("#fx-search").fill("fizzbuzz.js");
  await page.keyboard.press("Enter");
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  await expect(page.locator("#chg-counts")).toHaveText(/^\+\d+ −0 ~0 since session start$/);
  await expect(page.locator(".pp-gutter-add").first()).toBeVisible();
});

test("chapters on the timeline and the Changes pane; one file header with the edit and its title", async ({ page }) => {
  const ws = await freshWorkspace("chapters");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await send(page, "please add a test");
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.test.js")), { timeout: 30_000 }).toBe(FAKE_TEST);
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 20_000 });

  // The timeline: a lead-in, then one segment per edit; hovering one shows its chapter card.
  await expect(page.locator(".tl-seg[data-index]")).toHaveCount(4);
  await page.locator('.tl-seg[data-index="1"]').hover();
  const tip = page.locator("#chap-tip");
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("edit 2");
  await expect(tip).toContainText("Add a runner");
  await expect(tip).toContainText("fizzbuzz.js");
  await expect(tip.locator(".ct-preview")).toContainText("+ if (require.main === module) {");

  // The Changes pane: grouped by file with +/− totals; the current edit highlighted with its diff.
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "changes");
  await expect(page.locator("#changes-head")).toHaveText("3 edits · 2 files");
  // In time order by default (like the timeline), each edit naming its file.
  await expect(page.locator(".fgroup")).toHaveCount(0);
  await expect(page.locator(".changes-list > .edit-row .er-title")).toHaveText([/1\. Write fizzbuzz/, /2\. Add a runner/, /3\. A first test/]);
  await expect(page.locator(".changes-list > .edit-row .er-file")).toHaveText(["fizzbuzz.js", "fizzbuzz.js", "fizzbuzz.test.js"]);
  await page.screenshot({ path: path.join(SHOTS, "15-chapters-changes.png") });
  // Group by file (this tab's toggle): the grouped view.
  await page.locator("#changes-group").click();
  await expect(page.locator("#changes-group")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".fgroup")).toHaveCount(2);
  await expect(page.locator('.fgroup[data-path="fizzbuzz.js"] .edit-row')).toHaveText([/1\. Write fizzbuzz/, /2\. Add a runner/]);
  await expect(page.locator('.fgroup[data-path="fizzbuzz.js"] .fg-cnt')).toHaveText(/^\+1\d −0$/);
  await expect(page.locator(".edit-row.cur")).toContainText("3. A first test");
  await expect(page.locator(".edit-row.cur .er-peek")).toContainText('+ const test = require("node:test");');
  await page.locator(".tl-seg").first().hover();

  // Clicking an edit seeks there (paused): behind live, the header names the edit and its title.
  await page.keyboard.press("Alt+Space");
  await page.locator(".edit-row", { hasText: "1. Write fizzbuzz" }).click();
  await expect(page.locator("#behind-chip")).toBeVisible();
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  await expect(page.locator("#fh-edit")).toHaveText("· edit 1 of 3");
  await expect(page.locator("#fh-title")).toHaveText("· Write fizzbuzz");
  await expect(page.locator(".edit-row.cur")).toContainText("1. Write fizzbuzz");
  await page.keyboard.press("Alt+KeyL");
  // A file group collapses.
  await page.locator('.fgroup[data-path="fizzbuzz.js"] > summary').click();
  await expect(page.locator('.fgroup[data-path="fizzbuzz.js"] .edit-row').first()).toBeHidden();
  await page.locator("#changes-group").click();
  await expect(page.locator(".fgroup")).toHaveCount(0);

  // The sessions switcher and New session are in the header.
  await page.locator("#sessions-btn").click();
  await expect(page.locator(".switch-session.current")).toBeVisible();
  await expect(page.locator("#new-session")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a replacement types only what differs: the unchanged lines never move, and the file ends identical", async ({ page }) => {
  const frames = recordFrames(page);
  const ws = await freshWorkspace("minimal");
  await startSession(page, ws, { cps: 60 });
  await scriptedToIdle(page);
  const before = (await readDisk(path.join(ws, "fizzbuzz.js")))!;
  const from = frames.length;
  await send(page, "rename n");
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 20_000 }).toContain("function fizzbuzz(count)");
  const edit = frames.slice(from);
  const typed = edit.filter((f) => f.type === "editor_insert").map((f) => f.text as string).join("");
  const erased = edit.filter((f) => f.type === "editor_delete").reduce((n, f) => n + (f.to as number) - (f.from as number), 0);
  expect(typed).toBe("countcount");
  expect(erased).toBe(2);
  const card = edit.find((f) => f.type === "edit_card")!.card as { typeChars: number; eraseChars: number; fullChars: number; fromLine: number; toLine: number };
  expect(card).toMatchObject({ typeChars: 10, eraseChars: 2, fromLine: 1, toLine: 3 });
  expect(card.fullChars).toBeGreaterThan(100);
  expect(await readDisk(path.join(ws, "fizzbuzz.js"))).toBe(before.replace("function fizzbuzz(n) {", "function fizzbuzz(count) {").replace("i <= n;", "i <= count;"));
});

test("speeds: the voice speaks only at 1×; at every other speed the driver goes on with subtitles only", async ({ page }) => {
  const ws = await freshWorkspace("speeds");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await send(page, "hello there");
  await expect(page.locator("#transcript")).toContainText("You said: hello there.", { timeout: 15_000 });
  await expect.poll(async () => (await utterances(page)).find((u) => u.text.startsWith("You said: hello there"))?.rate).toBe(1);
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 15_000 });
  // 1.25× and 0.75×: subtitles only.
  await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-speed")).toHaveText("1.25×");
  await send(page, "hello faster");
  await expect(page.locator("#transcript")).toContainText("You said: hello faster.", { timeout: 15_000 });
  await expect(status(page)).toHaveText("1.25× · Idle", { timeout: 15_000 });
  await page.locator("#pp-slower").click();
  await page.locator("#pp-slower").click();
  await expect(page.locator("#pp-speed")).toHaveText("0.75×");
  await send(page, "hello slower");
  await expect(page.locator("#transcript")).toContainText("You said: hello slower.", { timeout: 20_000 });
  await expect(status(page)).toHaveText("0.75× · Idle", { timeout: 20_000 });
  expect((await spoken(page)).some((s) => s.startsWith("You said: hello faster") || s.startsWith("You said: hello slower"))).toBe(false);
  for (const x of ["1×", "1.25×", "1.5×", "2×"]) {
    await page.keyboard.press("Alt+Equal");
    await expect(page.locator("#pp-speed")).toHaveText(x);
  }
  await expect(page.locator("#pp-speed")).toHaveText("2×");
  await send(page, "hello again");
  await expect(page.locator("#transcript")).toContainText("You said: hello again.", { timeout: 15_000 });
  await expect(status(page)).toHaveText("2× · Idle", { timeout: 15_000 });
  expect((await spoken(page)).some((s) => s.startsWith("You said: hello again"))).toBe(false);
  // The speed is the session's: it survives a reload.
  await page.reload();
  await expect(page.locator("#pp-speed")).toHaveText("2×");
  // Up to 16× (and no further): the driver still edits, faster, with subtitles only.
  for (const x of ["3×", "4×", "6×", "8×", "12×", "16×", "16×"]) {
    await page.keyboard.press("Alt+Equal");
    await expect(page.locator("#pp-speed")).toHaveText(x);
  }
  await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-speed")).toHaveText("16×");
  const before = (await spoken(page)).length;
  await send(page, "rename n");
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 15_000 }).toContain("function fizzbuzz(count)");
  await expect(status(page)).toHaveText("16× · Idle", { timeout: 15_000 });
  expect((await spoken(page)).length).toBe(before);
  for (const x of ["12×", "8×", "6×", "4×", "3×", "2×", "1.5×", "1.25×", "1×"]) {
    await page.keyboard.press("Alt+Minus");
    await expect(page.locator("#pp-speed")).toHaveText(x);
  }
});

test("thinking: a centred card over the dimmed editor, with a timer, the last action and the reasoning summary", async ({ page }) => {
  const ws = await freshWorkspace("thinking");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await send(page, "think slowly about the edge cases");
  const card = page.locator("#thinking-card");
  await expect(card).toBeVisible({ timeout: 5_000 });
  await expect(page.locator("#editor-area")).toHaveClass(/thinking/);
  await expect(page.locator("#topline")).toBeVisible();
  await expect(page.locator("#tc-title")).toHaveText("Thinking…");
  await expect(page.locator("#tc-time")).toHaveText(/^0:0\d$/);
  // The whole reasoning summary, on the card (not narrated: no subtitle, no voice).
  await expect(page.locator("#tc-reasoning")).toHaveText("Weighing options\nDeciding how to cover the edge cases…");
  await expect(page.locator("#tc-after")).toHaveText(/^after: /);
  // Not a subtitle: the subtitle still shows my message, never the reasoning.
  await expect(page.locator("#subtitle")).not.toContainText("Deciding how to cover");
  // The editor's dimming fades in (0.4 s): capture once it's done, with the card still up.
  await page.waitForTimeout(500);
  await expect(card).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, "16-thinking.png"), animations: "disabled" });
  await expect(card).toBeVisible();
  await expect(page.locator("#transcript")).toContainText("I thought about it", { timeout: 25_000 });
  await expect(card).toBeHidden();
  expect((await spoken(page)).some((t) => t.includes("Weighing") || t.includes("Deciding how to cover"))).toBe(false);
});

test("the agent's question is a centred card (needs you): readable in full, its own scroll past ~40% of the editor, and a Copy button", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const ws = await freshWorkspace("long-question");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await send(page, "ask me a long question");
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 20_000 });
  const card = page.locator("#ask-card");
  const text = page.locator("#ac-text");
  await expect(card).toBeVisible();
  await expect(page.locator("#subtitle")).toBeHidden();
  await expect(text).toContainText("Which of these do you want first?");
  await expect(page.locator('[data-testid="pp-question-icon"] svg')).toHaveCount(1);
  await expect(page.locator("#ac-title")).toHaveText("Needs your input");
  await expect(page.locator('[data-testid="pp-question-card"] [data-testid="pp-subtitle"][data-role="question"]')).toContainText("Which of these");
  const look = await page.evaluate(() => {
    const c = document.getElementById("ask-card")!.getBoundingClientRect();
    const e = document.getElementById("editor")!.getBoundingClientRect();
    const cs = getComputedStyle(document.getElementById("ask-card")!);
    const ts = getComputedStyle(document.getElementById("ac-text")!);
    const tc = getComputedStyle(document.querySelector(".tc-big")!);
    const t = document.getElementById("ac-text")!.getBoundingClientRect();
    return { cx: c.left + c.width / 2, ex: e.left + e.width / 2, border: cs.borderTopColor, color: ts.color, font: ts.fontFamily, thinkingFont: tc.fontFamily, overflowY: ts.overflowY, textHeight: t.height, editor: e.height };
  });
  expect(Math.abs(look.cx - look.ex)).toBeLessThan(4);
  expect(look.border).toBe("rgb(249, 226, 175)");
  expect(look.color).toBe("rgb(255, 255, 255)");
  expect(look.font).toBe(look.thinkingFont);
  expect(look.overflowY).toBe("auto");
  expect(look.textHeight).toBeLessThanOrEqual(look.editor * 0.42);
  // Scrolled to the end, its last sentence is there to read.
  await text.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(text).toContainText("Tell me which one, or say all.");
  await page.screenshot({ path: path.join(SHOTS, "22-long-question.png") });
  // Copy: the question, as text.
  await page.locator("#ac-copy").click();
  await expect(page.locator("#ac-copy")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Before I go on, I want to check a few things[\s\S]*Tell me which one, or say all\.$/);
  // Answered: the card goes; ordinary subtitles keep the 2-line rule.
  await send(page, "fine");
  await expect(card).toBeHidden({ timeout: 15_000 });
  const sub = page.locator("#subtitle");
  await expect(sub).toHaveAttribute("data-role", "agent", { timeout: 15_000 });
  expect(await sub.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-line-clamp"))).toBe("3");
});

test("waiting on a tool shows the card too: the command it runs and for how long", async ({ page }) => {
  const ws = await freshWorkspace("tool-wait");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await send(page, "run sleep 2");
  const card = page.locator("#thinking-card");
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("#tc-title")).toHaveText("Running a command…");
  // What it runs: smaller, dimmer, monospace.
  await expect(page.locator("#tc-detail")).toHaveText("sleep 2");
  const [title, detail] = await Promise.all(["#tc-title", "#tc-detail"].map((sel) => page.locator(sel).evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), font: getComputedStyle(el).fontFamily, color: getComputedStyle(el).color }))));
  expect(detail!.size).toBeLessThan(title!.size);
  expect(detail!.font).toMatch(/mono|Menlo|Consolas/i);
  expect(detail!.color).not.toBe(title!.color);
  await expect(page.locator("#tc-time")).toHaveText(/^0:0\d$/);
  await expect(page.locator("#transcript")).toContainText("Done.", { timeout: 15_000 });
  await expect(card).toBeHidden();
});

test("the ask box grows from 3 to 8 lines, Shift+Enter adds a line, chips sit on their own row above it", async ({ page }) => {
  const ws = await freshWorkspace("askbox");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  const box = ask(page);
  await expect(box).toHaveAttribute("rows", "3");
  const h3 = (await box.boundingBox())!.height;
  await box.focus();
  await page.keyboard.type("first line");
  for (let i = 2; i <= 6; i++) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(`line ${i}`);
  }
  await expect(box).toHaveValue("first line\nline 2\nline 3\nline 4\nline 5\nline 6");
  await expect(box).toHaveAttribute("rows", "6");
  expect((await box.boundingBox())!.height).toBeGreaterThan(h3 + 40);
  for (let i = 7; i <= 11; i++) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(`line ${i}`);
  }
  await expect(box).toHaveAttribute("rows", "8");
  // Selections become chips on a row above the text box.
  await page.locator(".cm-line").nth(1).dblclick();
  await expect(page.locator(".sel-chip")).toHaveCount(1);
  await page.locator(".cm-line").nth(3).dblclick();
  await expect(page.locator(".sel-chip")).toHaveCount(2);
  const chip = (await page.locator(".sel-chip").first().boundingBox())!;
  const ta = (await box.boundingBox())!;
  expect(chip.y + chip.height).toBeLessThanOrEqual(ta.y);
  await page.screenshot({ path: path.join(SHOTS, "17-ask-box.png") });
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(box).toHaveAttribute("rows", "3");
  await expect(page.locator(".sel-chip")).toHaveCount(0);
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator(".msg.navigator").last()).toContainText("line 11");
});

test("voices: Premium and Enhanced first, a voice lab to compare them, and the choice remembered", async ({ page }) => {
  const voices: Voice[] = [
    { name: "Samantha", lang: "en-US" },
    { name: "Daniel", lang: "en-GB" },
    { name: "Zoe (Enhanced)", lang: "en-US" },
    { name: "Evan", lang: "en-US", voiceURI: "com.apple.voice.premium.en-US.Evan" },
    { name: "Ava (Premium)", lang: "en-US" },
    { name: "Bad News", lang: "en-US" },
  ];
  const ws = await freshWorkspace("voices");
  await startSession(page, ws, { cps: 80, voices });
  await scriptedToIdle(page);
  await page.locator('.rail-btn[data-pane="settings"]').click();
  await expect(page.locator("#voice-select option")).toHaveText(["Ava · Premium (en-US)", "Evan · Premium (en-US)", "Zoe · Enhanced (en-US)", "Daniel (en-GB)", "Samantha (en-US)"]);
  await expect(page.locator("#voice-select")).toHaveValue("Ava (Premium)");

  // The voice lab plays the sample in each voice.
  await page.locator("#voice-lab > summary").click();
  await expect(page.locator(".lab-voice")).toHaveCount(5);
  await expect(page.locator('.lab-voice[data-voice="Zoe (Enhanced)"] .badge-q')).toHaveText("Enhanced");
  await page.locator("#lab-text").fill("Testing this voice.");
  await page.locator('.lab-voice[data-voice="Zoe (Enhanced)"] .lab-play').click();
  await expect.poll(async () => (await utterances(page)).at(-1)).toMatchObject({ text: "Testing this voice.", voice: "Zoe (Enhanced)" });
  await page.screenshot({ path: path.join(SHOTS, "18-voice-lab.png") });
  await page.locator('.lab-voice[data-voice="Zoe (Enhanced)"] .lab-use').click();
  await expect(page.locator("#voice-select")).toHaveValue("Zoe (Enhanced)");

  // The choice is remembered and the driver speaks with it.
  await page.reload();
  if (await page.locator("#pane-settings").isHidden()) await page.locator('.rail-btn[data-pane="settings"]').click();
  await expect(page.locator("#voice-select")).toHaveValue("Zoe (Enhanced)");
  await send(page, "hello voice");
  await expect.poll(async () => (await utterances(page)).find((u) => u.text.startsWith("You said: hello voice"))?.voice, { timeout: 15_000 }).toBe("Zoe (Enhanced)");
});

test("every utterance uses the chosen voice: before the voice list has loaded, live, and replayed after a rewind", async ({ page }) => {
  const ws = await freshWorkspace("voice-replay");
  // The voice was chosen earlier; this browser reports its voices only after a moment.
  await page.addInitScript(() => localStorage.setItem("pairspective.voice", "Daniel"));
  await page.addInitScript(installSpeechMocks, { msPerChar: 8, voicesAfterMs: 1500 });
  await page.goto("/");
  await expect(page.locator("#home:visible, #start-screen:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  await page.locator("#task").fill("Build FizzBuzz in JavaScript and run it");
  await page.locator("#workspace-input").fill(ws);
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 40_000 });
  const live = (await utterances(page)).length;
  expect(live).toBeGreaterThan(0);
  // Rewind to the start: past sentences are spoken again, in the same voice.
  await page.locator("#timeline").click({ position: { x: 2, y: 4 } });
  await expect(page.locator("#behind-chip")).toBeVisible();
  await expect.poll(async () => (await utterances(page)).length, { timeout: 15_000 }).toBeGreaterThan(live);
  await page.locator("#behind-chip").click();
  const all = await utterances(page);
  expect(all.filter((u) => u.voice !== "Daniel")).toEqual([]);
});

test("the Settings panel is global (live in other tabs, kept by the server); Follow, the open pane and the change marks stay per tab", async ({ page, context }) => {
  const ws = await freshWorkspace("global-settings");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  const other = await context.newPage();
  await other.addInitScript(installSpeechMocks, { msPerChar: 8 });
  await other.goto(page.url());
  await expect(other.locator("#pp-speed")).toHaveText("1×");
  await expect(other.locator("#pane")).toHaveAttribute("data-pane", "changes");
  // Change them in the first tab (and its own toggles too).
  await page.locator("#follow-btn").click();
  await page.locator("#follow-scroll-btn").click();
  await page.locator('#change-bar .seg-btn[data-view="off"]').click();
  await page.locator('.rail-btn[data-pane="settings"]').click();
  await page.locator("#voice-select").selectOption("Daniel");
  await page.locator("#narrate-btn").click();
  await page.locator("#rate").fill("1.3");
  // The other tab follows the settings, live…
  await other.locator('.rail-btn[data-pane="settings"]').click();
  await expect(other.locator("#voice-select")).toHaveValue("Daniel");
  await expect(other.locator("#narrate-btn")).toHaveAttribute("aria-pressed", "false");
  await expect(other.locator("#rate")).toHaveValue("1.3");
  // …but not the first tab's own toggles, which aren't saved either.
  await expect(other.locator("#follow-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(other.locator("#follow-scroll-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(other.locator('#change-bar .seg-btn[data-view="marks"]')).toHaveAttribute("aria-pressed", "true");
  const saved = (await (await page.request.get("/api/settings", { headers: { "x-pairspective-token": E2E_TOKEN } })).json()) as Record<string, unknown>;
  for (const k of ["followFile", "followScroll", "pane", "changeView", "baseline", "rate"]) expect(saved).not.toHaveProperty(k);
  await other.locator('.rail-btn[data-pane="changes"]').click();
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "settings");
  // A fresh page (its own storage cleared) gets them from the server.
  await other.evaluate(() => localStorage.clear());
  await other.reload();
  await other.locator('.rail-btn[data-pane="settings"]').click();
  await expect(other.locator("#voice-select")).toHaveValue("Daniel");
  await expect(other.locator("#narrate-btn")).toHaveAttribute("aria-pressed", "false");
  // Put them back (the server is shared by the other tests).
  await page.locator("#follow-btn").click();
  await page.locator("#follow-scroll-btn").click();
  await page.locator('#change-bar .seg-btn[data-view="marks"]').click();
  await page.locator("#narrate-btn").click();
  await page.locator("#rate").fill("1");
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await expect(other.locator("#narrate-btn")).toHaveAttribute("aria-pressed", "true");
});

test("away from 1×: Back to 1× (button and Option+0) and a note that the voice is off", async ({ page }) => {
  const ws = await freshWorkspace("normal-speed");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await expect(page.locator("#pp-normal")).toBeHidden();
  await expect(page.locator("#voice-off")).toBeHidden();
  await expect(page.locator("#pp-speed")).toHaveAttribute("title", /the voice only plays at 1×/);
  await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-normal")).toBeVisible();
  await expect(page.getByTestId("pp-voice-off")).toHaveText("Voice off · 1× only");
  await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-speed")).toHaveText("1.5×");
  await page.screenshot({ path: path.join(SHOTS, "24-speed.png"), clip: await page.locator("#player").boundingBox().then((b) => b!) });
  await expect(page.locator("#voice-off")).toHaveAttribute("title", /^The voice only plays at 1×:/);
  await expect(page.locator("#pp-normal")).toHaveAttribute("title", "Back to 1× (⌥0)");
  await page.locator("#pp-normal").click();
  await expect(page.locator("#pp-speed")).toHaveText("1×");
  await expect(page.locator("#pp-normal")).toBeHidden();
  await expect(page.locator("#voice-off")).toBeHidden();
  await page.locator("#pp-slower").click();
  await expect(page.locator("#pp-speed")).toHaveText("0.75×");
  await page.keyboard.press("Alt+Digit0");
  await expect(page.locator("#pp-speed")).toHaveText("1×");
});

test("two tabs on one session: the speed one sets is the speed the other shows and steps from", async ({ page, context }) => {
  const ws = await freshWorkspace("twotabs");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  const other = await context.newPage();
  await other.addInitScript(installSpeechMocks, { msPerChar: 8 });
  await other.goto(page.url());
  await expect(other.locator("#pp-speed")).toHaveText("1×");
  for (let i = 0; i < 3; i++) await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-speed")).toHaveText("2×");
  await expect(other.locator("#pp-speed")).toHaveText("2×");
  await other.locator("#pp-faster").click();
  await expect(other.locator("#pp-speed")).toHaveText("3×");
  await expect(page.locator("#pp-speed")).toHaveText("3×");
  // Back to 1× (new sessions take the latest settings).
  for (let i = 0; i < 4; i++) await other.locator("#pp-slower").click();
  await expect(other.locator("#pp-speed")).toHaveText("1×");
  await expect(page.locator("#pp-speed")).toHaveText("1×");
  await other.close();
});

test("change marks show while the driver is still typing, with the line being typed marked", async ({ page }) => {
  const ws = await freshWorkspace("livemarks");
  await startSession(page, ws, { cps: 15 });
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await expect(page.locator("#fh-marker")).toHaveAttribute("data-marker", "typing", { timeout: 20_000 });
  await expect.poll(async () => (await editorText(page)).split("\n").length, { timeout: 30_000 }).toBeGreaterThan(3);
  // Mid-edit: nothing saved yet, yet the added lines are marked and the caret's line pulses.
  expect(await readDisk(path.join(ws, "fizzbuzz.js"))).toBeNull();
  await expect.poll(() => page.locator(".pp-gutter-add").count(), { timeout: 5_000 }).toBeGreaterThan(1);
  await expect(page.locator(".pp-gutter-typing")).toHaveCount(1);
  await expect(page.locator("#chg-counts")).toHaveText(/^\+\d+ −0 ~0 since session start$/);
  expect(await readDisk(path.join(ws, "fizzbuzz.js"))).toBeNull();
  // Once saved, the pulsing bar goes away and the marks stay.
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 60_000 }).not.toBeNull();
  await expect(page.locator(".pp-gutter-typing")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator(".pp-gutter-add").first()).toBeVisible();
  await page.locator('.rail-btn[data-pane="changes"]').click();
});

const scrollTop = (page: Page) => page.locator(".cm-scroller").evaluate((el) => el.scrollTop);
/** Scrolls the editor by hand (the mouse wheel over it). */
async function wheelEditor(page: Page, dy: number) {
  const box = (await page.locator(".cm-scroller").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.mouse.wheel(0, dy);
}

test("scrolling: while paused nothing scrolls the editor — not seeks, ↺, the timeline or the Changes pane", async ({ page }) => {
  test.setTimeout(240_000);
  const ws = await freshWorkspace("pausedscroll");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await send(page, "write a long file");
  await expect.poll(() => readDisk(path.join(ws, "long.js")), { timeout: 60_000 }).toBe(FAKE_LONG);
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 20_000 });
  await expect(page.locator("#fh-path")).toHaveText("long.js");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "changes");

  // Paused at live: scroll to the top by hand; it stays there.
  await page.keyboard.press("Alt+Space");
  await expect(status(page)).toHaveText("Paused");
  await wheelEditor(page, -100_000);
  await expect.poll(() => scrollTop(page)).toBe(0);
  await page.waitForTimeout(800);
  expect(await scrollTop(page)).toBe(0);
  await expect(page.locator("#follow-scroll-btn")).toHaveAttribute("aria-pressed", "true");

  // Seeks while paused: ↺ (start of this edit), into the middle of its chapter, ⌥←, a Changes row.
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#behind-chip")).toBeVisible();
  await page.waitForTimeout(600);
  expect(await scrollTop(page)).toBe(0);
  const v = await playerView(page);
  const last = v.chapters.at(-1)!;
  const bar = (await page.locator("#timeline").boundingBox())!;
  const mid = last.t + (v.live - last.t) * 0.8;
  await page.locator("#timeline").click({ position: { x: (mid / v.live) * bar.width, y: 4 } });
  await expect.poll(async () => (await editorText(page)).split("\n").length).toBeGreaterThan(60);
  await page.waitForTimeout(600);
  expect(await scrollTop(page)).toBe(0);
  await page.locator("#pp-restart").click();
  await page.waitForTimeout(600);
  expect(await scrollTop(page)).toBe(0);
  await page.locator(".edit-row", { hasText: "A long file" }).click();
  await page.waitForTimeout(600);
  expect(await scrollTop(page)).toBe(0);

  // Scrolled down by hand while paused: a seek keeps that position too.
  await page.locator("#timeline").click({ position: { x: (mid / v.live) * bar.width, y: 4 } });
  await expect.poll(async () => (await editorText(page)).split("\n").length).toBeGreaterThan(60);
  expect(await scrollTop(page)).toBe(0);
  await wheelEditor(page, 600);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(100);
  const there = await scrollTop(page);
  await page.locator("#timeline").click({ position: { x: ((mid + 300) / v.live) * bar.width, y: 4 } });
  await page.waitForTimeout(600);
  expect(await scrollTop(page)).toBe(there);
  await page.keyboard.press("Alt+KeyL");
  await page.waitForTimeout(600);
  expect(await scrollTop(page)).toBe(there);
});

test("Follow scroll: on, the editor scrolls with the driver; a hand scroll doesn't turn it off (the next driver move re-syncs); only its button does", async ({ page }) => {
  test.setTimeout(240_000);
  const ws = await freshWorkspace("followscroll");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await expect(page.locator("#follow-btn")).toContainText("Follow file");
  await expect(page.locator("#follow-scroll-btn")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#speed").evaluate((el) => {
    (el as HTMLInputElement).value = "25";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await send(page, "write a long file");
  // Following: as it types past the screen, the editor scrolls down with it.
  await expect.poll(() => scrollTop(page), { timeout: 60_000 }).toBeGreaterThan(200);
  // A hand scroll while it plays: Follow scroll stays on, and the driver's next move brings the view back.
  await wheelEditor(page, -100_000);
  await expect(page.locator("#follow-scroll-btn")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scrollTop(page), { timeout: 20_000 }).toBeGreaterThan(200);
  // Only the button turns it off: then nothing pulls the view back.
  await page.locator("#follow-scroll-btn").click();
  await expect(page.locator("#follow-scroll-btn")).toHaveAttribute("aria-pressed", "false");
  await wheelEditor(page, -100_000);
  await expect.poll(() => scrollTop(page)).toBe(0);
  const lines = (await editorText(page)).split("\n").length;
  await expect.poll(async () => (await editorText(page)).split("\n").length, { timeout: 20_000 }).toBeGreaterThan(lines + 5);
  expect(await scrollTop(page)).toBe(0);
  // It's remembered across a reload (this tab's own).
  await page.reload();
  await expect(page.locator("#follow-scroll-btn")).toHaveAttribute("aria-pressed", "false");
  // On again: the editor jumps to the driver.
  await page.locator("#follow-scroll-btn").click();
  await expect(page.locator("#follow-scroll-btn")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scrollTop(page), { timeout: 10_000 }).toBeGreaterThan(200);
  // Back to the default typing speed for the next sessions.
  await page.locator("#speed").evaluate((el) => {
    (el as HTMLInputElement).value = "80";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
});

test("the header has two rows: the file and its edit, then the toggles and actions; it wraps on a phone", async ({ page }) => {
  const ws = await freshWorkspace("header");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  const row1 = (await page.locator("#fh-row1").boundingBox())!;
  const row2 = (await page.locator("#change-bar").boundingBox())!;
  expect(row2.y).toBeGreaterThanOrEqual(row1.y + row1.height - 1);
  for (const id of ["#follow-btn", "#follow-scroll-btn", "#chg-baseline", "#chg-prev", "#chg-next", "#open-file-btn", "#sessions-btn"]) {
    const b = (await page.locator(id).boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(row2.y - 1);
  }
  for (const id of ["#follow-btn", "#follow-scroll-btn", "#chg-next", "#open-file-btn", "#sessions-btn"]) await expect(page.locator(`${id} svg`)).toHaveCount(1);
  await page.screenshot({ path: path.join(SHOTS, "19-header.png"), clip: { x: 0, y: 0, width: 1440, height: 120 } });
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("#main")).toHaveAttribute("data-narrow", "true");
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await expect(page.locator("#pane")).toBeHidden();
  const wide = await page.evaluate(() =>
    ["#file-header", "#fh-row1", "#change-bar", "#player", "#ask-form"].filter((id) => {
      const el = document.querySelector(id) as HTMLElement;
      return el.scrollWidth > el.clientWidth + 1;
    }),
  );
  await page.screenshot({ path: path.join(SHOTS, "20-phone.png") });
  expect(wide).toEqual([]);
  await expect(page.locator("#chg-next")).toBeInViewport();
  await expect(page.locator("#sessions-btn")).toBeVisible();
});

test("an edit in the same file never jumps to the end of the file first: the editor goes to the edit's lines", async ({ page }) => {
  const ws = await freshWorkspace("nojump");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await send(page, "write a long file");
  await expect.poll(() => readDisk(path.join(ws, "long.js")), { timeout: 60_000 }).not.toBeNull();
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 30_000 });
  // Back at the top (as a reader would be), then a small change near the top of the same file.
  await page.evaluate(() => (document.querySelector(".cm-scroller") as HTMLElement).scrollTo({ top: 0 }));
  await send(page, "change the top of the long file");
  let max = 0;
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    max = Math.max(max, await page.evaluate(() => (document.querySelector(".cm-scroller") as HTMLElement).scrollTop));
    if ((await readDisk(path.join(ws, "long.js")))?.includes("const line2 = 22;")) break;
    await page.waitForTimeout(40);
  }
  expect(await readDisk(path.join(ws, "long.js"))).toContain("const line2 = 22;");
  expect(max).toBeLessThan(200);
});

test("the command time limit (Settings): saved globally, and a command past it is stopped with the limit in its result", async ({ page, request }) => {
  test.setTimeout(120_000);
  const ws = await freshWorkspace("cmdlimit");
  await startSession(page, ws, { cps: 80 });
  await scriptedToIdle(page);
  await page.locator('.rail-btn[data-pane="settings"]').click();
  await expect(page.locator("#cmd-timeout")).toHaveValue("120");
  await page.locator("#cmd-timeout").fill("5");
  await page.locator("#cmd-timeout").press("Enter");
  await page.locator("#cmd-timeout").blur();
  // Clamped to the 10 s minimum, and global.
  await expect(page.locator("#cmd-timeout")).toHaveValue("10");
  await expect.poll(async () => ((await (await request.get("/api/settings", { headers: { "x-pairspective-token": E2E_TOKEN } })).json()) as { commandTimeoutSec?: number }).commandTimeoutSec).toBe(10);
  await send(page, 'run node -e "setTimeout(() => {}, 30000)"');
  await page.locator('.rail-btn[data-pane="tools"]').click();
  await expect(page.locator('.tool-call[data-tool="run_command"]').last()).toHaveAttribute("title", /TIMED OUT after 10 s \(the navigator's command time limit\)/, { timeout: 40_000 });
});
