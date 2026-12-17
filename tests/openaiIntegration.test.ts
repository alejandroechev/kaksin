import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAIAgentFactory } from "../src/server/agent/openaiAgent";
import { startFakeOpenAI, type FakeOpenAI } from "./fakes/fakeOpenAI";
import type { FakeStep } from "./fakes/fakeAnthropic";
import { exists, makeWorkspace, sessionHarness, sleep, waitFor } from "./fakes/sessionHarness";

/**
 * The REAL @openai/agents SDK (and the real `openai` client) against a local fake
 * OpenAI-compatible server: the Responses API (OpenAI provider) and Chat Completions
 * (Azure / OpenAI-compatible providers), each driving a real PairSession and ToolHost.
 */

const ADDER = "module.exports = (a, b) => a + b;\n";
const script: FakeStep[] = [
  { text: "Let me start.", tool: { name: "say", input: { text: "Hi! Let's build a tiny adder." } } },
  { tool: { name: "type_code", input: { path: "add.js", code: ADDER, explanation: "A one-line adder.", title: "Adder" } } },
  { tool: { name: "view", input: { path: "add.js" } } },
  { tool: { name: "run_command", input: { command: `node -e "console.log(require('./add.js')(2, 3))"`, explanation: "Let's check it." } } },
  { text: "Done: add.js adds two numbers." },
];

let fake: FakeOpenAI | undefined;
let ws: string | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
  if (ws) await fs.rm(ws, { recursive: true, force: true });
  ws = undefined;
});

const providers = [
  { name: "OpenAI (Responses API)", provider: "openai" as const, settings: (f: FakeOpenAI) => ({ apiKey: "sk-test-dummy", baseUrl: f.url }), api: "/responses" },
  { name: "OpenAI-compatible (Chat Completions)", provider: "compatible" as const, settings: (f: FakeOpenAI) => ({ baseUrl: f.url }), api: "/chat/completions" },
  { name: "Azure OpenAI (Chat Completions)", provider: "azure" as const, settings: (f: FakeOpenAI) => ({ apiKey: "az-test-dummy", endpoint: f.origin }), api: "/chat/completions" },
];

describe.each(providers)("OpenAI Agents SDK against a fake server — $name", ({ provider, settings, api }) => {
  it("say → type_code → view → run_command → final message: tools reach the ToolHost in order, the file is typed, the turn ends", async () => {
    fake = await startFakeOpenAI({ script });
    ws = await makeWorkspace(`oai-${provider}`);
    const factory = createOpenAIAgentFactory({ provider, model: "gpt-fake-1", settings: settings(fake) });
    const h = sessionHarness(ws, factory, "gpt-fake-1");
    await h.session.start();
    await waitFor(() => h.statuses.at(-1) === "idle" && h.toolResults().length >= 3, 30_000, "turn end");
    expect(h.toolResults().map((r) => r.tool)).toEqual(["say", "type_code", "run_command"]);
    // The optional title reaches the edit's chapter card.
    expect(h.messages.find((m) => m.type === "edit_card")).toMatchObject({ card: { title: "Adder", titled: true, path: "add.js" } });
    expect(await fs.readFile(path.join(ws, "add.js"), "utf8")).toBe(ADDER);
    const results = fake.toolResults.map((r) => r.text);
    expect(results.length).toBe(4);
    expect(results[1]).toMatch(/typed \d+ chars into add\.js/);
    expect(results[2]).toContain("1\tmodule.exports = (a, b) => a + b;");
    expect(results[3]).toMatch(/exit code 0/);
    expect(results[3]).toContain("5");
    expect(fake.mainRequests().every((r) => r.path.endsWith(api))).toBe(true);
    if (provider === "azure") expect(fake.mainRequests()[0]!.path).toBe("/openai/deployments/gpt-fake-1/chat/completions");
    // Parallel tool calls are off; the shared system prompt went out.
    const body = fake.mainRequests()[0]!.body;
    expect(body.parallel_tool_calls).toBe(false);
    expect(JSON.stringify(body)).toContain("You are Pairspective, the DRIVER");
    expect(h.transcript.some((t) => t.role === "note" && t.text === "Done: add.js adds two numbers.")).toBe(true);
    expect(h.transcript.some((t) => t.role === "tool" && t.text === "🔍 view add.js")).toBe(true);
    await h.session.dispose();
  }, 60_000);
});

