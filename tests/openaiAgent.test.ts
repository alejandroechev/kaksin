import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createOpenAIAgentFactory, openaiClientOptions, pickOpenAIModel, sanitizeHistory, strictShape, trimOpenAIHistory, type AgentsSdk } from "../src/server/agent/openaiAgent";
import { ResumeUnavailable } from "../src/server/agent/types";
import { NOT_READ } from "../src/server/agent/gating";
import type { AgentHooks } from "../src/server/agent/types";

const ROOT = path.resolve(".test-workspaces");
let ws: string;
let n = 0;
beforeEach(async () => {
  ws = path.join(ROOT, `openai-unit-${process.pid}-${++n}`);
  await fs.mkdir(ws, { recursive: true });
  await fs.writeFile(path.join(ws, "a.js"), "console.log(1);\n");
});
afterEach(async () => {
  await fs.rm(ws, { recursive: true, force: true });
});

/** A stand-in for @openai/agents: records the agent, and lets each test script run(). */
function fakeSdk(script: (input: any[], opts: any, agent: any) => AsyncGenerator<any, { history: any[]; error?: unknown }>) {
  const runs: { input: any[]; opts: any }[] = [];
  let tracingDisabled = false;
  const sdk: AgentsSdk = {
    Agent: class {
      constructor(public config: any) {}
    } as any,
    tool: ((def: any) => ({ type: "function", ...def })) as any,
    OpenAIResponsesModel: class {
      kind = "responses";
      constructor(public client: any, public model: string) {}
    } as any,
    OpenAIChatCompletionsModel: class {
      kind = "chat";
      constructor(public client: any, public model: string) {}
    } as any,
    setTracingDisabled: ((v: boolean) => (tracingDisabled = v)) as any,
    run: (async (agent: any, input: any[], opts: any) => {
      runs.push({ input, opts });
      const gen = script(input, opts, agent);
      let history: any[] = input;
      let error: unknown;
      let resolveDone!: () => void;
      const completed = new Promise<void>((r) => (resolveDone = r));
      const stream = (async function* () {
        try {
          for (;;) {
            const step = await gen.next();
            if (step.done) {
              history = step.value.history;
              error = step.value.error;
              return;
            }
            yield step.value;
          }
        } finally {
          resolveDone();
        }
      })();
      return Object.defineProperties(stream, {
        completed: { value: completed },
        history: { get: () => history },
        error: { get: () => error },
      });
    }) as any,
  };
  return { sdk, runs, tracingDisabled: () => tracingDisabled };
}

function hooks(readAnswer: "approved" | "denied" = "approved") {
  const log: string[] = [];
  const tools = {
    say: async (a: any) => (log.push(`say:${a.text}`), "spoken"),
    typeCode: async (a: any) => (log.push(`type:${a.path}`), `typed into ${a.path}`),
    replaceCode: async () => "replaced",
    runCommand: async () => "exit 0",
    askNavigator: async () => "yes",
    readStart: async (id: string) => (log.push(`readStart:${id}`), readAnswer),
    readEnd: async (id: string) => void log.push(`readEnd:${id}`),
    readPermission: async () => "approved" as const,
    endReads: () => void log.push("endReads"),
  };
  const h: AgentHooks = {
    tools: tools as never,
    onTurnEnd: () => log.push("turnEnd"),
    onText: (t) => log.push(`text:${t}`),
    onToolNote: (t) => log.push(`note:${t}`),
    onError: (m) => log.push(`error:${m}`),
  };
  return { h, log };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const msg = (text: string) => ({ type: "run_item_stream_event", name: "message_output_created", item: { rawItem: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } } });

