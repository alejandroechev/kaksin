import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { resetSettings } from "./settings";
import { FAKE_FIZZBUZZ } from "../src/server/agent/fakeAgent";

const WS_ROOT = path.resolve(".test-workspaces/e2e");
const SHOTS = path.resolve("docs/screenshots");

async function freshWorkspace(name: string): Promise<string> {
  const dir = path.join(WS_ROOT, `${name}-${Date.now()}`);
  await fs.mkdir(dir, { recursive: true });
  // The repo's package.json is ESM; keep the fake driver's CommonJS file runnable.
  await fs.writeFile(path.join(dir, "package.json"), '{ "type": "commonjs" }\n');
  return dir;
}

type Hooks = { __pairspective: { editorText(): string; view(): { behind: boolean; position: number; live: number; paused: boolean; chapters: Array<{ t: number; n: number }> } } };
const editorText = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__pairspective.editorText());
const playerView = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__pairspective.view());
const readDisk = (file: string) => fs.readFile(file, "utf8").catch(() => null);
const fakeLog = async (page: Page) => (await (await page.request.get("/api/fake/log")).json()) as { received: string[]; log: string[] };
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __speech: { spoken: string[] } }).__speech.spoken);

async function setSpeed(page: Page, cps: number) {
  await page.locator("#speed").evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.value = String(v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, cps);
  await expect(page.locator("#speed-label")).toHaveText(`${cps} chars/s`);
}

