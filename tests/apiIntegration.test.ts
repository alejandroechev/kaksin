import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApiAgentFactory } from "../src/server/agent/apiAgent";
import type { ProviderId } from "../src/shared/agents";
import { startFakeAnthropic, type FakeStep } from "./fakes/fakeAnthropic";
import { startFakeOpenAI } from "./fakes/fakeOpenAI";
import { startFakeGemini } from "./fakes/fakeGemini";
import { exists, makeWorkspace, sessionHarness, sleep, waitFor } from "./fakes/sessionHarness";

/**
 * The LLM API mode's real loop and real HTTP (plain fetch) against local fake servers
 * for all three protocols — Anthropic Messages, OpenAI-compatible Chat Completions and
 * Gemini generateContent — each driving a real PairSession and ToolHost.
 */

const ADDER = "module.exports = (a, b) => a + b;\n";
const script: FakeStep[] = [
  { text: "Let me start.", tool: { name: "say", input: { text: "Hi! Let's build a tiny adder." } } },
  { tool: { name: "type_code", input: { path: "add.js", code: ADDER, explanation: "A one-line adder.", title: "Adder" } } },
  { tool: { name: "view", input: { path: "add.js" } } },
  { tool: { name: "run_command", input: { command: `node -e "console.log(require('./add.js')(2, 3))"`, explanation: "Let's check it." } } },
  { text: "Done: add.js adds two numbers." },
];

interface Fake {
  provider: ProviderId;
  settings: Record<string, string>;
  results(): string[];
  requests(): { path: string; body: any }[];
  close(): Promise<void>;
}

const KEY = "fake-test-key-123";

const fakes: Record<string, (s: FakeStep[], onStep?: (i: number) => void) => Promise<Fake>> = {
  "Anthropic Messages": async (s, onStep) => {
    const f = await startFakeAnthropic({ script: s, requireKey: KEY, onStep });
    return { provider: "anthropic", settings: { apiKey: KEY, baseUrl: f.url }, results: () => f.toolResults.map((r) => r.text), requests: () => f.mainRequests(), close: f.close };
  },
  "OpenAI-compatible Chat Completions (Ollama preset)": async (s, onStep) => {
    const f = await startFakeOpenAI({ script: s, onStep });
    return { provider: "ollama", settings: { baseUrl: f.url }, results: () => f.toolResults.map((r) => r.text), requests: () => f.mainRequests(), close: f.close };
  },
  "OpenAI Chat Completions with a key": async (s, onStep) => {
    const f = await startFakeOpenAI({ script: s, onStep, requireKey: KEY });
    return { provider: "openai", settings: { apiKey: KEY, baseUrl: f.url }, results: () => f.toolResults.map((r) => r.text), requests: () => f.mainRequests(), close: f.close };
  },
  "Gemini generateContent": async (s, onStep) => {
    const f = await startFakeGemini({ script: s, onStep, requireKey: KEY });
    return { provider: "gemini", settings: { apiKey: KEY, baseUrl: f.url }, results: () => f.toolResults.map((r) => r.text), requests: () => f.mainRequests(), close: f.close };
  },
};

let fake: Fake | undefined;
let ws: string | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
  if (ws) await fs.rm(ws, { recursive: true, force: true });
  ws = undefined;
});

const factoryFor = (f: Fake) => createApiAgentFactory({ provider: f.provider, model: "fake-model", settings: f.settings });

