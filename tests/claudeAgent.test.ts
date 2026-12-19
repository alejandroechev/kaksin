import { CUSTOM_TOOLS } from "../src/server/agent/gating";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLAUDE_DISALLOWED_TOOLS, CLAUDE_TOOL_TIMEOUT_MS, claudeEnv, createClaudeAgentFactory, type ClaudeSdk } from "../src/server/agent/claudeAgent";
import { ResumeUnavailable, type AgentHooks } from "../src/server/agent/types";

const WS = path.resolve(".test-workspaces/claude-unit");

/** A stand-in for the Claude Agent SDK: records the options, and lets the test play the CLI's part. */
function fakeSdk() {
  const calls: { options: any; input: AsyncIterable<any> }[] = [];
  let emit!: (m: any) => void;
  let finish!: () => void;
  const prompts: string[] = [];
  let interrupts = 0;
  let closed = false;
  const sdk: ClaudeSdk = {
    tool: ((name: string, description: string, shape: unknown, handler: (a: any) => Promise<any>) => ({ name, description, shape, handler })) as any,
    createSdkMcpServer: ((o: any) => ({ type: "sdk", name: o.name, timeout: o.timeout, tools: o.tools })) as any,
    query: ((params: { prompt: AsyncIterable<any>; options: any }) => {
      calls.push({ options: params.options, input: params.prompt });
      const queue: any[] = [];
      let wake: (() => void) | undefined;
      let ended = false;
      emit = (m) => {
        queue.push(m);
        wake?.();
      };
      finish = () => {
        ended = true;
        wake?.();
      };
      void (async () => {
        for await (const m of params.prompt) prompts.push(typeof m.message.content === "string" ? m.message.content : "");
      })();
      const gen = (async function* () {
        for (;;) {
          while (queue.length) yield queue.shift();
          if (ended) return;
          await new Promise<void>((r) => (wake = r));
        }
      })();
      return Object.assign(gen, {
        interrupt: async () => {
          interrupts++;
        },
        close: () => {
          closed = true;
          finish();
        },
      });
    }) as any,
  };
  return {
    sdk,
    calls,
    prompts,
    emit: (m: any) => emit(m),
    interrupts: () => interrupts,
    closed: () => closed,
  };
}