async function startSession(page: Page, workspace: string, opts: { task?: string; cps?: number; msPerChar?: number; shot?: string } = {}) {
  await page.addInitScript(installSpeechMocks, { msPerChar: opts.msPerChar ?? 8 });
  await page.goto("/");
  await expect(page.locator("#start-model option").first()).toBeAttached();
  // Earlier tests' sessions are listed on the sessions home: start a new one from there.
  await expect(page.locator("#home:visible, #start-screen:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  await expect(page.locator("#start-screen")).toBeVisible();
  await page.locator("#task").fill(opts.task ?? "Build FizzBuzz in JavaScript and run it");
  await setSpeed(page, opts.cps ?? 40);
  if (opts.shot) await page.screenshot({ path: path.join(SHOTS, opts.shot) });
  await page.locator("#workspace-input").fill(workspace);
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await expect(page.locator("#workspace-path")).toHaveAttribute("title", workspace);
}

const status = (page: Page) => page.locator("#player-status");
const ask = (page: Page) => page.locator("#ask-input");
async function send(page: Page, text: string) {
  await ask(page).fill(text);
  await ask(page).press("Enter");
}

/** Clicks along the first chapter until the editor shows the first edit partly typed; returns that text. */
async function seekIntoFirstEdit(page: Page): Promise<string> {
  const v = await playerView(page);
  const start = v.chapters[0]!.t;
  const end = v.chapters[1]?.t ?? v.live;
  const bar = (await page.locator("#timeline").boundingBox())!;
  for (const f of [0.5, 0.4, 0.6, 0.3, 0.7, 0.45, 0.55, 0.35, 0.65, 0.25, 0.75, 0.8, 0.2]) {
    const t = start + (end - start) * f;
    await page.locator("#timeline").click({ position: { x: (t / v.live) * bar.width, y: 4 } });
    await expect(page.locator("#behind-chip")).toBeVisible();
    const text = await editorText(page);
    if (text.length > 0 && text !== FAKE_FIZZBUZZ && FAKE_FIZZBUZZ.startsWith(text)) return text;
  }
  return editorText(page);
}

test.beforeEach(async ({ request }) => {
  await resetSettings(request);
});

test.describe.configure({ mode: "serial" });

test("focus layout: file header, editor with subtitles, player, ask box, rail with Changes; the whole scripted session", async ({ page }) => {
  const ws = await freshWorkspace("layout");
  await startSession(page, ws, { msPerChar: 30 });

  // One file header (no tabs), the editor, the player, the ask box, the rail with Changes open; no terminal or transcript.
  for (const id of ["#file-header", "#editor", "#player", "#ask-form", "#rail"]) await expect(page.locator(id)).toBeVisible();
  await expect(page.locator(".tab")).toHaveCount(0);
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "changes");
  await expect(page.locator("#terminal")).toBeHidden();
  await expect(page.locator("#transcript")).toBeHidden();
  await expect(page.locator("button", { hasText: /^Stop$/ })).toHaveCount(0);
  await expect(page.locator("#player button svg")).toHaveCount(5);

  // The driver greets (a subtitle), then types gradually, its file in the header marked as typing.
  await expect(page.locator("#subtitle")).toContainText("Hi! I'll drive.");
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js", { timeout: 20_000 });
  await expect(page.locator("#fh-marker")).toHaveAttribute("data-marker", "typing");
  // Its card and its explanation come first, then the typing.
  await expect(page.locator("#subtitle")).toContainText(/fizzbuzz function|fifteen first/);
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "agent");
  await expect(page.locator("#edit-card")).toHaveClass(/show/);
  await page.screenshot({ path: path.join(SHOTS, "02-typing-with-subtitles.png") });
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(0);
  const samples: number[] = [];
  for (let i = 0; i < 8; i++) {
    samples.push((await editorText(page)).length);
    await page.waitForTimeout(300);
  }
  expect(new Set(samples).size, `samples ${samples.join(",")}`).toBeGreaterThanOrEqual(5);
  for (let i = 1; i < samples.length; i++) expect(samples[i]!).toBeGreaterThanOrEqual(samples[i - 1]!);
  await expect(page.locator(".pp-agent-caret")).toHaveCount(1);
  await expect(status(page)).toHaveText(/^1× · (Typing|Speaking)$/);

  // Clicking the editor gives the focus back to the ask box.
  await page.locator(".cm-content").click();
  await expect(ask(page)).toBeFocused();

  // Panes: one at a time, pushing the editor; the same icon closes it.
  await page.locator('.rail-btn[data-pane="changes"]').click();
  await expect(page.locator("#pane")).toBeHidden();
  const wide = (await page.locator("#editor").boundingBox())!.width;
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "chat");
  await expect(page.locator("#transcript")).toContainText("Hi! I'll drive.");
  expect((await page.locator("#editor").boundingBox())!.width).toBeLessThan(wide - 200);
  await page.screenshot({ path: path.join(SHOTS, "05-pane-chat.png") });
  await page.locator('.rail-btn[data-pane="settings"]').click();
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "settings");
  for (const id of ["#voice-select", "#rate", "#mute-btn", "#speed", "#model-select", "#workspace-path"]) await expect(page.locator(id)).toBeVisible();
  await expect(page.locator("#voice-select option")).toHaveText(["Daniel (en-GB)", "Samantha (en-US)"]);
  await page.screenshot({ path: path.join(SHOTS, "07-pane-settings.png") });
  await page.locator('.rail-btn[data-pane="settings"]').click();
  await expect(page.locator("#pane")).toBeHidden();

  // The file is saved once typed; the driver asks, and its question stays up until answered.
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 30_000 }).toBe(FAKE_FIZZBUZZ);
  await expect(page.locator("#fh-marker")).toHaveAttribute("data-marker", "", { timeout: 10_000 });
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 20_000 });
  await expect(page.locator("#subtitle")).toContainText("Should I add a little runner");
  await page.waitForTimeout(1500);
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question");
  await expect(status(page)).toHaveText("1× · Waiting for you");
  await send(page, "yes please add the runner");
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", /navigator|agent/);

  // The command shows as a chip under the subtitles; clicking it opens the Tools pane.
  const chip = page.locator("#cmd-chip");
  await expect(chip).toHaveText("node fizzbuzz.js → exit 0", { timeout: 30_000 });
  await expect(page.locator("#pane")).toBeHidden();
  await chip.click();
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "tools");
  await expect(page.locator("#terminal")).toContainText("$ node fizzbuzz.js");
  await expect(page.locator("#terminal")).toContainText("FizzBuzz");
  await expect(page.locator('.tool-call[data-tool="run_command"]')).toContainText("exit code 0");
  await expect(page.locator('.tool-call[data-tool="type_code"]')).toContainText("typed");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 20_000 });
  expect(await readDisk(path.join(ws, "fizzbuzz.js"))).toContain("require.main === module");
  // Speech went through speechSynthesis sentence by sentence.
  expect(await spoken(page)).toContain("Let's run it and check the output.");
  await page.screenshot({ path: path.join(SHOTS, "06-pane-tools.png") });
  await page.locator('.rail-btn[data-pane="tools"]').click();
  await page.screenshot({ path: path.join(SHOTS, "08-finished.png") });

  // The open pane is remembered across reloads.
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await page.reload();
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "chat");
  await expect(page.locator("#transcript")).toContainText("Hi! I'll drive.");
});