describe.each(Object.keys(fakes))("LLM API mode against a fake server — %s", (name) => {
  it("say → type_code → view → run_command → final message: in order through the ToolHost, the file typed, the turn ends", async () => {
    fake = await fakes[name]!(script);
    ws = await makeWorkspace(`api-${fake.provider}`);
    const h = sessionHarness(ws, factoryFor(fake), "fake-model");
    await h.session.start();
    await waitFor(() => h.statuses.at(-1) === "idle" && h.toolResults().length >= 3, 30_000, "turn end");
    expect(h.toolResults().map((r) => r.tool)).toEqual(["say", "type_code", "run_command"]);
    // The optional title reaches the edit's chapter card.
    expect(h.messages.find((m) => m.type === "edit_card")).toMatchObject({ card: { title: "Adder", titled: true, path: "add.js" } });
    expect(await fs.readFile(path.join(ws, "add.js"), "utf8")).toBe(ADDER);
    const results = fake.results();
    expect(results.length).toBe(4);
    expect(results[1]).toMatch(/typed \d+ chars into add\.js/);
    expect(results[2]).toContain("1\tmodule.exports = (a, b) => a + b;");
    expect(results[3]).toMatch(/exit code 0/);
    expect(results[3]).toContain("5");
    expect(fake.requests().length).toBe(5);
    expect(JSON.stringify(fake.requests()[0]!.body)).toContain("You are Pairspective, the DRIVER");
    expect(h.transcript.some((t) => t.role === "note" && t.text === "Done: add.js adds two numbers.")).toBe(true);
    expect(h.transcript.some((t) => t.role === "tool" && t.text === "🔍 view add.js")).toBe(true);
    await h.session.dispose();
  }, 60_000);

  it("the rewind hold: while held, no result returns, nothing is written and no request goes out; at live it continues", async () => {
    let h!: ReturnType<typeof sessionHarness>;
    // The navigator rewinds just as the model asks to type (and again as it asks to read).
    fake = await fakes[name]!(script, (i) => {
      if (i === 1 || i === 2) h.gate.pause();
    });
    ws = await makeWorkspace(`api-hold-${fake.provider}`);
    h = sessionHarness(ws, factoryFor(fake), "fake-model");
    await h.session.start();
    await waitFor(() => fake!.requests().length === 2, 20_000, "type_code step");
    await sleep(1500);
    expect(fake.requests().length).toBe(2);
    expect(await exists(path.join(ws, "add.js"))).toBe(false);
    expect(h.toolResults().map((r) => r.tool)).toEqual(["say"]);
    h.gate.resume();
    await waitFor(() => fake!.requests().length === 3, 20_000, "type_code result");
    expect(await fs.readFile(path.join(ws, "add.js"), "utf8")).toBe(ADDER);
    // The read is held in turn: it doesn't run, and its result doesn't go back.
    await sleep(1000);
    expect(fake.requests().length).toBe(3);
    expect(h.transcript.some((t) => t.text.startsWith("🔍 view"))).toBe(false);
    h.gate.resume();
    await waitFor(() => h.statuses.at(-1) === "idle" && h.toolResults().length >= 3, 20_000, "turn end");
    expect(fake.results().length).toBe(4);
    await h.session.dispose();
  }, 60_000);

  it("an interruption mid-edit goes back as INTERRUPTED; Stop on ask_navigator answers ABORTED and the next prompt continues the conversation", async () => {
    fake = await fakes[name]!([
      { tool: { name: "ask_navigator", input: { question: "Tabs or spaces?" } } },
      { tool: { name: "say", input: { text: "Spaces it is." } } },
    ]);
    ws = await makeWorkspace(`api-stop-${fake.provider}`);
    const h = sessionHarness(ws, factoryFor(fake), "fake-model");
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking", 20_000, "ask");
    await h.session.stop();
    await waitFor(() => h.statuses.at(-1) === "idle", 20_000, "idle after stop");
    const before = fake.requests().length;
    expect(before).toBe(1);
    h.session.utterance("spaces please");
    await waitFor(() => fake!.results().length >= 2 && h.statuses.at(-1) === "idle", 20_000, "second turn");
    const body = JSON.stringify(fake.requests()[before]!.body);
    expect(body).toContain("Tabs or spaces?");
    expect(body).toContain("spaces please");
    expect(fake.results()[0]).toMatch(/^ABORTED/);
    await h.session.dispose();
  }, 60_000);
  it("resume: after the session ends, a new one continues the stored conversation (a JSON round trip)", async () => {
    fake = await fakes[name]!([{ tool: { name: "say", input: { text: "Hi! The task is an adder." } } }, { text: "Done." }]);
    ws = await makeWorkspace(`api-resume-${fake.provider}`);
    const first = sessionHarness(ws, factoryFor(fake), "fake-model");
    await first.session.start();
    await waitFor(() => first.statuses.at(-1) === "idle" && fake!.results().length >= 1, 20_000, "first turn");
    const handle = JSON.parse(JSON.stringify(first.session.resumeHandle()));
    await first.session.dispose();
    const second = sessionHarness(ws, factoryFor(fake), "fake-model");
    expect(await second.session.resume(handle, "unused summary")).toBe("resumed");
    const before = fake.requests().length;
    second.session.utterance("what was the task?");
    await waitFor(() => fake!.requests().length > before && second.statuses.at(-1) === "idle", 20_000, "resumed turn");
    const body = JSON.stringify(fake.requests().at(-1)!.body);
    expect(body).toContain("Hi! The task is an adder.");
    expect(body).toContain("what was the task?");
    expect(body).not.toContain("unused summary");
    await second.session.dispose();
  }, 60_000);
});

describe("LLM API mode: an interruption while typing", () => {
  it("the partial edit is saved and the model hears INTERRUPTED with the navigator's words, then finishes", async () => {
    const long = Array.from({ length: 40 }, (_, i) => `const v${i} = ${i};`).join("\n") + "\n";
    let h!: ReturnType<typeof sessionHarness>;
    fake = await fakes["OpenAI-compatible Chat Completions (Ollama preset)"]!([
      { tool: { name: "type_code", input: { path: "long.js", code: long, explanation: "Many constants." } } },
      { tool: { name: "say", input: { text: "Answering." } } },
    ]);
    ws = await makeWorkspace("api-interrupt");
    h = sessionHarness(ws, factoryFor(fake), "fake-model", { speed: 200 });
    await h.session.start();
    await waitFor(() => h.messages.filter((m) => m.type === "editor_insert").length > 5, 20_000, "typing");
    h.session.utterance("why constants?");
    await waitFor(() => fake!.results().length >= 1, 20_000, "interrupted result");
    expect(fake.results()[0]).toMatch(/^INTERRUPTED/);
    expect(fake.results()[0]).toContain("why constants?");
    const saved = await fs.readFile(path.join(ws, "long.js"), "utf8");
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.length).toBeLessThan(long.length);
    expect(long.startsWith(saved)).toBe(true);
    await waitFor(() => h.statuses.at(-1) === "idle" && fake!.results().length >= 2, 20_000, "finish");
    await h.session.dispose();
  }, 60_000);
});