describe("OpenAI Agents SDK backend: the agent", () => {
  it("Kaksin's seven tools plus gated view/glob/grep; no parallel tool calls; the shared prompt; tracing off", async () => {
    const f = fakeSdk(async function* (input) {
      return { history: input };
    });
    const { h } = hooks();
    const factory = createOpenAIAgentFactory({ provider: "openai", model: "gpt-x", settings: { apiKey: "sk-x" } }, { sdk: f.sdk, makeClient: () => ({}) as any });
    const cfg = (await captureAgent(factory, h)).config;
    expect(cfg.tools.map((t: any) => t.name)).toEqual(["say", "type_code", "replace_code", "delete_file", "show_file", "draw_on_board", "update_board_elements", "delete_board_elements", "run_command", "ask_navigator", "view", "glob", "grep"]);
    expect(cfg.modelSettings.parallelToolCalls).toBe(false);
    expect(cfg.instructions).toContain("You are Kaksin, the DRIVER");
    expect(cfg.instructions).toContain("view, glob and grep");
    expect(cfg.model.kind).toBe("responses");
    expect(f.tracingDisabled()).toBe(true);
  });

  it("Azure and OpenAI-compatible servers use Chat Completions", async () => {
    const f = fakeSdk(async function* (input) {
      return { history: input };
    });
    const { h } = hooks();
    for (const provider of ["azure", "compatible"] as const) {
      const factory = createOpenAIAgentFactory({ provider, model: "m", settings: { baseUrl: "http://x/v1", endpoint: "https://e", apiKey: "k" } }, { sdk: f.sdk, makeClient: () => ({}) as any });
      expect((await captureAgent(factory, h)).config.model.kind).toBe("chat");
    }
  });

  it("custom tools delegate to the ToolHost; reads run only through the gate", async () => {
    const f = fakeSdk(async function* (input) {
      return { history: input };
    });
    const ok = hooks("approved");
    const factory = createOpenAIAgentFactory({ provider: "openai", model: "m", settings: { apiKey: "k" } }, { sdk: f.sdk, makeClient: () => ({}) as any });
    const cfg = (await captureAgent(factory, ok.h)).config;
    const byName = (n: string) => cfg.tools.find((t: any) => t.name === n);
    expect(await byName("type_code").execute({ path: "a.js", code: "x", explanation: "e" })).toBe("typed into a.js");
    expect(await byName("view").execute({ path: "a.js" })).toBe("1\tconsole.log(1);");
    expect(ok.log).toEqual(["type:a.js", "readStart:read-1", "note:🔍 view a.js", "readEnd:read-1"]);
    expect(await byName("grep").execute({ pattern: "console" })).toBe("a.js:1:console.log(1);");
    expect(await byName("view").execute({ path: "../outside" })).toMatch(/^ERROR: .*outside the workspace/);
    const denied = hooks("denied");
    const cfg2 = (await captureAgent(factory, denied.h)).config;
    expect(await cfg2.tools.find((t: any) => t.name === "glob").execute({ pattern: "*" })).toBe(NOT_READ);
  });
});

