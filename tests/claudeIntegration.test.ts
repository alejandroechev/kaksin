import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeAgentFactory } from "../src/server/agent/claudeAgent";
import { startFakeAnthropic, type FakeAnthropic, type FakeStep } from "./fakes/fakeAnthropic";
import { exists, makeWorkspace, sessionHarness, sleep, waitFor } from "./fakes/sessionHarness";

/**
 * The REAL Claude Agent SDK (its bundled Claude Code runtime) against a local fake
 * Anthropic Messages API (streaming SSE with tool_use blocks), via ANTHROPIC_BASE_URL
 * and a dummy ANTHROPIC_API_KEY, driving a real PairSession and ToolHost.
 */

const ADDER = "module.exports = (a, b) => a + b;\n";
const script = (ws: string): FakeStep[] => [
  { text: "Let me start.", tool: { name: "mcp__pairpilot__say", input: { text: "Hi! Let's build a tiny adder." } } },
  { tool: { name: "mcp__pairpilot__type_code", input: { path: "add.js", code: ADDER, explanation: "A one-line adder.", title: "Adder" } } },
  { tool: { name: "Read", input: { file_path: path.join(ws, "add.js") } } },
  { tool: { name: "mcp__pairpilot__run_command", input: { command: `node -e "console.log(require('./add.js')(2, 3))"`, explanation: "Let's check it." } } },
  { text: "Done: add.js adds two numbers." },
];

let fake: FakeAnthropic | undefined;
let ws: string | undefined;
let home: string | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
  for (const d of [ws, home]) if (d) await fs.rm(d, { recursive: true, force: true });
  ws = home = undefined;
});

async function factoryFor(f: FakeAnthropic) {
  home ??= await makeWorkspace("claude-home");
  return createClaudeAgentFactory({
    provider: "anthropic",
    model: "claude-fake-1",
    settings: { apiKey: "sk-ant-test-dummy", baseUrl: f.url },
    // Keep the CLI's own config (and the developer's ~/.claude) out of the test.
    extraEnv: { CLAUDE_CONFIG_DIR: home },
  });
}