describe("OpenAI Agents SDK: the rewind hold", () => {
  it("while held, no tool call starts, no result returns and nothing is written; at live it continues", async () => {
    let h!: ReturnType<typeof sessionHarness>;
    fake = await startFakeOpenAI({
      script,
      // The navigator rewinds just as the model asks to type: the gate is held before the call arrives.
      onStep: (i) => {
        if (i === 1 || i === 2) h.gate.pause();
      },
    });
    ws = await makeWorkspace("oai-hold");
    const factory = createOpenAIAgentFactory({ provider: "compatible", model: "gpt-fake-1", settings: { baseUrl: fake.url } });
    h = sessionHarness(ws, factory, "gpt-fake-1");
    await h.session.start();
    await waitFor(() => fake!.mainRequests().length === 2, 20_000, "type_code step");
    await sleep(1500);
    expect(fake.mainRequests().length).toBe(2);
    expect(await exists(path.join(ws, "add.js"))).toBe(false);
    expect(h.toolResults().map((r) => r.tool)).toEqual(["say"]);
    h.gate.resume();
    // Back at live: the edit happens, its result returns, and the next step (a read) is held in turn.
    await waitFor(() => fake!.mainRequests().length === 3, 20_000, "type_code result");
    expect(await fs.readFile(path.join(ws, "add.js"), "utf8")).toBe(ADDER);
    await sleep(1000);
    expect(fake.mainRequests().length).toBe(3);
    expect(h.transcript.some((t) => t.text.startsWith("🔍 view"))).toBe(false);
    h.gate.resume();
    await waitFor(() => h.statuses.at(-1) === "idle" && h.toolResults().length >= 3, 20_000, "turn end");
    expect(fake.toolResults.length).toBe(4);
    await h.session.dispose();
  }, 60_000);

  it("Stop while the driver waits on ask_navigator: the next prompt continues the same conversation", async () => {
    fake = await startFakeOpenAI({
      script: [{ tool: { name: "ask_navigator", input: { question: "Tabs or spaces?" } } }, { tool: { name: "say", input: { text: "Spaces it is." } } }],
    });
    ws = await makeWorkspace("oai-stop");
    const factory = createOpenAIAgentFactory({ provider: "openai", model: "gpt-fake-1", settings: { apiKey: "sk-test-dummy", baseUrl: fake.url } });
    const h = sessionHarness(ws, factory, "gpt-fake-1");
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking", 20_000, "ask");
    await h.session.stop();
    await waitFor(() => h.statuses.at(-1) === "idle", 20_000, "idle after stop");
    h.session.utterance("spaces please");
    await waitFor(() => fake!.toolResults.length >= 2 && h.statuses.at(-1) === "idle", 20_000, "second turn");
    const last = fake.mainRequests().at(-1)!.body;
    const input = JSON.stringify(last.input);
    expect(input).toContain("Tabs or spaces?");
    expect(input).toContain("spaces please");
    expect(fake.toolResults[0]!.text).toMatch(/^ABORTED/);
    await h.session.dispose();
  }, 60_000);

  it("resume: a new session continues the stored history through the real SDK (a JSON round trip)", async () => {
    fake = await startFakeOpenAI({ script: [{ tool: { name: "say", input: { text: "Hi! The task is an adder." } } }, { text: "Done." }] });
    ws = await makeWorkspace("oai-resume");
    const factory = () => createOpenAIAgentFactory({ provider: "compatible", model: "gpt-fake-1", settings: { baseUrl: fake!.url } });
    const first = sessionHarness(ws, factory(), "gpt-fake-1");
    await first.session.start();
    await waitFor(() => first.statuses.at(-1) === "idle" && fake!.toolResults.length >= 1, 20_000, "first turn");
    const handle = JSON.parse(JSON.stringify(first.session.resumeHandle()));
    await first.session.dispose();
    const second = sessionHarness(ws, factory(), "gpt-fake-1");
    expect(await second.session.resume(handle, "unused summary")).toBe("resumed");
    const before = fake.mainRequests().length;
    second.session.utterance("what was the task?");
    await waitFor(() => fake!.mainRequests().length > before && second.statuses.at(-1) === "idle", 20_000, "resumed turn");
    const body = JSON.stringify(fake.mainRequests().at(-1)!.body);
    expect(body).toContain("Hi! The task is an adder.");
    expect(body).toContain("what was the task?");
    await second.session.dispose();
  }, 60_000);
});