test("the player: play/pause, the speed stepper, start of this edit, next edit, live, and the Option keys", async ({ page }) => {
  const ws = await freshWorkspace("player");
  await startSession(page, ws, { cps: 25 });
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(40);
  // No reverse, fast-rewind or fast-forward any more.
  for (const id of ["#pp-rewind", "#pp-forward", "#pp-step-back", "#pp-step-forward"]) await expect(page.locator(id)).toHaveCount(0);

  // ⏯ pauses typing and speech; play resumes.
  await page.locator("#pp-play").click();
  await expect(status(page)).toHaveText("Paused");
  await page.waitForTimeout(300);
  const held = (await editorText(page)).length;
  await page.waitForTimeout(1200);
  expect((await editorText(page)).length).toBe(held);
  await page.locator("#pp-play").click();
  await expect.poll(async () => (await editorText(page)).length).toBeGreaterThan(held);

  // Option+Space does the same, even with the focus in the ask box.
  await ask(page).focus();
  await page.keyboard.press("Alt+Space");
  await expect(status(page)).toHaveText("Paused");
  await expect(ask(page)).toHaveValue("");
  await page.keyboard.press("Alt+Space");
  await expect(status(page)).toHaveText(/^1× · /);

  // The speed stepper: − / + and Option+− / Option+=, through 0.5 … 4.
  await page.locator("#pp-faster").click();
  await expect(page.locator("#pp-speed")).toHaveText("1.25×");
  await page.keyboard.press("Alt+Equal");
  await expect(page.locator("#pp-speed")).toHaveText("1.5×");
  await page.keyboard.press("Alt+Equal");
  await expect(page.locator("#pp-speed")).toHaveText("2×");
  await expect(status(page)).toHaveText(/^2× · (Typing · subtitles only|Speaking · subtitles only|Thinking)$/);
  await page.keyboard.press("Alt+Minus");
  await page.keyboard.press("Alt+Minus");
  await page.locator("#pp-slower").click();
  await expect(page.locator("#pp-speed")).toHaveText("1×");

  // Option+← goes back to the start of this edit: behind live, replaying from its card.
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#behind-chip")).toBeVisible();
  await expect(page.locator("#behind-chip")).toContainText("behind · Back to live");
  await expect(page.locator("#live-time")).toBeHidden();
  const v = await playerView(page);
  expect(v.behind).toBe(true);
  expect(Math.round(v.position)).toBeGreaterThanOrEqual(Math.round(v.chapters[0]!.t));
  await expect(page.locator("#edit-card")).toHaveClass(/show/);
  await expect(page.locator("#ec-title")).toHaveText("Write fizzbuzz");
  await expect(status(page)).toHaveText("1× · Replaying");

  // Option+L, then a click on the timeline (it keeps playing: a replay), and the chip back to live.
  await page.keyboard.press("Alt+KeyL");
  await expect(page.locator("#behind-chip")).toBeHidden();
  await expect(status(page)).toHaveText(/^1× · /);
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 30_000 });
  const before = (await spoken(page)).filter((s) => s.startsWith("Hi! I'll drive.")).length;
  await page.locator("#timeline").click({ position: { x: 2, y: 4 } });
  await expect(page.locator("#behind-chip")).toBeVisible();
  // Played back at 1×, past sentences are spoken again.
  await expect.poll(async () => (await spoken(page)).filter((s) => s.startsWith("Hi! I'll drive.")).length).toBeGreaterThan(before);
  await page.locator("#behind-chip").click();
  await expect(page.locator("#behind-chip")).toBeHidden();

  // Option+→ from the past jumps to the next edit; past the last one, live.
  await send(page, "yes add the runner");
  await expect.poll(async () => (await playerView(page)).chapters.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await page.keyboard.press("Alt+Space");
  await page.locator("#timeline").click({ position: { x: 2, y: 4 } });
  await expect(page.locator("#behind-chip")).toBeVisible();
  await page.keyboard.press("Alt+ArrowRight");
  const chapters = (await playerView(page)).chapters;
  await expect.poll(async () => Math.round((await playerView(page)).position)).toBe(Math.round(chapters[0]!.t));
  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(async () => Math.round((await playerView(page)).position)).toBe(Math.round(chapters[1]!.t));
  // Start of this edit, pressed twice quickly: the edit before.
  await page.locator("#pp-restart").click();
  await page.locator("#pp-restart").click();
  await expect.poll(async () => Math.round((await playerView(page)).position)).toBe(Math.round(chapters[0]!.t));
  await page.keyboard.press("Alt+KeyL");
  await expect(page.locator("#behind-chip")).toBeHidden();
  await expect(status(page)).not.toHaveText("Paused");
});

