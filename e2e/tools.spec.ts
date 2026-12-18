/**
 * The backend's own tools, routed through Pairspective (the fake driver plays an SDK's part):
 * a web tool as a timeline step, a built-in edit typed in the shared editor, the backend's
 * shell mirrored in the terminal with the files it changed as steps.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { resetSettings } from "./settings";

const WS_ROOT = path.resolve(".test-workspaces/e2e");
type View = { behind: boolean; live: number; chapters: Array<{ t: number; card: { title: string; path: string } }> };
type Hooks = { __pairspective: { editorText(): string; view(): View } };
const editorText = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__pairspective.editorText());
const playerView = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__pairspective.view());
const fakeLog = async (page: Page) => (await (await page.request.get("/api/fake/log")).json()) as { received: string[] };
const readDisk = (file: string) => fs.readFile(file, "utf8").catch(() => null);
const status = (page: Page) => page.locator("#player-status");
const ask = (page: Page) => page.locator("#ask-input");

test.beforeEach(async ({ request }) => {
  await resetSettings(request);
});
test.describe.configure({ mode: "serial" });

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

test("a web tool is a timeline step: the card's label while it runs, its arguments and result, there on rewind", async ({ page }) => {
  await idleSession(page, "tool-web");
  await send(page, "search the web for fizzbuzz history");
  await expect(page.locator("#tc-title")).toHaveText("Searching…", { timeout: 10_000 });
  await expect(page.locator("#tc-detail")).toHaveText("fizzbuzz history");
  await expect(page.locator("#tool-step-chip")).toHaveText("Searching the web…");
  await expect(page.locator("#tool-step-chip")).toContainText("web_search →", { timeout: 10_000 });
  await expect(page.locator("#tool-step-chip")).toHaveAttribute("title", /web_search \{"query":"fizzbuzz history"\}\n→ 3 results/);
  await expect(page.locator('.tl-marker[data-kind="tool"]')).toHaveCount(1);
  await page.locator('.rail-btn[data-pane="tools"]').click();
  await expect(page.locator('.tool-call[data-tool="web_search"]')).toContainText("3 results");
  // Rewound to the marker: the step is there, with its result.
  await page.locator('.tl-marker[data-kind="tool"]').click();
  await expect(page.locator("#behind-chip")).toBeVisible();
  await expect(page.locator("#tool-step-chip")).toContainText("web_search → 3 results");
});

test("the backend's own file edit is typed in the shared editor (a chapter with marks), and it's told not to retry", async ({ page }) => {
  const ws = await idleSession(page, "tool-edit");
  await send(page, "use the built-in edit");
  await expect.poll(() => readDisk(path.join(ws, "fizzbuzz.js")), { timeout: 20_000 }).toContain("const out = []; // the values, in order");
  await expect.poll(async () => (await fakeLog(page)).received.some((r) => r.startsWith("Applied in the navigator's shared editor (typed live)") && /do not retry/.test(r))).toBe(true);
  expect((await playerView(page)).chapters.at(-1)!.card.title).toBe("Commenting the array, with my built-in editor");
  await expect.poll(() => editorText(page)).toContain("// the values, in order");
  await expect(page.locator(".pp-gutter-mark").first()).toBeVisible();
});

test("the backend's own shell: its output in the terminal, and each file it changed a step with marks", async ({ page }) => {
  const ws = await idleSession(page, "tool-bash");
  await send(page, "bash echo hello from bash && printf 'made by bash\\n' > made.txt");
  // (Its chip gives way to the change step as soon as it ends, so the terminal is where to look.)
  await page.locator('.rail-btn[data-pane="tools"]').click();
  await expect(page.locator("#terminal")).toContainText("hello from bash", { timeout: 15_000 });
  await expect(page.locator("#terminal")).toContainText("[changed made.txt]");
  expect(await readDisk(path.join(ws, "made.txt"))).toBe("made by bash\n");
  await expect.poll(async () => (await playerView(page)).chapters.map((c) => c.card.path)).toContain("made.txt");
  expect((await playerView(page)).chapters.at(-1)!.card.title).toMatch(/^Changed by `echo hello from bash/);
  await expect.poll(() => editorText(page)).toBe("made by bash\n");
  await expect(page.locator(".pp-gutter-mark").first()).toBeVisible();
});

test("delete_file: the deleted file is a step in the Changes pane; rewinding before it shows the file again", async ({ page }) => {
  const ws = await idleSession(page, "tool-delete");
  await fs.writeFile(path.join(ws, "old.js"), "const old = true;\n");
  await send(page, "delete old.js");
  await expect.poll(() => readDisk(path.join(ws, "old.js")), { timeout: 15_000 }).toBeNull();
  await expect.poll(async () => (await playerView(page)).chapters.at(-1)?.card.title).toBe("Deleted `old.js`");
  await expect(page.locator("#history-note")).toHaveText("old.js was deleted.");
  await expect(page.locator("#fh-path")).toHaveText("old.js");
  await expect(page.locator('.edit-row[data-path="old.js"]')).toContainText("Deleted `old.js`");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 15_000 });
  // Rewound to the deletion's card, the file is there again; at live it's gone.
  await page.keyboard.press("Alt+Space");
  await page.locator(".edit-row", { hasText: "Deleted `old.js`" }).click();
  await expect.poll(async () => (await playerView(page)).behind).toBe(true);
  await expect.poll(() => editorText(page)).toBe("const old = true;\n");
  await expect(page.locator("#history-note")).toBeHidden();
  await page.keyboard.press("Alt+KeyL");
  await expect(page.locator("#history-note")).toHaveText("old.js was deleted.");
  expect(await editorText(page)).toBe("");
});

test("show_file: the agent points at lines (outlined), a step, no chapter; a rewind shows it again", async ({ page }) => {
  await idleSession(page, "tool-show");
  const chapters = (await playerView(page)).chapters.length;
  await send(page, "show me fizzbuzz.js lines 4-6");
  await expect(page.locator(".pp-target")).toHaveCount(3, { timeout: 15_000 });
  await expect(page.locator(".pp-target-first")).toContainText('if (i % 15 === 0) out.push("FizzBuzz");');
  await expect(page.locator("#fh-path")).toHaveText("fizzbuzz.js");
  await page.locator('.rail-btn[data-pane="tools"]').click();
  await expect(page.locator('.tool-call[data-tool="show_file"]').last()).toContainText("showing fizzbuzz.js lines 4–6");
  expect((await playerView(page)).chapters.length).toBe(chapters);
  // The say that follows ("That's what I meant.") keeps the outline up.
  await expect(page.locator("#transcript")).toContainText("That's what I meant.", { timeout: 15_000 });
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 15_000 });
  await expect(page.locator(".pp-target")).toHaveCount(3);
  // A little more session after it, so the timeline has room to seek back into it.
  await send(page, "thanks, that helps a lot with understanding the loop");
  await expect(page.locator("#transcript")).toContainText("Got it, thanks.", { timeout: 15_000 });
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 15_000 });
  // Rewound into the explanation, the outline is back.
  await page.locator('.rail-btn[data-pane="tools"]').click();
  await page.keyboard.press("Alt+Space");
  const v = (await page.evaluate(() => (window as unknown as { __pairspective: { view(): { live: number; markers: Array<{ t: number; kind: string; label: string }> } } }).__pairspective.view()));
  const shownAt = v.markers.filter((m) => m.kind === "tool" && m.label.startsWith("show_file")).at(-1)!.t;
  for (const after of [300, 150, 600, 50, 1000]) {
    // (The "behind" chip appears after the first seek and narrows the timeline: measure each time.)
    const bar = (await page.locator("#timeline").boundingBox())!;
    await page.mouse.click(bar.x + Math.min(bar.width - 1, ((shownAt + after) / v.live) * bar.width), bar.y + 4);
    await page.waitForTimeout(400);
    if ((await page.locator(".pp-target").count()) === 3) break;
  }
  await expect(page.locator(".pp-target")).toHaveCount(3);
});