describe("Claude Agent SDK against a fake Anthropic API", () => {
  it("say → type_code → Read → run_command → final text: tools reach the ToolHost in order, the file is typed, the turn ends", async () => {
    ws = await makeWorkspace("claude-int");
    fake = await startFakeAnthropic({ script: script(ws) });
    const h = sessionHarness(ws, await factoryFor(fake), "claude-fake-1");
    await h.session.start();
    await waitFor(() => h.statuses.at(-1) === "idle" && h.toolResults().length >= 3, 60_000, "turn end");
    expect(h.toolResults().map((r) => r.tool)).toEqual(["say", "type_code", "run_command"]);
    // The optional title reaches the edit's chapter card.
    expect(h.messages.find((m) => m.type === "edit_card")).toMatchObject({ card: { title: "Adder", titled: true, path: "add.js" } });
    expect(await fs.readFile(path.join(ws, "add.js"), "utf8")).toBe(ADDER);
    const results = fake.toolResults.map((r) => r.text);
    expect(results.length).toBe(4);
    expect(results[0]).toBe("said");
    expect(results[1]).toMatch(/typed \d+ chars into add\.js/);
    expect(results[2]).toContain("module.exports = (a, b) => a + b;");
    expect(results[3]).toMatch(/exit code 0/);
    expect(results[3]).toContain("5");
    // The request offered the read built-ins, the backend's own tools Kaksin routes (this CLI's names: its sub-agent tool is
    // "Agent", and it has no MultiEdit) and Kaksin's tools, with the shared prompt and the key — nothing else.
    const req = fake.mainRequests()[0]!;
    const names: string[] = req.body.tools.map((t: { name: string }) => t.name).filter((n: string) => n !== "DeferredToolPlaceholder");
    expect(names.sort()).toEqual(["Agent", "Bash", "Edit", "Glob", "Grep", "Read", "WebFetch", "WebSearch", "Write", "mcp__pairpilot__ask_navigator", "mcp__pairpilot__create_board", "mcp__pairpilot__delete_board_elements", "mcp__pairpilot__delete_file", "mcp__pairpilot__draw_on_board", "mcp__pairpilot__export_board", "mcp__pairpilot__list_boards", "mcp__pairpilot__read_board", "mcp__pairpilot__replace_code", "mcp__pairpilot__run_command", "mcp__pairpilot__say", "mcp__pairpilot__show_board", "mcp__pairpilot__show_file", "mcp__pairpilot__type_code", "mcp__pairpilot__update_board_elements"]);
    expect(JSON.stringify(req.body.system)).toContain("You are Kaksin, the DRIVER");
    expect(req.headers["x-api-key"]).toBe("sk-ant-test-dummy");
    expect(h.transcript.some((t) => t.role === "note" && t.text === "Done: add.js adds two numbers.")).toBe(true);
    expect(h.transcript.some((t) => t.role === "tool" && t.text === "🔍 Read add.js")).toBe(true);
    await h.session.dispose();
  }, 90_000);

  it("the rewind hold: no tool call starts, no result returns, no read runs and nothing is written while held", async () => {
    ws = await makeWorkspace("claude-hold");
    let h!: ReturnType<typeof sessionHarness>;
    fake = await startFakeAnthropic({
      script: script(ws),
      onStep: (i) => {
        if (i === 1 || i === 2) h.gate.pause();
      },
    });
    h = sessionHarness(ws, await factoryFor(fake), "claude-fake-1");
    await h.session.start();
    await waitFor(() => fake!.mainRequests().length === 2, 60_000, "type_code step");
    await sleep(2000);
    expect(fake.mainRequests().length).toBe(2);
    expect(await exists(path.join(ws, "add.js"))).toBe(false);
    expect(h.toolResults().map((r) => r.tool)).toEqual(["say"]);
    h.gate.resume();
    await waitFor(() => fake!.mainRequests().length === 3, 30_000, "type_code result");
    expect(await fs.readFile(path.join(ws, "add.js"), "utf8")).toBe(ADDER);
    // The Read is held at its pre-tool-use hook.
    await sleep(2000);
    expect(fake.mainRequests().length).toBe(3);
    expect(h.transcript.some((t) => t.text.startsWith("🔍 Read"))).toBe(false);
    h.gate.resume();
    await waitFor(() => h.statuses.at(-1) === "idle" && h.toolResults().length >= 3, 30_000, "turn end");
    expect(fake.toolResults.length).toBe(4);
    await h.session.dispose();
  }, 120_000);

  it("Stop while the driver waits on ask_navigator: the next prompt continues the same Claude session", async () => {
    ws = await makeWorkspace("claude-stop");
    fake = await startFakeAnthropic({
      script: [{ tool: { name: "mcp__pairpilot__ask_navigator", input: { question: "Tabs or spaces?" } } }, { tool: { name: "mcp__pairpilot__say", input: { text: "Spaces it is." } } }],
    });
    const h = sessionHarness(ws, await factoryFor(fake), "claude-fake-1");
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking", 60_000, "ask");
    await h.session.stop();
    await waitFor(() => h.statuses.at(-1) === "idle", 30_000, "idle after stop");
    h.session.utterance("spaces please");
    await waitFor(() => fake!.toolResults.length >= 2 && h.statuses.at(-1) === "idle", 30_000, "second turn");
    const messages = JSON.stringify(fake.mainRequests().at(-1)!.body.messages);
    expect(messages).toContain("Tabs or spaces?");
    expect(messages).toContain("spaces please");
    await h.session.dispose();
  }, 120_000);

  it("resume: a new PairSession continues the stored Claude Code session (after the first one ended)", async () => {
    ws = await makeWorkspace("claude-resume");
    fake = await startFakeAnthropic({ script: [{ tool: { name: "mcp__pairpilot__say", input: { text: "Hi! The task is an adder." } } }, { text: "Done." }] });
    const first = sessionHarness(ws, await factoryFor(fake), "claude-fake-1");
    await first.session.start();
    await waitFor(() => first.statuses.at(-1) === "idle" && fake!.toolResults.length >= 1, 60_000, "first turn");
    const handle = first.session.resumeHandle();
    expect(handle).toMatchObject({ sessionId: expect.any(String) });
    await first.session.dispose();

    const second = sessionHarness(ws, await factoryFor(fake), "claude-fake-1");
    expect(await second.session.resume(handle, "unused summary")).toBe("resumed");
    const before = fake.mainRequests().length;
    second.session.utterance("what was the task?");
    await waitFor(() => fake!.mainRequests().length > before && second.statuses.at(-1) === "idle", 60_000, "resumed turn");
    const messages = JSON.stringify(fake.mainRequests().at(-1)!.body.messages);
    expect(messages).toContain("Hi! The task is an adder.");
    expect(messages).toContain("what was the task?");
    expect(messages).not.toContain("unused summary");
    await second.session.dispose();
  }, 120_000);
});