function hooks(overrides: Partial<Record<string, any>> = {}) {
  const log: string[] = [];
  const tools = {
    say: async (a: any) => (log.push(`say:${a.text}`), "spoken"),
    typeCode: async (a: any) => (log.push(`type:${a.path}`), `typed into ${a.path}`),
    replaceCode: async () => "replaced",
    runCommand: async (a: any) => (log.push(`run:${a.command}`), "exit 0"),
    askNavigator: async () => "yes",
    readBoard: async () => "Sketch board \"login\": 2 elements",
    readBoardRich: async () => ({ text: "rich", image: { data: "x", mimeType: "image/png" } }),
    readPermission: async () => (log.push("readPermission"), "approved" as const),
    readStart: async (id: string) => (log.push(`readStart:${id}`), "approved" as const),
    readEnd: async (id: string) => void log.push(`readEnd:${id}`),
    endReads: () => void log.push("endReads"),
    ...overrides,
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

async function start(cfg: Partial<Parameters<typeof createClaudeAgentFactory>[0]> = {}) {
  const f = fakeSdk();
  const { h, log } = hooks();
  const factory = createClaudeAgentFactory({ provider: "anthropic", model: "claude-sonnet-5-5", settings: { apiKey: "sk-ant-test" }, ...cfg }, { sdk: f.sdk });
  const agent = await factory.create({ workspace: WS, model: "claude-sonnet-5-5", hooks: h });
  return { f, h, log, agent, options: f.calls[0]!.options, factory };
}

describe("Claude Agent SDK backend: resume", () => {
  it("sessions persist; the handle is Claude Code's session id; resuming passes it as `resume`", async () => {
    const { f, agent, options, h } = await start();
    expect(options.persistSession).toBe(true);
    expect(options.resume).toBeUndefined();
    expect(agent.resumeHandle!()).toBeUndefined();
    f.emit({ type: "system", subtype: "init", session_id: "sess-123", mcp_servers: [] });
    await tick();
    expect(agent.resumeHandle!()).toEqual({ sessionId: "sess-123" });
    const seen: string[] = [];
    const g = fakeSdk();
    const factory = createClaudeAgentFactory(
      { provider: "anthropic", model: "m", settings: { apiKey: "k" }, extraEnv: { CLAUDE_CONFIG_DIR: "/cfg" } },
      { sdk: g.sdk, sessionExists: async (dir, id) => (seen.push(`${dir}:${id}`), true) },
    );
    const resumed = await factory.create({ workspace: WS, model: "m", hooks: h, resume: { sessionId: "sess-123" } });
    expect(g.calls[0]!.options.resume).toBe("sess-123");
    expect(seen).toEqual(["/cfg:sess-123"]);
    expect(resumed.resumeHandle!()).toEqual({ sessionId: "sess-123" });
  });

  it("a session Claude Code no longer has (or a bad handle) can't be resumed", async () => {
    const { h } = hooks();
    const g = fakeSdk();
    const factory = createClaudeAgentFactory({ provider: "anthropic", model: "m", settings: { apiKey: "k" } }, { sdk: g.sdk, sessionExists: async () => false });
    await expect(factory.create({ workspace: WS, model: "m", hooks: h, resume: { sessionId: "gone" } })).rejects.toThrow(ResumeUnavailable);
    await expect(factory.create({ workspace: WS, model: "m", hooks: h, resume: 42 })).rejects.toThrow(ResumeUnavailable);
    expect(g.calls.length).toBe(0);
  });
});

describe("Claude Agent SDK backend: what the session may use", () => {
  it("Read/Glob/Grep and the backend's own tools Kaksin routes built in, Kaksin's tools from the in-process MCP server, the rest disallowed", async () => {
    const { options } = await start();
    expect(options.tools).toEqual(["Read", "Glob", "Grep", "Bash", "Edit", "Write", "MultiEdit", "WebFetch", "WebSearch", "Task", "Agent"]);
    expect(options.allowedTools).toEqual([...CUSTOM_TOOLS].map((t) => `mcp__pairpilot__${t}`));
    for (const t of ["NotebookEdit", "BashOutput", "KillShell", "TodoWrite"]) expect(CLAUDE_DISALLOWED_TOOLS).toContain(t);
    expect(options.disallowedTools).toEqual(CLAUDE_DISALLOWED_TOOLS);
    expect(options.permissionMode).toBe("default");
    expect(options.settingSources).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.cwd).toBe(WS);
    expect(options.model).toBe("claude-sonnet-5-5");
    expect(options.systemPrompt).toContain("You are Kaksin, the DRIVER");
    expect(options.systemPrompt).toContain("Read, Glob and Grep");
    expect(options.mcpServers.pairpilot.tools.map((t: any) => t.name)).toEqual([...CUSTOM_TOOLS]);
  });

  it("a custom tool call isn't cut off by the MCP tool timeout while the navigator is held (24 h bound)", async () => {
    const { options } = await start();
    expect(CLAUDE_TOOL_TIMEOUT_MS).toBeGreaterThanOrEqual(24 * 3600 * 1000);
    expect(options.mcpServers.pairpilot.timeout).toBe(CLAUDE_TOOL_TIMEOUT_MS);
    expect(options.env.MCP_TOOL_TIMEOUT).toBe(String(CLAUDE_TOOL_TIMEOUT_MS));
    for (const ev of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) expect(options.hooks[ev][0].timeout).toBe(CLAUDE_TOOL_TIMEOUT_MS / 1000);
  });

  it("custom tools delegate to the ToolHost and return its text", async () => {
    const { options, log } = await start();
    const type = options.mcpServers.pairpilot.tools.find((t: any) => t.name === "type_code");
    expect(await type.handler({ path: "a.js", code: "x", explanation: "e" })).toEqual({ content: [{ type: "text", text: "typed into a.js" }] });
    expect(log).toContain("type:a.js");
  });

  it("canUseTool: reads wait for the gate, our tools pass, anything else is denied", async () => {
    const { options, log } = await start();
    const sig = { signal: new AbortController().signal };
    expect(await options.canUseTool("Read", { file_path: path.join(WS, "a.js") }, sig)).toMatchObject({ behavior: "allow" });
    expect(log).toContain("readPermission");
    expect(await options.canUseTool("mcp__pairpilot__say", {}, sig)).toMatchObject({ behavior: "allow" });
    // The shell was approved at live by the pre-tool-use hook; an editor never runs itself (it's typed in the shared editor instead).
    expect(await options.canUseTool("Bash", { command: "ls" }, sig)).toMatchObject({ behavior: "allow" });
    expect(await options.canUseTool("Write", {}, sig)).toMatchObject({ behavior: "deny" });
    expect(await options.canUseTool("NotebookEdit", {}, sig)).toMatchObject({ behavior: "deny" });
  });

  it("pre/post tool-use hooks gate reads by tool_use_id, and refuse reads outside the workspace", async () => {
    const { options, log } = await start();
    const pre = options.hooks.PreToolUse[0].hooks[0];
    const post = options.hooks.PostToolUse[0].hooks[0];
    const sig = { signal: new AbortController().signal };
    expect(await pre({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: path.join(WS, "a.js") }, tool_use_id: "t1" }, "t1", sig)).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
    });
    await post({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {}, tool_response: "x", tool_use_id: "t1" }, "t1", sig);
    expect(log).toEqual(["readStart:t1", "note:🔍 Read a.js", "readEnd:t1"]);
    const outside = await pre({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "/etc/passwd" }, tool_use_id: "t2" }, "t2", sig);
    expect(outside.hookSpecificOutput.permissionDecision).toBe("deny");
    const grepUp = await pre({ hook_event_name: "PreToolUse", tool_name: "Grep", tool_input: { pattern: "x", path: ".." }, tool_use_id: "t3" }, "t3", sig);
    expect(grepUp.hookSpecificOutput.permissionDecision).toBe("deny");
    const notebook = await pre({ hook_event_name: "PreToolUse", tool_name: "NotebookEdit", tool_input: {}, tool_use_id: "t4" }, "t4", sig);
    expect(notebook.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(await pre({ hook_event_name: "PreToolUse", tool_name: "mcp__pairpilot__say", tool_input: {}, tool_use_id: "t5" }, "t5", sig)).toEqual({});
    expect(log).toEqual(["readStart:t1", "note:🔍 Read a.js", "readEnd:t1"]);
  });
});

