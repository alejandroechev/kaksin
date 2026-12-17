import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { AGENT_E2E } from "./agentServer";

/**
 * The first-run Agent step, against e2e/agentServer.ts: no saved choice, ANTHROPIC_API_KEY
 * and ANTHROPIC_BASE_URL set (pointing at a fake Anthropic API), Copilot and local servers
 * not probed, plus fake OpenAI-compatible and Gemini servers. Config goes to an isolated
 * HOME, never the user's ~/.pairspective.
 */

const SHOTS = path.resolve("docs/screenshots");
const CONFIG = path.join(AGENT_E2E.home, ".pairspective", "config.json");
const OPENAI_URL = `http://127.0.0.1:${AGENT_E2E.openaiPort}/v1`;
const ANTHROPIC_URL = `http://127.0.0.1:${AGENT_E2E.anthropicPort}`;
const GEMINI_URL = `http://127.0.0.1:${AGENT_E2E.geminiPort}`;
const WRONG_GEMINI_KEY = "AIza-e2e-FAKE-wrong-key-777";
const KEYS = [AGENT_E2E.openaiKey, AGENT_E2E.envAnthropicKey, AGENT_E2E.geminiKey, WRONG_GEMINI_KEY];

/** Everything the server sent to the browser: WebSocket frames and HTTP responses. */
const received: string[] = [];

function watch(page: Page): void {
  page.on("websocket", (ws) => {
    ws.on("framereceived", (f) => received.push(String(f.payload)));
    ws.on("framesent", (f) => received.push(String(f.payload)));
  });
  page.on("response", async (res) => {
    try {
      received.push(await res.text());
    } catch {
      /* redirects / aborted */
    }
  });
}

const step = (page: Page) => page.locator("#agent-start");
const summary = (page: Page) => step(page).getByTestId("agent-summary");

async function open(page: Page) {
  watch(page);
  await page.addInitScript(installSpeechMocks, { msPerChar: 4 });
  await page.goto("/");
  await expect(summary(page)).not.toHaveText("Loading…");
}

async function newSessionScreen(page: Page) {
  // The sessions home (when sessions exist), the start screen, or a session.
  await expect(page.locator("#home:visible, #start-screen:visible, #ask-input:visible").first()).toBeVisible();
  if (await page.locator("#home").isVisible()) await page.locator("#home-new").click();
  else if (await page.locator("#start-screen").isHidden()) {
    await page.locator("#sessions-btn").click();
    await page.locator("#new-session").click();
  }
  await expect(page.locator("#start-screen")).toBeVisible();
}

/** Waits for the session to type add.js and run it; returns the workspace. */
async function adderSession(page: Page): Promise<string> {
  await expect(page.locator("#workspace-path")).toHaveAttribute("title", /PairspectiveWorkspace/);
  const ws = (await page.locator("#workspace-path").getAttribute("title"))!;
  expect(ws).toContain(path.join(AGENT_E2E.home, "PairspectiveWorkspace"));
  await expect.poll(() => fs.readFile(path.join(ws, "add.js"), "utf8").catch(() => null), { timeout: 45_000 }).toBe(AGENT_E2E.adder);
  await expect(page.locator("#cmd-chip")).toContainText("exit 0", { timeout: 30_000 });
  await expect(page.locator("#player-status")).toHaveText("1× · Idle", { timeout: 30_000 });
  return ws;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  // Back to first run (the spec repeats against one server).
  const res = await request.post(`http://127.0.0.1:${AGENT_E2E.controlPort}/reset`);
  expect(res.ok()).toBe(true);
  received.length = 0;
});

