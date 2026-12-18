/** The keyboard: every main action keyboard-only, rebinding in the Shortcuts pane; and no selection chips at the wheel. */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { E2E_TOKEN, resetSettings } from "./settings";

const SHOTS = path.resolve("docs/screenshots");

const WS_ROOT = path.resolve(".test-workspaces/e2e");
const status = (page: Page) => page.locator("#player-status");
const ask = (page: Page) => page.locator("#ask-input");

test.beforeEach(async ({ request }) => {
  await resetSettings(request);
});
test.describe.configure({ mode: "serial" });

async function idleSession(page: Page, name: string): Promise<void> {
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
  await ask(page).fill("no runner, thanks");
  await ask(page).press("Enter");
  await expect(status(page)).toHaveText("1× · Idle", { timeout: 40_000 });
}

test("at the wheel, selecting code is editing: no selection chips (not even one made just before taking it)", async ({ page }) => {
  await idleSession(page, "sc-wheel");
  // Selected just before taking the wheel: the chip it was about to become is dropped.
  await page.locator(".cm-line").nth(1).dblclick();
  await page.keyboard.press("Alt+KeyH");
  await expect(page.locator("#wheel-text")).toHaveText("You're driving — the agent is waiting. Hand back when done.");
  await page.waitForTimeout(600);
  await expect(page.locator(".sel-chip")).toHaveCount(0);
  // Selecting while driving: none either.
  await page.locator(".cm-line").nth(2).dblclick();
  await page.waitForTimeout(600);
  await expect(page.locator(".sel-chip")).toHaveCount(0);
  // At the wheel the player's keys are the editor's: Option+Space doesn't pause anything.
  await page.keyboard.press("Alt+KeyH");
  await expect(page.locator("#wheel-btn")).toHaveText("Take the wheel");
});