describe("Claude Agent SDK backend: turns", () => {
  it("one streaming query carries the whole conversation; text → onText, result → turn end", async () => {
    const { f, agent, log } = await start();
    await agent.send("first");
    await tick();
    f.emit({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: " Hello " }, { type: "tool_use", name: "Read", input: { file_path: `${WS}/a.js` } }] } });
    f.emit({ type: "assistant", parent_tool_use_id: "sub", message: { content: [{ type: "text", text: "subagent" }] } });
    f.emit({ type: "result", subtype: "success", is_error: false });
    await tick();
    await agent.send("second");
    await tick();
    f.emit({ type: "result", subtype: "success", is_error: false });
    await tick();
    expect(f.calls.length).toBe(1);
    expect(f.prompts).toEqual(["first", "second"]);
    expect(log).toEqual(["text:Hello", "endReads", "turnEnd", "endReads", "turnEnd"]);
  });

  it("abort interrupts the turn and waits for its end; a prompt sent meanwhile goes after it", async () => {
    const { f, agent, log } = await start();
    await agent.send("go");
    let aborted = false;
    const aborting = agent.abort().then(() => (aborted = true));
    await tick();
    expect(f.interrupts()).toBe(1);
    expect(aborted).toBe(false);
    const sending = agent.send("after stop");
    await tick();
    expect(f.prompts).toEqual(["go"]);
    f.emit({ type: "result", subtype: "error_during_execution", is_error: true, errors: [] });
    await aborting;
    await sending;
    await tick();
    expect(f.prompts).toEqual(["go", "after stop"]);
    // The aborted turn's end isn't reported (the next turn is under way), and it is no error.
    expect(log.filter((l) => l === "turnEnd" || l.startsWith("error"))).toEqual([]);
  });

  it("a failed turn reports the error, and dispose closes the query", async () => {
    const { f, agent, log } = await start();
    await agent.send("go");
    f.emit({ type: "result", subtype: "error_max_turns", is_error: true, errors: ["Reached max turns"] });
    await tick();
    expect(log).toContain("error:Reached max turns");
    expect(log).toContain("turnEnd");
    await agent.dispose();
    expect(f.closed()).toBe(true);
  });

  it("reports a Kaksin MCP server that failed to connect", async () => {
    const { f, agent, log } = await start();
    await agent.send("go");
    f.emit({ type: "system", subtype: "init", mcp_servers: [{ name: "pairpilot", status: "failed" }] });
    await tick();
    expect(log.some((l) => l.startsWith("error:") && l.includes("pairpilot"))).toBe(true);
  });
});

