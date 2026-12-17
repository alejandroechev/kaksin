import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApiAgentFactory, pickApiModel, API_TOOL_NAMES, restoreApiHistory, trimApiHistory } from "../src/server/agent/apiAgent";
import { ResumeUnavailable } from "../src/server/agent/types";
import type { ApiMessage } from "../src/server/agent/llmApi";
import type { ApiReply, CompleteRequest, LlmClient } from "../src/server/agent/llmApi";
import { NOT_READ } from "../src/server/agent/gating";
import { ABORTED_RESULT } from "../src/server/tools/toolHost";
import type { AgentHooks, DriverAgent } from "../src/server/agent/types";

const ROOT = path.resolve(".test-workspaces");
let ws: string;
let n = 0;
beforeEach(async () => {
  ws = path.join(ROOT, `api-unit-${process.pid}-${++n}`);
  await fs.mkdir(ws, { recursive: true });
  await fs.writeFile(path.join(ws, "a.js"), "console.log(1);\n");
});
afterEach(async () => {
  await fs.rm(ws, { recursive: true, force: true });
});

/** A ToolHost stand-in; `block` makes a tool wait until released. */
function hooks(opts: { read?: "approved" | "denied"; block?: string } = {}) {
  const log: string[] = [];
  let release: ((v: string) => void) | undefined;
  const blocked = (name: string, result: string) => (opts.block === name ? new Promise<string>((r) => (release = r)) : Promise.resolve(result));
  const tools = {
    say: async (a: any) => (log.push(`say:${a.text}`), blocked("say", "said")),
    typeCode: async (a: any) => (log.push(`type:${a.path}`), blocked("type_code", `typed into ${a.path}`)),
    replaceCode: async () => "replaced",
    runCommand: async (a: any) => (log.push(`run:${a.command}`), "exit 0"),
    askNavigator: async (a: any) => (log.push(`ask:${a.question}`), blocked("ask_navigator", "yes")),
    readStart: async (id: string) => (log.push(`readStart:${id}`), opts.read ?? "approved"),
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
  return { h, log, release: (v: string) => release?.(v) };
}

/** A scripted model: each request gets the next reply (or a function of the request). */
function stubClient(replies: Array<ApiReply | ((req: CompleteRequest) => Promise<ApiReply>)>) {
  const requests: CompleteRequest[] = [];
  const client: LlmClient = {
    async complete(req) {
      requests.push({ ...req, messages: structuredClone(req.messages) });
      const r = replies.shift() ?? { text: "", calls: [] };
      return typeof r === "function" ? r(req) : r;
    },
    listModels: async () => [{ id: "m1", name: "m1" }],
  };
  return { client, requests };
}

const call = (id: string, name: string, args: unknown) => ({ id, name, args });
const waitFor = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
};

async function agentWith(replies: Parameters<typeof stubClient>[0], h: AgentHooks, provider: "anthropic" | "ollama" = "anthropic", resume?: unknown): Promise<{ agent: DriverAgent; requests: CompleteRequest[] }> {
  const { client, requests } = stubClient(replies);
  const factory = createApiAgentFactory({ provider, model: "m1", settings: { apiKey: "k" } }, { client: () => client });
  const agent = await factory.create({ workspace: ws, model: "m1", hooks: h, ...(resume !== undefined ? { resume } : {}) });
  return { agent, requests };
}