test("keyboard only: panes, follow toggles, marks and baseline, mute, chips, focus, the player; rebinding in the Shortcuts pane", async ({ page }) => {
  await idleSession(page, "sc-keys");
  // Panes toggle (open, or close if open).
  await page.keyboard.press("Shift+Alt+KeyT");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "chat");
  await page.keyboard.press("Shift+Alt+KeyR");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "tools");
  await page.keyboard.press("Alt+Comma");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "settings");
  await page.keyboard.press("Shift+Alt+KeyD");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "changes");
  await page.keyboard.press("Shift+Alt+KeyD");
  await expect(page.locator("#pane")).toBeHidden();
  await page.keyboard.press("Alt+Slash");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "shortcuts");
  await expect(page.locator('.sc-row[data-action="followFile"] .sc-key')).toHaveText("⇧⌥F");
  // Follow file / scroll, marks (cycle), baseline (cycle), mute.
  await page.keyboard.press("Shift+Alt+KeyF");
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Shift+Alt+KeyF");
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Shift+Alt+KeyS");
  await expect(page.locator("#follow-scroll-btn")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Shift+Alt+KeyS");
  await page.keyboard.press("Shift+Alt+KeyM");
  await expect(page.locator('#change-bar .seg-btn[data-view="diff"]')).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Shift+Alt+KeyM");
  await expect(page.locator('#change-bar .seg-btn[data-view="off"]')).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Shift+Alt+KeyM");
  await expect(page.locator('#change-bar .seg-btn[data-view="marks"]')).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Shift+Alt+KeyB");
  await expect(page.locator("#chg-baseline")).toHaveValue("message");
  await page.keyboard.press("Shift+Alt+KeyB");
  await page.keyboard.press("Shift+Alt+KeyB");
  await expect(page.locator("#chg-baseline")).toHaveValue("session");
  await page.keyboard.press("Shift+Alt+KeyV");
  await expect(page.locator("#mute-btn")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Shift+Alt+KeyV");
  await expect(page.locator("#mute-btn")).toHaveAttribute("aria-pressed", "false");
  // Chips: ⌥K drops the last one.
  await page.locator(".cm-line").nth(1).dblclick();
  await expect(page.locator(".sel-chip")).toHaveCount(1);
  await page.locator(".cm-line").nth(2).dblclick();
  await expect(page.locator(".sel-chip")).toHaveCount(2);
  await page.keyboard.press("Shift+Alt+KeyK");
  await expect(page.locator(".sel-chip")).toHaveCount(1);
  // Focus: the editor, then the ask box.
  await page.keyboard.press("Shift+Alt+KeyW");
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.press("Shift+Alt+KeyA");
  await expect(ask(page)).toBeFocused();
  // The player.
  await page.keyboard.press("Alt+Equal");
  await expect(page.locator("#pp-speed")).toHaveText("1.25×");
  await page.keyboard.press("Alt+Minus");
  await expect(page.locator("#pp-speed")).toHaveText("1×");
  await page.keyboard.press("Alt+Space");
  await expect(status(page)).toHaveText("Paused");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#behind-chip")).toBeVisible();
  // Live plays again.
  await page.keyboard.press("Alt+KeyL");
  await expect(page.locator("#behind-chip")).toBeHidden();
  await expect(status(page)).not.toHaveText("Paused");
  await page.keyboard.press("ControlOrMeta+KeyP");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "files");
  await expect(page.locator("#fx-search")).toBeFocused();
  await page.keyboard.press("Escape");
  // Back to the Shortcuts pane (⌘P switched to the file explorer).
  await page.keyboard.press("Alt+Slash");
  await expect(page.locator("#pane")).toHaveAttribute("data-pane", "shortcuts");
  await expect(page.locator("#follow-btn")).toHaveAttribute("title", /\(⇧⌥F\)$/);

  await page.screenshot({ path: path.join(SHOTS, "23-shortcuts.png") });
  // Rebind Follow file to ⌥J: ⌥J toggles it, ⇧⌥F doesn't; the tooltip says so; it's saved globally.
  await page.locator('.sc-row[data-action="followFile"] .sc-change').click();
  await expect(page.locator('.sc-row[data-action="followFile"] .sc-key')).toHaveText("Press a key…");
  await page.keyboard.press("Alt+KeyJ");
  await expect(page.locator('.sc-row[data-action="followFile"] .sc-key')).toHaveText("⌥J");
  await page.keyboard.press("Shift+Alt+KeyF");
  await page.waitForTimeout(300);
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Alt+KeyJ");
  await expect(page.locator("#follow-btn")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Alt+KeyJ");
  await expect(page.locator("#follow-btn")).toHaveAttribute("title", /\(⌥J\)$/);
  const saved = (await (await page.request.get("/api/settings", { headers: { "x-pairspective-token": E2E_TOKEN } })).json()) as { shortcuts?: unknown };
  expect(saved.shortcuts).toEqual({ followFile: { code: "KeyJ", alt: true } });
  // A combo in use moves: ⌥L to Follow scroll unbinds Live.
  await page.locator('.sc-row[data-action="followScroll"] .sc-change').click();
  await page.keyboard.press("Alt+KeyL");
  await expect(page.locator('.sc-row[data-action="live"] .sc-key')).toHaveText("—");
  await expect(page.locator('.sc-row[data-action="followScroll"] .sc-key')).toHaveText("⌥L");
  // Esc cancels a change.
  await page.locator('.sc-row[data-action="mute"] .sc-change').click();
  await page.keyboard.press("Escape");
  await expect(page.locator('.sc-row[data-action="mute"] .sc-key')).toHaveText("⇧⌥V");
  // Reset all: the defaults again.
  await page.locator("#sc-reset").click();
  await expect(page.locator('.sc-row[data-action="followFile"] .sc-key')).toHaveText("⇧⌥F");
  await expect(page.locator('.sc-row[data-action="live"] .sc-key')).toHaveText("⌥L");
});