test("while I'm rewound the driver waits: no tool result, no disk change; at live it continues", async ({ page }) => {
  const ws = await freshWorkspace("hold");
  const file = path.join(ws, "fizzbuzz.js");
  await startSession(page, ws, { cps: 60 });
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(20);
  // Paused, then back to the start of the edit: behind live, and it stays there.
  await page.locator("#pp-play").click();
  await page.locator("#pp-restart").click();
  await expect(page.locator("#behind-chip")).toBeVisible();
  const calls = await page.locator(".tool-call").count();
  const received = (await fakeLog(page)).received.length;
  // At 60 chars/s the file would be done in ~3 s; behind live nothing completes.
  await page.waitForTimeout(4500);
  expect(await readDisk(file)).toBeNull();
  expect(await page.locator(".tool-call").count()).toBe(calls);
  expect((await fakeLog(page)).received.length).toBe(received);
  // The rewound view shows the past, not the live edge.
  await page.locator("#behind-chip").click();
  await expect(page.locator("#behind-chip")).toBeHidden();
  await expect.poll(() => readDisk(file), { timeout: 20_000 }).toBe(FAKE_FIZZBUZZ);

  // A rewind asked for while a command runs waits for it ("Rewind after command finishes…").
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 20_000 });
  await send(page, "no runner, thanks");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  await send(page, "run sleep 2 && echo slept");
  await expect(page.locator("#cmd-chip")).toHaveText("sleep 2 && echo slept …", { timeout: 15_000 });
  await page.locator("#pp-restart").click();
  await expect(status(page)).toHaveText("Rewind after command finishes…");
  await expect(page.locator("#behind-chip")).toBeHidden();
  await expect(page.locator("#behind-chip")).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press("Alt+KeyL");
  await expect(page.locator("#cmd-chip")).toHaveText("sleep 2 && echo slept → exit 0");

  // A navigator who closes the page never leaves the driver held.
  await page.locator("#pp-play").click();
  await expect(status(page)).toHaveText("Paused");
  const page2 = await page.context().newPage();
  await page2.addInitScript(installSpeechMocks, { msPerChar: 8 });
  const sessionUrl = page.url();
  expect(sessionUrl).toMatch(/\/s\/[\w-]+$/);
  await page.close();
  await page2.goto(sessionUrl);
  await send(page2, "thanks");
  await page2.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page2.locator(".msg.agent", { hasText: "You said: thanks" })).toBeVisible({ timeout: 15_000 });
});

