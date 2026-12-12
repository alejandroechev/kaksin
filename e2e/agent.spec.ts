import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { installSpeechMocks } from "./speechMocks";
import { AGENT_E2E } from "./agentServer";

/**
 * The first-run Agent step, against e2e/agentServer.ts: no saved choice, ANTHROPIC_API_KEY
 * set, Copilot and local servers not probed, a fake OpenAI-compatible server and a fake
 * Anthropic API. Config goes to an isolated HOME, never the user's ~/.pairpilot.
 */

const SHOTS = path.resolve("docs/screenshots");
const CONFIG = path.join(AGENT_E2E.home, ".pairpilot", "config.json");
const OPENAI_URL = `http://127.0.0.1:${AGENT_E2E.openaiPort}/v1`;
const ANTHROPIC_URL = `http://127.0.0.1:${AGENT_E2E.anthropicPort}`;
const TYPED_ANTHROPIC_KEY = "sk-ant-e2e-FAKE-typed-wrong-777";
const KEYS = [AGENT_E2E.openaiKey, AGENT_E2E.envAnthropicKey, TYPED_ANTHROPIC_KEY];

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
  if (await page.locator("#start-screen").isHidden()) {
    await page.locator("#menu-btn").click();
    await page.locator("#new-session").click();
  }
  await expect(page.locator("#start-screen")).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  // Back to first run (the spec repeats against one server).
  const res = await request.post(`http://127.0.0.1:${AGENT_E2E.controlPort}/reset`);
  expect(res.ok()).toBe(true);
  received.length = 0;
});

test("first run: the Agent step opens with readiness badges, fix hints and the ready option pre-selected", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await open(page);
  await newSessionScreen(page);
  const s = step(page);
  await expect(s).toHaveAttribute("data-open", "true");
  // ANTHROPIC_API_KEY is set: Claude is ready and pre-selected; nothing else is.
  await expect(summary(page)).toHaveText("Claude Agent SDK · Anthropic API · default model");
  await expect(s.locator('.agent-opt[data-agent="claude"] .badge')).toHaveAttribute("data-ready", "true");
  await expect(s.locator('.agent-opt[data-agent="copilot"] .badge')).toHaveAttribute("data-ready", "false");
  await expect(s.locator('.agent-opt[data-agent="openai"] .badge')).toHaveAttribute("data-ready", "false");
  await expect(s.locator('.agent-opt[data-agent="fake"] .badge')).toHaveAttribute("data-ready", "true");
  await expect(s.locator('.agent-opt[data-agent="claude"]')).toHaveAttribute("aria-pressed", "true");
  await expect(s.locator('.provider-opt[data-provider="anthropic"]')).toContainText("Anthropic API key set");
  await expect(s.locator('.provider-opt[data-provider="bedrock"] .provider-fix')).toContainText("AWS credentials");
  await expect(s.locator('.provider-opt[data-provider="vertex"] .provider-fix')).toContainText("gcloud auth application-default login");
  // The env key shows masked, with its source; the docs link points at the README section.
  await expect(s.locator('[data-field="apiKey"]')).toHaveAttribute("placeholder", "••••0111 (from ANTHROPIC_API_KEY) — type to replace");
  await expect(s.locator(".agent-docs")).toHaveAttribute("href", /#claude-agent-sdk$/);
  await expect(page.locator("#start-model-field")).toBeHidden();

  // OpenAI: each provider says what's missing and how to fix it.
  await s.locator('.agent-opt[data-agent="openai"]').click();
  await expect(s.locator('.provider-opt[data-provider="openai"] .provider-fix')).toContainText("OPENAI_API_KEY");
  await expect(s.locator('.provider-opt[data-provider="azure"] .provider-fix')).toContainText("AZURE_OPENAI_ENDPOINT");
  await expect(s.locator('.provider-opt[data-provider="compatible"] .provider-fix')).toContainText("Ollama");

  // Test connection against the fake Anthropic API: the models, then a wrong key's real error.
  await s.locator('.agent-opt[data-agent="claude"]').click();
  await s.screenshot({ path: path.join(SHOTS, "09-agent-step.png") });
  await s.locator('[data-field="baseUrl"]').fill(ANTHROPIC_URL);
  await s.locator(".agent-test").click();
  await expect(s.locator(".agent-test-result")).toHaveText("Connected · 2 models");
  await expect(s.locator("[data-model]")).toHaveValue("claude-fake-1");
  await expect(s.locator("datalist option")).toHaveCount(2);
  await s.locator('[data-field="apiKey"]').fill(TYPED_ANTHROPIC_KEY);
  await s.locator(".agent-test").click();
  await expect(s.locator(".agent-test-result")).toHaveAttribute("data-ok", "false");
  await expect(s.locator(".agent-test-result")).toHaveText("Failed: Anthropic API 401: invalid x-api-key");
  // Nothing was saved by testing.
  await expect(fs.access(CONFIG)).rejects.toThrow();
});