describe("Claude Agent SDK backend: providers", () => {
  const base = { PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "from-shell", CLAUDE_CODE_USE_VERTEX: "1" };

  it("Anthropic API: the key and optional base URL; other providers' flags removed", () => {
    const env = claudeEnv({ provider: "anthropic", model: "m", settings: { apiKey: "sk-ant-x", baseUrl: "http://127.0.0.1:9" } }, base);
    expect(env).toMatchObject({ ANTHROPIC_API_KEY: "sk-ant-x", ANTHROPIC_BASE_URL: "http://127.0.0.1:9", PATH: "/bin" });
    expect(env.CLAUDE_CODE_USE_VERTEX).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
  });

  it("Bedrock: CLAUDE_CODE_USE_BEDROCK=1 and the region", () => {
    const env = claudeEnv({ provider: "bedrock", model: "sonnet", settings: { region: "us-west-2" } }, base);
    expect(env).toMatchObject({ CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-west-2" });
    expect(env.CLAUDE_CODE_USE_VERTEX).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("Vertex AI: CLAUDE_CODE_USE_VERTEX=1, project and region", () => {
    const env = claudeEnv({ provider: "vertex", model: "sonnet", settings: { project: "p1", region: "us-east5" } }, base);
    expect(env).toMatchObject({ CLAUDE_CODE_USE_VERTEX: "1", ANTHROPIC_VERTEX_PROJECT_ID: "p1", CLOUD_ML_REGION: "us-east5" });
  });

  it("models: the Anthropic models API (with the real error text on failure), else built-in aliases", async () => {
    const seen: any[] = [];
    const fetchOk = (async (url: string, init: any) => {
      seen.push({ url, headers: init.headers });
      return new Response(JSON.stringify({ data: [{ id: "claude-x", display_name: "Claude X" }] }), { status: 200 });
    }) as typeof fetch;
    const f = createClaudeAgentFactory({ provider: "anthropic", model: "", settings: { apiKey: "k1", baseUrl: "http://h:1/" } }, { sdk: fakeSdk().sdk, fetch: fetchOk });
    expect(await f.listModels()).toEqual([{ id: "claude-x", name: "Claude X" }]);
    expect(seen[0].url).toBe("http://h:1/v1/models?limit=100");
    expect(seen[0].headers["x-api-key"]).toBe("k1");
    const fetchBad = (async () => new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), { status: 401 })) as unknown as typeof fetch;
    await expect(createClaudeAgentFactory({ provider: "anthropic", model: "", settings: { apiKey: "bad" } }, { sdk: fakeSdk().sdk, fetch: fetchBad }).listModels()).rejects.toThrow(
      "Anthropic API 401: invalid x-api-key",
    );
    const bedrock = createClaudeAgentFactory({ provider: "bedrock", model: "", settings: { region: "us-east-1" } }, { sdk: fakeSdk().sdk });
    expect((await bedrock.listModels()).map((m) => m.id)).toEqual(["sonnet", "opus", "haiku"]);
    expect(bedrock.defaultModel).toBe("sonnet");
  });
});

describe("Claude Agent SDK backend: read_board", () => {
  it("returns the text only (no image)", async () => {
    const { options } = await start();
    const read = options.mcpServers.pairpilot.tools.find((t: any) => t.name === "read_board");
    const out = await read.handler({ board: "login" });
    expect(out).toEqual({ content: [{ type: "text", text: 'Sketch board "login": 2 elements' }] });
  });
});