test("a question asked while rewound carries what I was viewing, and playback jumps to live", async ({ page }) => {
  const ws = await freshWorkspace("context");
  await startSession(page, ws, { cps: 80 });
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 30_000 });
  await send(page, "yes");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  // Back to the middle of the first edit (paused): the file as it was then.
  await expect(page.locator('.tl-marker[data-kind="question"]').first()).toBeAttached();
  await expect(page.locator('.tl-marker[data-kind="command"]').first()).toBeAttached();
  await page.locator("#pp-play").click();
  const past = await seekIntoFirstEdit(page);
  expect(FAKE_FIZZBUZZ.startsWith(past) && past !== FAKE_FIZZBUZZ && past.length > 0).toBe(true);
  await page.screenshot({ path: path.join(SHOTS, "03-rewound-timeline.png") });
  await send(page, "why did you write it like this?");
  await expect(page.locator("#behind-chip")).toBeHidden();
  await expect(page.locator("#transcript")).toContainText("You said: why did you write it like this?", { timeout: 15_000 });
  const last = (await fakeLog(page)).received.findLast((r) => r.includes("why did you write it like this?"))!;
  expect(last).toContain("[Navigator context]");
  expect(last).toMatch(/They were looking at fizzbuzz\.js, lines? [\d–]+, as it was \d+:\d\d ago/);
  expect(last).toContain("<<<VIEWING fizzbuzz.js");
});

test("selection chips: selected code goes with my next message, including a past version", async ({ page }) => {
  const ws = await freshWorkspace("chips");
  await startSession(page, ws, { cps: 30 });
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(80);
  // Selecting never pauses the driver.
  await page.locator(".cm-line").nth(1).dblclick();
  await expect(page.locator(".sel-chip")).toHaveCount(1);
  await expect(page.locator(".sel-chip").first()).toContainText("fizzbuzz.js:2");
  await expect(status(page)).not.toHaveText("Paused");
  const line1 = page.locator(".cm-line").first();
  await line1.dblclick();
  await expect(page.locator(".sel-chip")).toHaveCount(2);
  // A click without selecting keeps them; ✕ drops one.
  await page.locator(".cm-line").nth(2).click();
  await page.waitForTimeout(400);
  await expect(page.locator(".sel-chip")).toHaveCount(2);
  await page.locator(".sel-chip .chip-x").last().click();
  await expect(page.locator(".sel-chip")).toHaveCount(1);

  // Rewound (paused): a chip says how long ago, and carries that version.
  await page.keyboard.press("Alt+Space");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#behind-chip")).toBeVisible();
  await page.keyboard.press("Alt+Space");
  await expect.poll(async () => (await editorText(page)).length, { timeout: 15_000 }).toBeGreaterThan(30);
  await page.keyboard.press("Alt+Space");
  await page.waitForTimeout(1200);
  await page.locator(".cm-line").first().dblclick();
  await expect(page.locator(".sel-chip")).toHaveCount(2);
  await expect(page.locator(".sel-chip").last()).toContainText(/fizzbuzz\.js:1 \(\d+:\d\d ago\)/);
  await ask(page).fill("what are these for?");
  await page.screenshot({ path: path.join(SHOTS, "04-selection-chips.png") });
  await ask(page).press("Enter");
  await expect(page.locator(".sel-chip")).toHaveCount(0);
  await expect(page.locator("#behind-chip")).toBeHidden();
  await expect.poll(async () => (await fakeLog(page)).received.some((r) => r.includes("what are these for?") && r.includes("<<<SELECTION fizzbuzz.js:2"))).toBe(true);
  const msg = (await fakeLog(page)).received.findLast((r) => r.includes("what are these for?"))!;
  expect(msg).toMatch(/They selected fizzbuzz\.js line 1, as it was \d+:\d\d ago:\n<<<SELECTION fizzbuzz\.js:1\n[^\n]+\nSELECTION>>>/);
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator(".msg.navigator").last()).toContainText("what are these for? — with fizzbuzz.js:2");
});