test("OpenAI-compatible: a bad URL and a bad key show the real error; the right key lists models; the choice is remembered", async ({ page }) => {
  await open(page);
  await newSessionScreen(page);
  const s = step(page);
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
  // The start screen's model list is now the new backend's.
  await expect(page.locator("#start-model-field")).toBeVisible();
  await expect(page.locator("#start-model")).toHaveValue("gpt-fake-1");

  // Saved (0600 in a 0700 dir) without the key, which wasn't to be remembered.
  const raw = await fs.readFile(CONFIG, "utf8");
  expect(JSON.parse(raw)).toMatchObject({ agent: "openai", provider: "compatible", model: "gpt-fake-1", providers: { compatible: { baseUrl: OPENAI_URL } } });
  for (const k of KEYS) expect(raw).not.toContain(k);
  expect((await fs.stat(CONFIG)).mode & 0o777).toBe(0o600);
  expect((await fs.stat(path.dirname(CONFIG))).mode & 0o777).toBe(0o700);

  // After a reload: remembered, collapsed, the key shown masked as this run's.
  await page.reload();
  await newSessionScreen(page);
  await expect(summary(page)).toHaveText("OpenAI Agents SDK · OpenAI-compatible · gpt-fake-1");
  await expect(s).toHaveAttribute("data-open", "false");
  await s.locator(".agent-toggle").click();
  await expect(s.locator('.agent-opt[data-agent="openai"]')).toHaveAttribute("aria-pressed", "true");
  await expect(s.locator('[data-field="baseUrl"]')).toHaveValue(OPENAI_URL);
  await expect(s.locator('[data-field="apiKey"]')).toHaveAttribute("placeholder", "••••3456 (this session) — type to replace");
});

test("a session driven by the OpenAI Agents SDK types a file and runs it; the Settings pane switches the driver", async ({ page }) => {
  await open(page);
  await newSessionScreen(page);
  await page.locator("#task").fill("Write add.js exporting a two-number adder and check it");
  await page.locator("#start-btn").click();
  await expect(page.locator("#start-screen")).toBeHidden();
  await expect(page.locator("#workspace-path")).toHaveAttribute("title", /PairPilotWorkspace/);
  const ws = await page.locator("#workspace-path").getAttribute("title");
  expect(ws).toContain(path.join(AGENT_E2E.home, "PairPilotWorkspace"));
  await expect.poll(() => fs.readFile(path.join(ws!, "add.js"), "utf8").catch(() => null), { timeout: 45_000 }).toBe(AGENT_E2E.adder);
  await expect(page.locator("#cmd-chip")).toContainText("exit 0", { timeout: 30_000 });
  await page.locator("#cmd-chip").click();
  await expect(page.locator("#terminal")).toContainText("5");
  await expect(page.locator("#player-status")).toHaveText("1× · Idle", { timeout: 30_000 });
  await page.locator('.rail-btn[data-pane="chat"]').click();
  await expect(page.locator("#transcript")).toContainText("OpenAI Agents SDK · OpenAI-compatible");
  await expect(page.locator("#transcript")).toContainText("Hi! Let's build a tiny adder.");
  await expect(page.locator("#transcript")).toContainText("Done: add.js adds two numbers.");

  // Settings: the same selector; switching applies to the next session.
  await page.locator('.rail-btn[data-pane="settings"]').click();
  const set = page.locator("#agent-settings");
  await expect(set.getByTestId("agent-summary")).toHaveText("OpenAI Agents SDK · OpenAI-compatible · gpt-fake-1");
  await set.locator(".agent-toggle").click();
  await set.locator('.agent-opt[data-agent="claude"]').click();
  await expect(set.locator('.provider-opt[data-provider="anthropic"]')).toHaveAttribute("aria-pressed", "true");
  await set.locator('[data-field="baseUrl"]').fill(ANTHROPIC_URL);
  await set.locator(".agent-test").click();
  await expect(set.locator(".agent-test-result")).toHaveText("Connected · 2 models");
  await set.locator(".agent-save").click();
  await expect(set.getByTestId("agent-summary")).toHaveText("Claude Agent SDK · Anthropic API · claude-fake-1");
  await expect(page.locator("#banner")).toContainText("applies to the next session");
  await expect(summary(page)).toHaveText("Claude Agent SDK · Anthropic API · claude-fake-1");
  await expect(page.locator("#model-select")).toHaveValue("claude-fake-1");
});

test("no entered or env API key ever reaches the browser: WebSocket frames, HTTP responses, page HTML", async ({ page }) => {
  await open(page);
  await page.locator('.rail-btn[data-pane="settings"]').click();
  received.push(await page.content());
  expect(received.length).toBeGreaterThan(20);
  const all = received.join("\n");
  for (const k of KEYS) expect(all, `leaked ${k}`).not.toContain(k);
  // Only masked forms travel.
  expect(all).toContain("••••0111");
});
