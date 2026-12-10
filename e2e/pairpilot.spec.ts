import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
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

const editorText = (page: Page) => page.evaluate(() => (window as unknown as { __pairpilot: { editorText(): string } }).__pairpilot.editorText());

async function setSpeed(page: Page, cps: number) {
  await page.locator("#speed").evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.value = String(v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, cps);
  await expect(page.locator("#speed-label")).toHaveText(`${cps} cps`);
}

async function startSession(page: Page, workspace: string, task = "Build FizzBuzz in JavaScript", cps = 40, msPerChar = 8) {
  await page.addInitScript(installSpeechMocks, { msPerChar });
  await page.goto("/");
  await expect(page.locator("#start-model option").first()).toBeAttached();
  // A previous session is still on the server: the UI resumes it; open the start screen.
  if (await page.locator("#start-screen").isHidden()) await page.locator("#new-btn").click();
  await expect(page.locator("#start-screen")).toBeVisible();
  await page.locator("#task").fill(task);
  await page.locator("#workspace-input").fill(workspace);
  if (cps === 0) {
    await setSpeed(page, 18);
    await page.locator("#instant-btn").dispatchEvent("click");
    await expect(page.locator("#speed-label")).toHaveText("instant");
  } else await setSpeed(page, cps);
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await expect(page.locator("#workspace-path")).toHaveText(workspace);
}

/** Simulate push-to-talk: hold Space, speak, release. */
async function speak(page: Page, text: string) {
  await page.locator("#editor").hover();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.down("Space");
  await expect(page.locator("#mic-btn")).toHaveClass(/listening/);
  await page.evaluate((t) => (window as unknown as { __speech: { say(t: string): void } }).__speech.say(t), text);
  await page.keyboard.up("Space");
  await expect(page.locator("#mic-btn")).not.toHaveClass(/listening/);
}

const transcript = (page: Page) => page.locator("#transcript");

test.describe.configure({ mode: "serial" });