test("run_command can't write files by hand (refused unrun); files a command changes are steps of their own", async ({ page }) => {
  const ws = await freshWorkspace("guard");
  await startSession(page, ws, { cps: 80 });
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 30_000 });
  await send(page, "skip the runner");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });

  await send(page, "run touch notes.txt");
  await expect(page.locator("#subtitle")).toContainText("That command was refused", { timeout: 15_000 });
  expect(await readDisk(path.join(ws, "notes.txt"))).toBeNull();
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator(".chip.warning")).toContainText("Refused: touch notes.txt");
  await expect(page.locator('.tool-call[data-tool="run_command"]', { hasText: "REFUSED: `touch notes.txt` was NOT run" })).toHaveCount(1);
  await expect(page.locator("#terminal")).not.toContainText("touch notes.txt");

  await expect(status(page)).toHaveText("1× · Idle", { timeout: 15_000 });
  await fs.writeFile(path.join(ws, "writer.js"), "require('fs').writeFileSync('out.txt', 'sneaky')\n");
  await send(page, "run node writer.js");
  // The command's chips give way to its change, a step of its own.
  await expect(page.locator("#fh-path")).toHaveText("out.txt", { timeout: 15_000 });
  await expect(page.locator("#fh-title")).toContainText("Changed by `node writer.js`");
  await expect.poll(() => editorText(page)).toBe("sneaky");
  await expect(page.locator(".chip.warning")).toHaveCount(1);
  await page.locator('.rail-btn[data-pane="tools"]').click();
  await expect(page.locator("#terminal")).toContainText("[changed out.txt]");
  await expect(page.locator('.tool-call[data-tool="run_command"]').last()).toHaveAttribute("title", /Files it changed \(shown to the navigator as steps\): out\.txt \(added\)\./);
  await expect(page.locator('.tool-call[data-tool="run_command"]').last()).not.toHaveAttribute("title", /WARNING/);
});

test("the ask box is the control: typing pauses, Enter interrupts, keeps the partial edit, and resumes", async ({ page }) => {
  const ws = await freshWorkspace("interrupt");
  await startSession(page, ws, { cps: 30 });
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(60);
  await ask(page).type("w");
  await expect(status(page)).toHaveText("Paused");
  const held = (await editorText(page)).length;
  await page.waitForTimeout(800);
  expect((await editorText(page)).length).toBe(held);
  // Clearing the box resumes.
  await ask(page).press("Backspace");
  await expect(status(page)).not.toHaveText("Paused");
  await expect.poll(async () => (await editorText(page)).length).toBeGreaterThan(held);

  await ask(page).type("wait why check fifteen first");
  await expect(status(page)).toHaveText("Paused");
  await ask(page).press("Enter");
  await expect(status(page)).not.toHaveText("Paused");
  const kept = await editorText(page);
  expect(FAKE_FIZZBUZZ.startsWith(kept)).toBe(true);
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 5_000 }).toBe(kept);
  await expect(page.locator("#fh-marker")).toHaveAttribute("data-marker", "unfinished");
  // Its answer is spoken (the subtitle moves on quickly).
  await expect.poll(async () => (await spoken(page)).some((t) => t.includes("You said: wait why check fifteen first")), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => editorText(page), { timeout: 40_000 }).toBe(FAKE_FIZZBUZZ);
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 10_000 }).toBe(FAKE_FIZZBUZZ);
  await expect(page.locator("#fh-marker")).toHaveAttribute("data-marker", "", { timeout: 10_000 });
});