test("first run: LLM API or Agent SDK first, the ready option pre-selected, badges, fixes and Test connection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  await open(page);
  await newSessionScreen(page);
  const s = step(page);
  await expect(s).toHaveAttribute("data-open", "true");
  // The env key makes the LLM API mode with Anthropic the pick: a new user just presses Start.
  await expect(s.getByTestId("agent-preselected")).toBeVisible();
  await expect(summary(page)).toHaveText("LLM API · Anthropic API · default model");
  const mode = (m: string) => s.locator(`.mode-opt[data-mode="${m}"]`);
  await expect(mode("api")).toHaveAttribute("aria-pressed", "true");
  await expect(mode("api")).toContainText("Just an API key or a local model");
  await expect(mode("sdk")).toContainText("GitHub Copilot, Claude Agent SDK, OpenAI Agents SDK");
  for (const m of ["api", "sdk", "demo"]) await expect(mode(m).locator(".badge")).toHaveAttribute("data-ready", "true");
  await expect(s.locator('[data-group="sdk"]')).toHaveCount(0);
  const card = (p: string) => s.locator(`.provider-opt[data-provider="${p}"]`);
  await expect(card("anthropic")).toHaveAttribute("aria-pressed", "true");
  await expect(card("anthropic").locator(".badge")).toHaveAttribute("data-ready", "true");
  for (const p of ["openai", "gemini", "ollama", "lmstudio", "openrouter", "groq", "azure", "compatible"]) await expect(card(p).locator(".badge")).toHaveAttribute("data-ready", "false");
  await expect(card("ollama")).toContainText("Ollama isn't running");
  await expect(card("compatible")).toContainText("Other OpenAI-compatible server");
  await expect(s.locator('[data-field="apiKey"]')).toHaveAttribute("placeholder", "••••0111 (from ANTHROPIC_API_KEY) — type to replace");
  await expect(s.locator('[data-field="baseUrl"]')).toHaveValue(ANTHROPIC_URL);
  await expect(s.locator("[data-model]")).toHaveAttribute("placeholder", "default: claude-sonnet-5-5");
  await expect(s.locator(".agent-docs")).toHaveAttribute("href", /#llm-api$/);
  await expect(page.locator("#start-model-field")).toBeHidden();

  // The docs screenshot shows the preset's default base URL in the field, not the fake server's.
  await s.locator('[data-field="baseUrl"]').fill("");
  await s.locator("[data-model]").focus();
  await s.screenshot({ path: path.join(SHOTS, "09-agent-step.png") });
  // Test connection lists the provider's models.
  await s.locator('[data-field="baseUrl"]').fill(ANTHROPIC_URL);
  await s.locator(".agent-test").click();
  await expect(s.locator(".agent-test-result")).toHaveText("Connected · 2 models");
  await expect(s.locator("[data-model]")).toHaveValue("claude-fake-1");

  // Gemini: the fix shows on the selected card; a wrong key gets Google's own error; the right one lists models.
  await card("gemini").click();
  await expect(card("gemini").locator(".provider-fix")).toContainText("aistudio.google.com");
  await expect(card("openai").locator(".provider-fix")).toHaveCount(0);
  await s.locator('[data-field="baseUrl"]').fill(GEMINI_URL);
  await s.locator('[data-field="apiKey"]').fill(WRONG_GEMINI_KEY);
  await s.locator(".agent-test").click();
  await expect(s.locator(".agent-test-result")).toHaveText("Failed: Google Gemini API 400: API key not valid. Please pass a valid API key.");
  await s.locator('[data-field="apiKey"]').fill(AGENT_E2E.geminiKey);
  await s.locator(".agent-test").click();
  await expect(s.locator(".agent-test-result")).toHaveText("Connected · 2 models");
  await expect(s.locator("[data-model]")).toHaveValue("gemini-fake-pro");

  // Agent SDK: the three SDKs, each with its badge.
  await mode("sdk").click();
  await expect(s.locator('.agent-opt[data-agent="claude"] .badge')).toHaveAttribute("data-ready", "true");
  await expect(s.locator('.agent-opt[data-agent="copilot"] .badge')).toHaveAttribute("data-ready", "false");
  await expect(s.locator('.agent-opt[data-agent="openai"] .badge')).toHaveAttribute("data-ready", "false");
  await expect(s.locator('.agent-opt[data-agent="claude"]')).toHaveAttribute("aria-pressed", "true");
  await expect(s.locator(".agent-docs")).toHaveAttribute("href", /#claude-agent-sdk$/);
  // The demo needs nothing.
  await mode("demo").click();
  await expect(s.locator('[data-group="model"]')).toBeHidden();
  // Nothing was saved by looking and testing.
  await expect(fs.access(CONFIG)).rejects.toThrow();
});

test("a new user just presses Start: the pre-selected LLM API drives a whole session against the fake Anthropic API", async ({ page }) => {
  await open(page);
  await newSessionScreen(page);
  await expect(summary(page)).toHaveText("LLM API · Anthropic API · default model");
  await page.locator("#task").fill("Write add.js exporting a two-number adder and check it");
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await adderSession(page);
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator("#transcript")).toContainText("with claude-fake-1 (LLM API · Anthropic API)");
  await expect(page.locator("#transcript")).toContainText("Hi! Let's build a tiny adder.");
  await expect(page.locator("#transcript")).toContainText("Done: add.js adds two numbers.");
  // Saved, without the env key.
  const raw = await fs.readFile(CONFIG, "utf8");
  expect(JSON.parse(raw)).toMatchObject({ agent: "api", provider: "anthropic" });
  for (const k of KEYS) expect(raw).not.toContain(k);
  expect((await fs.stat(CONFIG)).mode & 0o777).toBe(0o600);
  expect((await fs.stat(path.dirname(CONFIG))).mode & 0o777).toBe(0o700);
});