describe("LLM API mode: the agent loop", () => {
  it("sends the shared prompt and the 8 tools; runs each call in order through the ToolHost; stops when the model does", async () => {
    const { h, log } = hooks();
    const { agent, requests } = await agentWith(
      [
        { text: "Starting.", calls: [call("1", "say", { text: "hi" }), call("2", "type_code", { path: "b.js", code: "x", explanation: "e" })] },
        { text: "", calls: [call("3", "view", { path: "a.js" })] },
        { text: "Done.", calls: [] },
      ],
      h,
    );
    await agent.send("build it");
    await waitFor(() => log.includes("turnEnd"));
    expect(log).toEqual(["text:Starting.", "say:hi", "type:b.js", "readStart:3", "note:🔍 view a.js", "readEnd:3", "text:Done.", "endReads", "turnEnd"]);
    expect(requests[0]!.system).toContain("You are Pairspective, the DRIVER");
    expect(requests[0]!.tools.map((t) => t.name)).toEqual([...API_TOOL_NAMES]);
    expect(requests[0]!.messages).toEqual([{ role: "user", text: "build it" }]);
    // Each request carries the conversation so far, with the results in call order.
    expect(requests[1]!.messages.at(-1)).toEqual({
      role: "tool",
      results: [
        { id: "1", name: "say", output: "said" },
        { id: "2", name: "type_code", output: "typed into b.js" },
      ],
    });
    expect(requests[2]!.messages.at(-1)).toEqual({ role: "tool", results: [{ id: "3", name: "view", output: "1\tconsole.log(1);" }] });
  });

  it("bad arguments and unknown tools go back to the model as errors, without touching the ToolHost; denied reads don't run", async () => {
    const { h, log } = hooks({ read: "denied" });
    const { agent, requests } = await agentWith(
      [
        {
          text: "",
          calls: [call("1", "type_code", { path: "b.js" }), { id: "2", name: "say", args: {}, argsError: "the arguments aren't valid JSON" }, call("3", "write_file", {}), call("4", "grep", { pattern: "x" })],
        },
        { text: "", calls: [] },
      ],
      h,
    );
    await agent.send("go");
    await waitFor(() => log.includes("turnEnd"));
    const results = (requests[1]!.messages.at(-1) as any).results.map((r: any) => r.output);
    expect(results[0]).toMatch(/^ERROR: invalid arguments for type_code: .*code/);
    expect(results[1]).toBe("ERROR: invalid arguments for say: the arguments aren't valid JSON");
    expect(results[2]).toMatch(/^ERROR: write_file is not available/);
    expect(results[3]).toBe(NOT_READ);
    expect(log.filter((l) => l.startsWith("type:") || l.startsWith("say:"))).toEqual([]);
  });

  it("a provider error ends the turn with its message", async () => {
    const { h, log } = hooks();
    const { agent } = await agentWith([async () => Promise.reject(new Error("Anthropic API 401: invalid x-api-key"))], h);
    await agent.send("go");
    await waitFor(() => log.includes("turnEnd"));
    expect(log).toContain("error:Anthropic API 401: invalid x-api-key");
  });

  it("Stop while a request is in flight: the request is aborted, no error, and the next turn continues the conversation", async () => {
    const { h, log } = hooks();
    let seenSignal: AbortSignal | undefined;
    const { agent, requests } = await agentWith(
      [
        (req) =>
          new Promise((_, reject) => {
            seenSignal = req.signal;
            req.signal!.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
          }),
        { text: "Back.", calls: [] },
      ],
      h,
    );
    await agent.send("first");
    await waitFor(() => !!seenSignal);
    await agent.abort();
    expect(seenSignal!.aborted).toBe(true);
    expect(log.filter((l) => l.startsWith("error:"))).toEqual([]);
    expect(log.filter((l) => l === "turnEnd").length).toBe(1);
    await agent.send("second");
    await waitFor(() => log.filter((l) => l === "turnEnd").length === 2);
    expect(requests[1]!.messages).toEqual([
      { role: "user", text: "first" },
      { role: "user", text: "second" },
    ]);
  });

  it("Stop while a tool runs: that call and the rest of the reply are answered ABORTED, no further request, history kept", async () => {
    const { h, log, release } = hooks({ block: "ask_navigator" });
    const { agent, requests } = await agentWith(
      [
        { text: "", calls: [call("1", "ask_navigator", { question: "Tabs?" }), call("2", "say", { text: "never" })] },
        { text: "Ok.", calls: [] },
      ],
      h,
    );
    await agent.send("go");
    await waitFor(() => log.includes("ask:Tabs?"));
    const stopping = agent.abort();
    // The ToolHost answers the pending call ABORTED when the navigator stops.
    release(ABORTED_RESULT);
    await stopping;
    expect(requests.length).toBe(1);
    expect(log).not.toContain("say:never");
    await agent.send("spaces");
    await waitFor(() => log.filter((l) => l === "turnEnd").length === 2);
    const msgs = requests[1]!.messages;
    expect(msgs.at(-2)).toEqual({
      role: "tool",
      results: [
        { id: "1", name: "ask_navigator", output: ABORTED_RESULT },
        { id: "2", name: "say", output: ABORTED_RESULT },
      ],
    });
    expect(msgs.at(-1)).toEqual({ role: "user", text: "spaces" });
  });

  it("an empty reply isn't kept in the history", async () => {
    const { h, log } = hooks();
    const { agent, requests } = await agentWith([{ text: "", calls: [] }, { text: "", calls: [] }], h);
    await agent.send("a");
    await waitFor(() => log.includes("turnEnd"));
    await agent.send("b");
    await waitFor(() => log.filter((l) => l === "turnEnd").length === 2);
    expect(requests[1]!.messages).toEqual([
      { role: "user", text: "a" },
      { role: "user", text: "b" },
    ]);
  });
});