test("the file explorer (⌘P / Ctrl+P): a tree of the workspace, folders to expand, search, open by click and by Enter; Follow returns to the driver's file", async ({ page }) => {
  const ws = await freshWorkspace("explorer");
  await fs.mkdir(path.join(ws, "lib", "deep"), { recursive: true });
  await fs.writeFile(path.join(ws, "lib", "util.js"), "module.exports = {};\n");
  await fs.writeFile(path.join(ws, "lib", "deep", "core.js"), "// core\n");
  await startSession(page, ws, { cps: 25 });
  await expect(page.locator("#fh-marker")).toHaveAttribute("data-marker", "typing", { timeout: 20_000 });
  // Closed by default; ⌘P opens it with its search focused.
  await expect(page.locator("#pane")).not.toHaveAttribute("data-pane", "files");
  await page.keyboard.press("ControlOrMeta+KeyP");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "files");
  await expect(page.locator("#fx-search")).toBeFocused();
  // Folders first, then files; the driver's file marked; folders collapsed.
  const rows = page.locator("#fx-tree .fx-row:not([data-recent])");
  await expect(rows.first()).toHaveAttribute("data-path", "lib");
  await expect(page.locator('.fx-row[data-path="lib"]')).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator('.fx-row.current[data-path="fizzbuzz.js"]').first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, "28-explorer.png") });
  // Expand a folder, then its subfolder, and open a file by click.
  await page.locator('.fx-row[data-path="lib"]').click();
  await expect(page.locator('.fx-row[data-path="lib"]')).toHaveAttribute("aria-expanded", "true");
  await page.locator('.fx-row[data-path="lib/deep"]').click();
  await page.locator('.fx-row[data-path="lib/deep/core.js"]').click();
  await expect(page.locator("#fh-path")).toHaveText("lib/deep/core.js");
  await expect.poll(() => editorText(page)).toBe("// core\n");
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator('.fx-row.current[data-path="lib/deep/core.js"]').first()).toBeVisible();
  // Search: only the matches, their folders open; ↓ and Enter open one; Esc clears, then gives the ask box back.
  await page.locator("#fx-search").fill("util");
  await expect(page.locator('#fx-tree .fx-row[data-kind="file"]')).toHaveCount(1);
  await expect(page.locator('.fx-row[data-path="lib"]')).toHaveAttribute("aria-expanded", "true");
  await page.locator("#fx-search").fill("js");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".fx-row.selected")).toHaveCount(1);
  await page.locator("#fx-search").fill("pkg");
  await expect(page.locator('#fx-tree .fx-row[data-kind="file"]')).toHaveText(["package.json"]);
  await page.keyboard.press("Enter");
  await expect(page.locator("#fh-path")).toHaveText("package.json");
  await expect.poll(() => editorText(page)).toContain('"commonjs"');
  await page.locator("#fx-search").focus();
  await page.keyboard.press("Escape");
  await expect(page.locator("#fx-search")).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(page.locator("#ask-input")).toBeFocused();
  // The header's Open file… opens it too.
  await page.locator('.rail-btn[data-pane="files"]').click();
  await page.locator("#open-file-btn").click();
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "files");
  await page.locator("#follow-btn").click();
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  const before = (await editorText(page)).length;
  expect(FAKE_FIZZBUZZ.startsWith(await editorText(page))).toBe(true);
  await expect.poll(async () => (await editorText(page)).length, { timeout: 10_000 }).toBeGreaterThan(before);
});

test("the file explorer shows recent files first (the agent's and mine), kept after a reload; ⌘F finds in the file", async ({ page }) => {
  const ws = await freshWorkspace("recent");
  await startSession(page, ws, { cps: 80 });
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 30_000 });
  // The agent worked on fizzbuzz.js: it's the Recent group's first file.
  await page.keyboard.press("ControlOrMeta+KeyP");
  const recent = page.locator('.fx-row[data-recent="true"]');
  await expect(page.getByTestId("pp-explorer-group").first()).toHaveText("Recent");
  await expect(recent.first()).toHaveAttribute("data-path", "fizzbuzz.js");
  await expect(page.getByTestId("pp-explorer-group").nth(1)).toHaveText("All files");
  // I open package.json: now it's first.
  await page.locator("#fx-search").fill("pkg");
  await page.keyboard.press("Enter");
  await expect(page.locator("#fh-path")).toHaveText("package.json");
  await page.reload();
  await expect(page.locator("#ask-input")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+KeyP");
  await expect(recent).toHaveCount(2);
  await expect(recent.first()).toHaveAttribute("data-path", "package.json");
  await expect(recent.nth(1)).toHaveAttribute("data-path", "fizzbuzz.js");
  await page.locator("#fx-search").fill("fizz");
  await page.keyboard.press("Enter");
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");

  // Find in file: ⌘F (Ctrl+F) opens CodeMirror's find bar, Enter goes to the next match, Esc closes and gives the ask box back.
  await page.keyboard.press("ControlOrMeta+KeyF");
  await expect(page.locator(".cm-search")).toBeVisible();
  await expect(page.locator(".cm-search input[name=search]")).toBeFocused();
  await page.keyboard.type("Buzz");
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-searchMatch-selected")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-search")).toHaveCount(0);
  await expect(page.locator("#ask-input")).toBeFocused();
});