test("Agent SDK, OpenAI-compatible: a bad URL and a bad key show the real error; the right key lists models; the choice is remembered", async ({ page }) => {
  await open(page);
  await newSessionScreen(page);
  const s = step(page);
  await expect(s).toHaveAttribute("data-open", "false");
  await s.locator(".agent-toggle").click();
  await s.locator('.mode-opt[data-mode="sdk"]').click();
  await s.locator('.agent-opt[data-agent="openai"]').click();
  await s.locator('.provider-opt[data-provider="compatible"]').click();
  await expect(s.locator('.provider-opt[data-provider="compatible"]')).toHaveAttribute("aria-pressed", "true");

  await s.locator('[data-field="baseUrl"]').fill("http://127.0.0.1:9/v1");
  await s.locator(".agent-test").click();
  await expect(s.locator(".agent-test-result")).toHaveText(/^Failed: Connection error/, { timeout: 30_000 });

  await s.locator('[data-field="baseUrl"]').fill(OPENAI_URL);
  await s.locator('[data-field="apiKey"]').fill("sk-e2e-FAKE-wrong-key-000");
  await s.locator(".agent-test").click();
  await expect(s.locator(".agent-test-result")).toHaveText(/^Failed: .*Incorrect API key provided/);

  await s.locator('[data-field="apiKey"]').fill(AGENT_E2E.openaiKey);
  await s.locator(".agent-test").click();
  await expect(s.locator(".agent-test-result")).toHaveText("Connected · 2 models");
  await expect(s.locator("[data-model]")).toHaveValue("gpt-fake-1");
  await expect(s.locator("[data-remember]")).not.toBeChecked();
  await s.locator(".agent-save").click();
  await expect(s).toHaveAttribute("data-open", "false");
  await expect(summary(page)).toHaveText("OpenAI Agents SDK · OpenAI-compatible · gpt-fake-1");
  await expect(s.locator(".agent-head .badge")).toHaveAttribute("data-ready", "true");
  await expect(page.locator("#start-model-field")).toBeVisible();
  await expect(page.locator("#start-model")).toHaveValue("gpt-fake-1");

  const raw = await fs.readFile(CONFIG, "utf8");
  expect(JSON.parse(raw)).toMatchObject({ agent: "openai", provider: "compatible", model: "gpt-fake-1", providers: { compatible: { baseUrl: OPENAI_URL } } });
  for (const k of KEYS) expect(raw).not.toContain(k);

  // After a reload: remembered, collapsed, the key shown masked as this run's.
  await page.reload();
  await newSessionScreen(page);
  await expect(summary(page)).toHaveText("OpenAI Agents SDK · OpenAI-compatible · gpt-fake-1");
  await expect(s).toHaveAttribute("data-open", "false");
  await s.locator(".agent-toggle").click();
  await expect(s.locator('.mode-opt[data-mode="sdk"]')).toHaveAttribute("aria-pressed", "true");
  await expect(s.locator('.agent-opt[data-agent="openai"]')).toHaveAttribute("aria-pressed", "true");
  await expect(s.locator('[data-field="baseUrl"]')).toHaveValue(OPENAI_URL);
  await expect(s.locator('[data-field="apiKey"]')).toHaveAttribute("placeholder", "••••3456 (this session) — type to replace");
});