describe("LLM API mode: resume", () => {
  it("the resume handle is the conversation; a new agent created from it continues it", async () => {
    const one = hooks();
    const first = await agentWith([{ text: "", calls: [call("1", "say", { text: "hi" })] }, { text: "Done.", calls: [] }], one.h);
    await first.agent.send("build it");
    await waitFor(() => one.log.includes("turnEnd"));
    const handle = JSON.parse(JSON.stringify(first.agent.resumeHandle!()));
    expect(handle.map((m: ApiMessage) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    const two = hooks();
    const second = await agentWith([{ text: "Sure.", calls: [] }], two.h, "anthropic", handle);
    await second.agent.send("what was the task?");
    await waitFor(() => two.log.includes("turnEnd"));
    expect(second.requests[0]!.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant", "user"]);
    expect(second.requests[0]!.messages[0]).toEqual({ role: "user", text: "build it" });
  });

  it("a history cut off mid-turn gets its dangling tool calls answered ABORTED", () => {
    const cut: ApiMessage[] = [
      { role: "user", text: "go" },
      { role: "assistant", text: "", calls: [call("1", "say", { text: "a" }), call("2", "type_code", {})] },
    ];
    expect(restoreApiHistory(cut)).toEqual([...cut, { role: "tool", results: [{ id: "1", name: "say", output: ABORTED_RESULT }, { id: "2", name: "type_code", output: ABORTED_RESULT }] }]);
    const partial: ApiMessage[] = [...cut, { role: "tool", results: [{ id: "1", name: "say", output: "said" }] }];
    expect((restoreApiHistory(partial).at(-1) as any).results.map((r: any) => r.output)).toEqual(["said", ABORTED_RESULT]);
  });

  it("an unusable handle can't be resumed", async () => {
    expect(() => restoreApiHistory({ nope: 1 })).toThrow(ResumeUnavailable);
    expect(() => restoreApiHistory([{ role: "robot" }])).toThrow(ResumeUnavailable);
    const { h } = hooks();
    await expect(agentWith([], h, "anthropic", "garbage")).rejects.toThrow(ResumeUnavailable);
  });

  it("a long history is trimmed from the front to whole turns that start with the navigator", () => {
    const big: ApiMessage[] = [];
    for (let i = 0; i < 50; i++) big.push({ role: "user", text: `turn ${i} ${"x".repeat(1000)}` }, { role: "assistant", text: "ok", calls: [] });
    const t = trimApiHistory(big, 10_000);
    expect(JSON.stringify(t).length).toBeLessThanOrEqual(10_000);
    expect(t[0]).toMatchObject({ role: "user" });
    expect((t.at(-1) as any).text).toBe("ok");
    expect((t[0] as any).text).toMatch(/^turn 4\d/);
  });
});

describe("LLM API mode: models", () => {
  it("the configured model, else the first recommended one listed, else the first listed", () => {
    const ms = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
    expect(pickApiModel("openai", ms("gpt-4.1", "gpt-5"), "mine")).toBe("mine");
    expect(pickApiModel("openai", ms("gpt-4.1", "gpt-5"), "")).toBe("gpt-5");
    expect(pickApiModel("ollama", ms("llama3.2", "phi4"), "")).toBe("llama3.2");
    expect(pickApiModel("gemini", [], "")).toBe("gemini-3-pro-preview");
    expect(pickApiModel("lmstudio", [], "")).toBe("");
  });

  it("the factory lists the provider's models and needs no SDK", async () => {
    const { client } = stubClient([]);
    const f = createApiAgentFactory({ provider: "ollama", model: "", settings: {} }, { client: () => client });
    expect(f.kind).toBe("api");
    expect(await f.listModels()).toEqual([{ id: "m1", name: "m1" }]);
    expect(f.pickDefault!([{ id: "m1", name: "m1" }])).toBe("m1");
  });
});