test("what's said shows in the middle: the agent's sentence (speaker), my message (You), and my message on the thinking card", async ({ page }) => {
  const ws = await freshWorkspace("center");
  await startSession(page, ws, { cps: 25 });
  await expect(page.locator("#say-card")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("pp-speech-card")).toHaveAttribute("data-role", "agent");
  await expect(page.locator("#sc-label")).toHaveText("Speaking");
  await expect(page.getByTestId("pp-speech-icon")).toHaveAttribute("data-icon", "speaking");
  await expect(page.locator('#say-card [data-testid="pp-subtitle"][data-role="agent"]')).not.toBeEmpty();
  // No strip at the bottom: the sentence is in the card in the middle of the editor.
  const pos = await page.evaluate(() => {
    const c = document.getElementById("say-card")!.getBoundingClientRect();
    const e = document.getElementById("editor")!.getBoundingClientRect();
    return { cy: c.top + c.height / 2, ey: e.top + e.height / 2, eh: e.height };
  });
  expect(Math.abs(pos.cy - pos.ey)).toBeLessThan(pos.eh * 0.12);
  // While it types, the line being typed is never under the card.
  const clear = async () =>
    page.evaluate(() => {
      const card = ["say-card", "thinking-card", "ask-card"].map((id) => document.getElementById(id)!).find((el) => !el.hidden);
      const caret = document.querySelector(".pp-agent-caret");
      if (!card || !caret) return true;
      const a = caret.getBoundingClientRect();
      const b = card.getBoundingClientRect();
      return a.bottom <= b.top + 1 || a.top >= b.bottom - 1;
    });
  for (let i = 0; i < 8; i++) {
    expect(await clear()).toBe(true);
    await page.waitForTimeout(400);
  }
  await expect(page.locator("#subtitle")).toHaveAttribute("data-role", "question", { timeout: 40_000 });
  await send(page, "skip the runner");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
  await send(page, "think slowly about the edge cases");
  await expect(page.locator("#thinking-card")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("pp-thinking-you")).toHaveText("You: “think slowly about the edge cases”");
  await expect(page.locator("#say-card")).toBeHidden();
  await expect(page.locator("#transcript")).toContainText("I thought about it", { timeout: 25_000 });
});

test("narrow window: an open pane overlays the editor instead of narrowing it", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 700 });
  const ws = await freshWorkspace("narrow");
  await startSession(page, ws, { cps: 25 });
  await expect(page.locator("#main")).toHaveAttribute("data-narrow", "true");
  const wide = (await page.locator("#editor").boundingBox())!.width;
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator("#pane")).toBeVisible();
  expect((await page.locator("#editor").boundingBox())!.width).toBe(wide);
});

test("no speech input: no mic, hands-free or dictate controls; text typed into the ask box (as an OS dictation tool would) pauses and sends", async ({ page }) => {
  const ws = await freshWorkspace("no-stt");
  await startSession(page, ws, { cps: 20, msPerChar: 70 });
  for (const id of ["#mic-btn", "#handsfree-btn", "#task-mic"]) await expect(page.locator(id)).toHaveCount(0);
  // The app never starts speech recognition.
  expect(await page.evaluate(() => (window as unknown as { __speech: { starts: number } }).__speech.starts)).toBe(0);
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(20);
  // An external dictation tool types into the focused ask box: the first character pauses, Enter sends.
  await expect(ask(page)).toBeFocused();
  await page.keyboard.insertText("hold on");
  await expect(status(page)).toHaveText("Paused");
  await page.keyboard.insertText(" a second");
  await page.keyboard.press("Enter");
  await expect(ask(page)).toHaveValue("");
  await expect(status(page)).not.toHaveText("Paused");
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator(".msg.navigator", { hasText: "hold on a second" })).toBeVisible();
});

test("a browser without speech synthesis shows a banner; subtitles and typing still work", async ({ page }) => {
  await page.addInitScript(installSpeechMocks, { removeSynthesis: true });
  await page.goto("/");
  await expect(page.locator("#banner")).toContainText("doesn't support speech synthesis");
  await expect(page.locator("#banner")).not.toContainText("recognition");
  await expect(page.locator("#task")).toBeEditable();
});