test("a session through the OpenAI Agents SDK; then the Settings pane switches to the LLM API mode (Gemini) for the next one", async ({ page }) => {
  await open(page);
  await newSessionScreen(page);
  await page.locator("#task").fill("Write add.js exporting a two-number adder and check it");
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await adderSession(page);
  await page.locator("#cmd-chip").click();
  await expect(page.locator("#terminal")).toContainText("5");
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator("#transcript")).toContainText("OpenAI Agents SDK · OpenAI-compatible");

  // Settings: the same selector; switching applies to the next session.
  await page.locator('.rail-btn[data-pane="settings"]').click();
  const set = page.locator("#agent-settings");
  await expect(set.getByTestId("agent-summary")).toHaveText("OpenAI Agents SDK · OpenAI-compatible · gpt-fake-1");
  await set.locator(".agent-toggle").click();
  await set.locator('.mode-opt[data-mode="api"]').click();
  await set.locator('.provider-opt[data-provider="gemini"]').click();
  await set.locator('[data-field="baseUrl"]').fill(GEMINI_URL);
  await set.locator('[data-field="apiKey"]').fill(AGENT_E2E.geminiKey);
  await set.locator(".agent-test").click();
  await expect(set.locator(".agent-test-result")).toHaveText("Connected · 2 models");
  await set.locator(".agent-save").click();
  await expect(set.getByTestId("agent-summary")).toHaveText("LLM API · Google Gemini API · gemini-fake-pro");
  await expect(page.locator("#banner")).toContainText("applies to the next session");
  await expect(summary(page)).toHaveText("LLM API · Google Gemini API · gemini-fake-pro");
  await expect(page.locator("#model-select")).toHaveValue("gemini-fake-pro");

  // The next session runs on Gemini's generateContent.
  await page.locator('.rail-btn[data-pane="settings"]').click();
  await newSessionScreen(page);
  await page.locator("#task").fill("Same adder, on Gemini");
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await adderSession(page);
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator("#transcript")).toContainText("with gemini-fake-pro (LLM API · Google Gemini API)");
});

test("no entered or env API key ever reaches the browser: WebSocket frames, HTTP responses, page HTML", async ({ page }) => {
  await open(page);
  // The sessions home, then a session's page and its Settings pane.
  await expect(page.locator("#home")).toBeVisible();
  received.push(await page.content());
  await page.locator(".session-row .s-resume").first().click();
  await expect(page).toHaveURL(/\/s\//);
  await expect(summary(page)).not.toHaveText("Loading…");
  await page.locator('.rail-btn[data-pane="settings"]').click();
  received.push(await page.content());
  expect(received.length).toBeGreaterThan(20);
  const all = received.join("\n");
  for (const k of KEYS) expect(all, `leaked ${k}`).not.toContain(k);
  // Only masked forms travel.
  expect(all).toContain("••••0111");
  expect(all).toContain("••••4242");
});