test("start screen → code typed gradually, explained, saved; ask_navigator answered by voice; command runs", async ({ page }) => {
  const ws = await freshWorkspace("happy");
  await page.addInitScript(installSpeechMocks, { msPerChar: 8 });
  await page.goto("/");
  await page.locator("#task").fill("Build FizzBuzz in JavaScript and run it");
  await page.screenshot({ path: path.join(SHOTS, "01-start-screen.png") });
  await page.locator("#workspace-input").fill(ws);
  await setSpeed(page, 40);
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();

  // The agent greets first (spoken), then starts typing.
  await expect(transcript(page)).toContainText("Hi! I'll drive.");
  await expect(page.locator("#editor-path")).toHaveText("fizzbuzz.js");

  // Code appears gradually: sample the editor length repeatedly and watch it grow.
  const samples: number[] = [];
  for (let i = 0; i < 8; i++) {
    samples.push((await editorText(page)).length);
    await page.waitForTimeout(350);
  }
  const distinct = new Set(samples).size;
  expect(distinct, `samples ${samples.join(",")}`).toBeGreaterThanOrEqual(5);
  for (let i = 1; i < samples.length; i++) expect(samples[i]!).toBeGreaterThanOrEqual(samples[i - 1]!);
  expect(samples[samples.length - 1]!).toBeLessThan(FAKE_FIZZBUZZ.length);
  expect(samples[samples.length - 1]! - samples[0]!).toBeGreaterThan(20);

  await expect(page.locator("#status-pill")).toHaveAttribute("data-status", /typing|speaking/);
  await expect(transcript(page)).toContainText("I'm writing the fizzbuzz function");
  await expect(page.locator(".chip", { hasText: "✎ typing fizzbuzz.js" })).toBeVisible();
  await expect(page.locator(".pp-agent-caret")).toHaveCount(1);
  await page.screenshot({ path: path.join(SHOTS, "02-mid-typing.png") });

  // Saved to disk at the end of the edit.
  await expect.poll(() => editorText(page), { timeout: 30_000 }).toBe(FAKE_FIZZBUZZ);
  await expect.poll(() => fs.readFile(path.join(ws, "fizzbuzz.js"), "utf8").catch(() => ""), { timeout: 15_000 }).toBe(FAKE_FIZZBUZZ);
  await expect(page.locator("#file-list li", { hasText: "fizzbuzz.js" })).toBeVisible();

  // ask_navigator: answer by voice.
  await expect(page.locator("#status-text")).toHaveText("Waiting for you", { timeout: 20_000 });
  await expect(transcript(page)).toContainText("Should I add a little runner");
  await speak(page, "yes please add the runner");
  await expect(page.locator(".msg.navigator", { hasText: "yes please add the runner" })).toBeVisible();

  // replace_code: highlighted, retyped; then run_command output in the terminal.
  await expect(page.locator(".chip", { hasText: "✎ editing fizzbuzz.js" })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#terminal")).toContainText("$ node fizzbuzz.js", { timeout: 30_000 });
  await expect(page.locator("#terminal")).toContainText("FizzBuzz");
  await expect(page.locator("#terminal")).toContainText("[exit 0]");
  await expect(transcript(page)).toContainText("Done. FizzBuzz is in fizzbuzz dot js");
  await expect(page.locator("#status-text")).toHaveText("Idle", { timeout: 20_000 });
  expect(await fs.readFile(path.join(ws, "fizzbuzz.js"), "utf8")).toContain("require.main === module");
  // Speech was really "spoken" through speechSynthesis, sentence by sentence.
  const spoken = await page.evaluate(() => (window as unknown as { __speech: { spoken: string[] } }).__speech.spoken);
  expect(spoken).toContain("Let's run it and check the output.");
  await page.screenshot({ path: path.join(SHOTS, "04-finished.png") });
});

test("interrupting mid-typing by voice stops typing, keeps and saves the partial edit, answers, then finishes it", async ({ page }) => {
  const ws = await freshWorkspace("interrupt");
  await startSession(page, ws, "Build FizzBuzz", 30);
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(60);

  await speak(page, "wait why do you check fifteen first");
  await expect(page.locator(".msg.interrupt")).toContainText("wait why do you check fifteen first");
  // Typing stopped, and what was typed so far stays in the editor and is saved to disk.
  const kept = await editorText(page);
  expect(kept.length).toBeGreaterThan(60);
  expect(FAKE_FIZZBUZZ.startsWith(kept)).toBe(true);
  await expect.poll(() => fs.readFile(path.join(ws, "fizzbuzz.js"), "utf8").catch(() => ""), { timeout: 5_000 }).toBe(kept);

  // The agent answers (spoken) …
  await expect(page.locator(".msg.agent", { hasText: "You said: wait why do you check fifteen first" })).toBeVisible();
  // … while the partial code stays put.
  expect((await editorText(page)).startsWith(kept)).toBe(true);
  await page.screenshot({ path: path.join(SHOTS, "03-interruption.png") });
  // … then finishes the edit from where it stopped (it never shrinks back to empty).
  await expect.poll(() => editorText(page), { timeout: 40_000 }).toBe(FAKE_FIZZBUZZ);
  await expect.poll(() => fs.readFile(path.join(ws, "fizzbuzz.js"), "utf8").catch(() => ""), { timeout: 10_000 }).toBe(FAKE_FIZZBUZZ);
});

test("files mid-work show in the file list: the new file being typed, then an unfinished one after an interruption", async ({ page }) => {
  const ws = await freshWorkspace("workfiles");
  await startSession(page, ws, "Build FizzBuzz", 30);
  const item = page.locator('#file-list li[data-path="fizzbuzz.js"]');
  // Not on disk yet, but listed as being typed.
  await expect(item).toHaveClass(/editing/, { timeout: 20_000 });
  await expect(item).toHaveClass(/virtual/);
  await expect(fs.stat(path.join(ws, "fizzbuzz.js"))).rejects.toThrow();
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(30);

  // Navigate away to a real file and back to the virtual one: its live content is there and still growing.
  await page.locator('#file-list li[data-path="package.json"]').click();
  await expect(page.locator("#editor-path")).toHaveText("package.json");
  await expect.poll(() => editorText(page)).toContain('"commonjs"');
  await item.click();
  await expect(page.locator("#editor-path")).toHaveText("fizzbuzz.js");
  const before = (await editorText(page)).length;
  expect(FAKE_FIZZBUZZ.startsWith(await editorText(page))).toBe(true);
  await expect.poll(async () => (await editorText(page)).length, { timeout: 10_000 }).toBeGreaterThan(before);
  await page.screenshot({ path: path.join(SHOTS, "05-file-being-typed.png") });

  // An interruption saves the partial file and marks it unfinished until the driver completes it.
  await speak(page, "hold on why fifteen");
  await expect(item).toHaveClass(/unfinished/);
  await expect(item).not.toHaveClass(/virtual/);
  // While the driver appends the rest it shows as being typed; once saved it is a plain file again.
  await expect(item).toHaveClass(/editing/, { timeout: 20_000 });
  await expect(item).not.toHaveClass(/editing|unfinished/, { timeout: 40_000 });
  expect(await fs.readFile(path.join(ws, "fizzbuzz.js"), "utf8")).toBe(FAKE_FIZZBUZZ);
});

test("typed questions use the same path: answer ask_navigator, then talk to an idle agent", async ({ page }) => {
  const ws = await freshWorkspace("text");
  await startSession(page, ws, "Build FizzBuzz", 0);
  await expect(page.locator("#status-text")).toHaveText("Waiting for you", { timeout: 30_000 });
  await page.locator("#ask-input").fill("sure, go ahead");
  await page.locator("#ask-input").press("Enter");
  await expect(page.locator(".msg.navigator", { hasText: "sure, go ahead" })).toBeVisible();
  await expect(page.locator("#terminal")).toContainText("[exit 0]", { timeout: 30_000 });
  await expect(page.locator("#status-text")).toHaveText("Idle", { timeout: 20_000 });

  await page.locator("#ask-input").fill("thanks, what did we build?");
  await page.locator("#ask-input").press("Enter");
  await expect(page.locator(".msg.agent", { hasText: "You said: thanks, what did we build?" })).toBeVisible();
  await expect(page.locator("#status-text")).toHaveText("Idle", { timeout: 20_000 });
});

test("Stop aborts the turn: typing halts, edit rolled back, nothing written", async ({ page }) => {
  const ws = await freshWorkspace("stop");
  await startSession(page, ws, "Build FizzBuzz", 25);
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(30);
  await page.locator("#stop-btn").click();
  await expect(transcript(page)).toContainText("Stopped by the navigator.");
  await expect.poll(() => editorText(page), { timeout: 5_000 }).toBe("");
  await expect(page.locator("#status-text")).toHaveText("Idle", { timeout: 10_000 });
  await page.waitForTimeout(1200);
  expect(await editorText(page)).toBe("");
  await expect(fs.stat(path.join(ws, "fizzbuzz.js"))).rejects.toThrow();
});

test("Pause holds typing and Resume continues", async ({ page }) => {
  const ws = await freshWorkspace("pause");
  await startSession(page, ws, "Build FizzBuzz", 30);
  await expect.poll(async () => (await editorText(page)).length, { timeout: 20_000 }).toBeGreaterThan(20);
  await page.locator("#pause-btn").click();
  await expect(page.locator("#status-text")).toHaveText("Paused");
  await page.waitForTimeout(300);
  const held = (await editorText(page)).length;
  await page.waitForTimeout(1000);
  expect((await editorText(page)).length).toBe(held);
  await page.locator("#pause-btn").click();
  await expect(page.locator("#pause-btn")).toHaveText("Pause");
  await expect.poll(async () => (await editorText(page)).length, { timeout: 10_000 }).toBeGreaterThan(held);
  await page.locator("#stop-btn").click();
});

test("hands-free: the agent's own voice is ignored, real speech barges in", async ({ page }) => {
  const ws = await freshWorkspace("handsfree");
  await startSession(page, ws, "Build FizzBuzz", 20, 70);
  await page.locator("#handsfree-btn").click();
  await expect(page.locator("#handsfree-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#mic-btn")).toHaveClass(/listening/);
  // Wait until the agent is speaking its typing explanation.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __speech: { speaking: boolean } }).__speech.speaking), { timeout: 20_000 }).toBe(true);
  await expect(transcript(page)).toContainText("I'm writing the fizzbuzz function");
  // Echo of the agent's TTS picked up by the mic: must be ignored.
  await page.evaluate(() => (window as unknown as { __speech: { say(t: string): void } }).__speech.say("I'm writing the fizzbuzz function"));
  await page.waitForTimeout(1300);
  await expect(page.locator(".msg.navigator", { hasText: "I'm writing the fizzbuzz function" })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __speech: { speaking: boolean } }).__speech.speaking)).toBe(true);
  // Real speech while the agent talks → barge-in (TTS cancelled) and interruption after silence.
  const cancelsBefore = await page.evaluate(() => (window as unknown as { __speech: { cancels: number } }).__speech.cancels);
  await page.evaluate(() => (window as unknown as { __speech: { say(t: string): void } }).__speech.say("hold on use a switch statement"));
  await expect.poll(() => page.evaluate(() => (window as unknown as { __speech: { cancels: number } }).__speech.cancels)).toBeGreaterThan(cancelsBefore);
  await expect(page.locator(".msg.navigator", { hasText: "hold on use a switch statement" })).toBeVisible();
  await expect(page.locator(".msg.interrupt")).toContainText("hold on use a switch statement");
  await page.locator("#handsfree-btn").click();
  await page.locator("#stop-btn").click();
});

test("unsupported browser shows a banner and typing still works", async ({ page }) => {
  await page.addInitScript(installSpeechMocks, { removeRecognition: true });
  await page.goto("/");
  await expect(page.locator("#banner")).toContainText("doesn't support speech recognition");
  await expect(page.locator("#mic-btn")).toBeDisabled();
  await expect(page.locator("#task")).toBeEditable();
});