describe("OpenAI Agents SDK backend: turns", () => {
  it("history carries across turns; assistant text → onText; run end → turn end", async () => {
    const f = fakeSdk(async function* (input) {
      yield msg("Hello there");
      return { history: [...input, { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello there" }] }] };
    });
    const { h, log } = hooks();
    const factory = createOpenAIAgentFactory({ provider: "openai", model: "m", settings: { apiKey: "k" } }, { sdk: f.sdk, makeClient: () => ({}) as any });
    const agent = await factory.create({ workspace: ws, model: "m", hooks: h });
    await agent.send("first");
    await tick();
    await agent.send("second");
    await tick();
    expect(f.runs[0]!.input).toEqual([{ role: "user", content: "first" }]);
    expect(f.runs[1]!.input.map((i: any) => i.role)).toEqual(["user", "assistant", "user"]);
    expect(f.runs[1]!.input[2]).toEqual({ role: "user", content: "second" });
    expect(f.runs[0]!.opts).toMatchObject({ stream: true, maxTurns: 1000 });
    expect(f.runs[0]!.opts.signal).toBeInstanceOf(AbortSignal);
    expect(log).toEqual(["text:Hello there", "endReads", "turnEnd", "text:Hello there", "endReads", "turnEnd"]);
  });

  it("abort aborts the run's signal; the partial history keeps its tool calls, answered as ABORTED", async () => {
    let release!: () => void;
    const f = fakeSdk(async function* (input, opts) {
      await new Promise<void>((r) => {
        release = r;
        opts.signal.addEventListener("abort", () => r());
      });
      return {
        history: [...input, { type: "function_call", callId: "c1", name: "say", arguments: "{}", status: "completed" }],
        error: opts.signal.aborted ? new Error("aborted") : undefined,
      };
    });
    const { h, log } = hooks();
    const factory = createOpenAIAgentFactory({ provider: "openai", model: "m", settings: { apiKey: "k" } }, { sdk: f.sdk, makeClient: () => ({}) as any });
    const agent = await factory.create({ workspace: ws, model: "m", hooks: h });
    await agent.send("go");
    await tick();
    await agent.abort();
    expect(f.runs[0]!.opts.signal.aborted).toBe(true);
    expect(log.filter((l) => l.startsWith("error"))).toEqual([]);
    expect(log).toContain("turnEnd");
    await agent.send("next");
    await tick();
    const input = f.runs[1]!.input;
    expect(input[1]).toMatchObject({ type: "function_call", callId: "c1" });
    expect(input[2]).toMatchObject({ type: "function_call_result", callId: "c1", name: "say" });
    expect(input[3]).toEqual({ role: "user", content: "next" });
    release();
  });

  it("resume: the handle is the history; a resumed agent continues it, with cut-off calls answered ABORTED", async () => {
    const f = fakeSdk(async function* (input) {
      return { history: [...input, { type: "function_call", callId: "c9", name: "say", arguments: "{}", status: "completed" }] };
    });
    const { h } = hooks();
    const factory = createOpenAIAgentFactory({ provider: "openai", model: "m", settings: { apiKey: "k" } }, { sdk: f.sdk, makeClient: () => ({}) as any });
    const first = await factory.create({ workspace: ws, model: "m", hooks: h });
    await first.send("build it");
    await tick();
    const handle = JSON.parse(JSON.stringify(first.resumeHandle!()));
    expect(handle[0]).toEqual({ role: "user", content: "build it" });
    const resumed = await factory.create({ workspace: ws, model: "m", hooks: h, resume: handle });
    await resumed.send("what was the task?");
    await tick();
    const input = f.runs[1]!.input;
    expect(input[0]).toEqual({ role: "user", content: "build it" });
    expect(input[1]).toMatchObject({ type: "function_call", callId: "c9" });
    expect(input[2]).toMatchObject({ type: "function_call_result", callId: "c9", output: { text: expect.stringMatching(/^ABORTED/) } });
    expect(input.at(-1)).toEqual({ role: "user", content: "what was the task?" });
    await expect(factory.create({ workspace: ws, model: "m", hooks: h, resume: "nope" })).rejects.toThrow(ResumeUnavailable);
  });

  it("a long history is trimmed from the front, starting at a navigator message", () => {
    const items: any[] = [];
    for (let i = 0; i < 40; i++) items.push({ role: "user", content: `t${i} ${"x".repeat(1000)}` }, { type: "message", role: "assistant", content: [] });
    const t = trimOpenAIHistory(items, 8000);
    expect(JSON.stringify(t).length).toBeLessThanOrEqual(8000);
    expect(t[0].role).toBe("user");
  });

  it("a failed run reports the provider's error text", async () => {
    const f = fakeSdk(async function* (input) {
      return { history: input, error: new Error("401 Incorrect API key provided") };
    });
    const { h, log } = hooks();
    const factory = createOpenAIAgentFactory({ provider: "openai", model: "m", settings: { apiKey: "k" } }, { sdk: f.sdk, makeClient: () => ({}) as any });
    const agent = await factory.create({ workspace: ws, model: "m", hooks: h });
    await agent.send("go");
    await tick();
    expect(log).toContain("error:401 Incorrect API key provided");
    expect(log).toContain("turnEnd");
  });
});

describe("OpenAI Agents SDK backend: providers and models", () => {
  it("client options per provider", () => {
    expect(openaiClientOptions({ provider: "openai", model: "m", settings: { apiKey: "sk" } })).toEqual({ kind: "openai", options: { apiKey: "sk" } });
    expect(openaiClientOptions({ provider: "openai", model: "m", settings: { apiKey: "sk", baseUrl: "http://p/v1" } }).options).toMatchObject({ baseURL: "http://p/v1" });
    expect(openaiClientOptions({ provider: "azure", model: "dep", settings: { apiKey: "az", endpoint: "https://r.openai.azure.com" } })).toEqual({
      kind: "azure",
      options: { apiKey: "az", endpoint: "https://r.openai.azure.com", apiVersion: "2024-10-21", deployment: "dep" },
    });
    expect(openaiClientOptions({ provider: "compatible", model: "llama3.2", settings: { baseUrl: "http://localhost:11434/v1" } })).toEqual({
      kind: "openai",
      options: { apiKey: "not-needed", baseURL: "http://localhost:11434/v1" },
    });
  });

  it("lists models from /models (chat models only), surfacing the provider's error", async () => {
    const client = { models: { list: async () => ({ data: [{ id: "text-embedding-3-small" }, { id: "gpt-b" }, { id: "gpt-a" }, { id: "tts-1" }] }) } };
    const f = createOpenAIAgentFactory({ provider: "openai", model: "", settings: { apiKey: "k" } }, { sdk: fakeSdk(async function* (i) { return { history: i }; }).sdk, makeClient: () => client as any });
    expect((await f.listModels()).map((m) => m.id)).toEqual(["gpt-a", "gpt-b"]);
    const bad = { models: { list: async () => Promise.reject(new Error("401 Incorrect API key provided")) } };
    const g = createOpenAIAgentFactory({ provider: "openai", model: "", settings: { apiKey: "k" } }, { sdk: fakeSdk(async function* (i) { return { history: i }; }).sdk, makeClient: () => bad as any });
    await expect(g.listModels()).rejects.toThrow("401 Incorrect API key provided");
  });

  it("picks a sensible default model", () => {
    expect(pickOpenAIModel([{ id: "o1", name: "" }, { id: "gpt-5", name: "" }], "")).toBe("gpt-5");
    expect(pickOpenAIModel([{ id: "llama3.2", name: "" }], "")).toBe("llama3.2");
    expect(pickOpenAIModel([{ id: "llama3.2", name: "" }], "qwen")).toBe("qwen");
  });

  it("optional parameters become nullable for strict function tools", () => {
    const shape = strictShape({ a: z.string(), b: z.number().optional().describe("B") });
    expect(z.object(shape).parse({ a: "x", b: null })).toEqual({ a: "x", b: null });
    expect(z.object(shape).parse({ a: "x" })).toEqual({ a: "x" });
    expect((shape.b as z.ZodType).description).toBe("B");
  });

  it("sanitizeHistory answers dangling function calls only", () => {
    const h = [
      { type: "function_call", callId: "a", name: "say", arguments: "{}" },
      { type: "function_call_result", callId: "a", name: "say", status: "completed", output: { type: "text", text: "ok" } },
      { type: "function_call", callId: "b", name: "type_code", arguments: "{}" },
    ];
    const out = sanitizeHistory(h as any);
    expect(out.length).toBe(4);
    expect(out[3]).toMatchObject({ type: "function_call_result", callId: "b", name: "type_code" });
  });
});

/** Create an agent and capture the Agent config the adapter built. */
async function captureAgent(factory: ReturnType<typeof createOpenAIAgentFactory>, h: AgentHooks): Promise<{ config: any }> {
  const agent = (await factory.create({ workspace: ws, model: "m", hooks: h })) as any;
  return agent.agent;
}
