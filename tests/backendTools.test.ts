/** The Copilot and Claude backends route their own tools through Pairspective (web, MCP, sub-agents, edits, the shell). */
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createCopilotAgentFactory, type CopilotClientLike } from "../src/server/agent/copilotAgent";
import { createClaudeAgentFactory, CLAUDE_DISALLOWED_TOOLS, type ClaudeSdk } from "../src/server/agent/claudeAgent";
import type { AgentHooks } from "../src/server/agent/types";

const WS = path.resolve(".test-workspaces", `backend-tools-${process.pid}`);
afterAll(async () => {
  await fs.rm(WS, { recursive: true, force: true });
});

function tools() {
  const log: string[] = [];
  const t = {
    readPermission: async () => "approved" as const,
    readStart: async (id: string) => (log.push(`readStart:${id}`), "approved" as const),
    readEnd: async (id: string) => void log.push(`readEnd:${id}`),
    endReads: () => void log.push("endReads"),
    toolStart: async (id: string, c: { tool: string }) => (log.push(`toolStart:${id}:${c.tool}`), "approved" as const),
    toolEnd: async (id: string, r: string) => void log.push(`toolEnd:${id}:${r}`),
    shellStart: async (id: string, cmd: string) => (log.push(`shellStart:${id}:${cmd}`), "approved" as const),
    shellOutput: (id: string, text: string) => void log.push(`shellOutput:${id}:${text}`),
    shellEnd: async (id: string, d: { output?: string }) => void log.push(`shellEnd:${id}:${d.output ?? ""}`),
    deleteFile: async (a: { path: string }) => (log.push(`delete:${path.basename(a.path)}`), `deleted ${path.basename(a.path)}`),
    applyExternalEdit: async (e: { path: string; before: unknown; after: string }) => (
      log.push(`edit:${path.basename(e.path)}:${JSON.stringify(e.before)}→${JSON.stringify(e.after)}`), { ok: true, message: "Applied in the navigator's shared editor (typed live): typed. do not retry" }
    ),
  };
  const hooks: AgentHooks = { tools: t as never, onTurnEnd() {}, onText() {}, onToolNote() {}, onError() {} };
  return { log, hooks };
}

describe("Copilot: the backend's own tools", () => {
  async function config() {
    const created: any[] = [];
    const listeners = new Map<string, (e: any) => void>();
    const session = { sessionId: "s1", on: (ev: string, fn: (e: any) => void) => (listeners.set(ev, fn), () => {}), send: async () => "m", abort: async () => {}, disconnect: async () => {} };
    const client: CopilotClientLike = { listModels: async () => [], createSession: (async (c: any) => (created.push(c), session)) as any, resumeSession: (async () => session) as any, stop: async () => {} };
    const t = tools();
    await createCopilotAgentFactory({ client: async () => client }).create({ workspace: WS, model: "m", hooks: t.hooks });
    return { cfg: created[0], log: t.log, emit: (ev: string, data: any) => listeners.get(ev)?.({ data }) };
  }

  it("offers the shell, the file editors, web, sub-agents and MCP tools, and tells the driver how they work", async () => {
    const { cfg } = await config();
    for (const t of ["view", "glob", "grep", "bash", "edit", "create", "web_fetch", "task", "say"]) expect(cfg.availableTools).toContain(t);
    expect(cfg.mcpServers).toBeUndefined();
    expect(cfg.systemMessage.content).toMatch(/applied in the navigator's shared editor/i);
  });

  it("web, MCP and sub-agent tools start only when Pairspective approves them (at live), and end with their result", async () => {
    const { cfg, log } = await config();
    expect(await cfg.hooks.onPreToolUse({ toolName: "web_fetch", toolCallId: "w1", toolArgs: { url: "https://x" } })).toEqual({ permissionDecision: "allow" });
    await cfg.hooks.onPostToolUse({ toolName: "web_fetch", toolCallId: "w1", toolArgs: {}, toolResult: { textResultForLlm: "page text", resultType: "success" } });
    expect(await cfg.hooks.onPreToolUse({ toolName: "github-mcp-server-get_me", toolCallId: "m1", toolArgs: {} })).toEqual({ permissionDecision: "allow" });
    expect(await cfg.onPermissionRequest({ kind: "mcp", toolName: "get_me", serverName: "github", toolCallId: "m1" })).toMatchObject({ kind: "approve-once" });
    expect(await cfg.onPermissionRequest({ kind: "url", url: "https://x", toolCallId: "w1" })).toMatchObject({ kind: "approve-once" });
    expect(log).toEqual(["toolStart:w1:web_fetch", "toolEnd:w1:page text", "toolStart:m1:github-mcp-server-get_me"]);
  });

  it("the shell: approved at live through Pairspective, its output streamed, its end reported", async () => {
    const { cfg, log, emit } = await config();
    expect(await cfg.hooks.onPreToolUse({ toolName: "bash", toolCallId: "b1", toolArgs: { command: "ls" } })).toEqual({});
    expect(await cfg.onPermissionRequest({ kind: "shell", fullCommandText: "ls", possiblePaths: [], toolCallId: "b1" })).toMatchObject({ kind: "approve-once" });
    emit("tool.shell_output", { toolCallId: "b1", text: "a.txt\n", sequence: 0 });
    await cfg.hooks.onPostToolUse({ toolName: "bash", toolCallId: "b1", toolArgs: {}, toolResult: { textResultForLlm: "a.txt", resultType: "success" } });
    expect(log).toEqual(["shellStart:b1:ls", "shellOutput:b1:a.txt\n", "shellEnd:b1:a.txt"]);
  });

  it("a built-in write is denied — and typed in the shared editor instead; the denial says it's done", async () => {
    const { cfg, log } = await config();
    const out = await cfg.onPermissionRequest({
      kind: "write",
      fileName: path.join(WS, "a.js"),
      intention: "Rename it",
      diff: "",
      fileEdits: [{ before: { path: path.join(WS, "a.js"), content: "old\n" }, after: { path: path.join(WS, "a.js"), content: "new\n" } }],
      toolCallId: "e1",
    });
    expect(out.kind).toBe("reject");
    expect(out.feedback).toMatch(/^Applied in the navigator's shared editor \(typed live\)/);
    expect(log).toEqual(['edit:a.js:"old\\n"→"new\\n"']);
    const created = await cfg.onPermissionRequest({ kind: "write", fileName: path.join(WS, "b.js"), intention: "", diff: "", newFileContents: "b\n", toolCallId: "e2" });
    expect(created.kind).toBe("reject");
    expect(log.at(-1)).toBe('edit:b.js:null→"b\\n"');
  });

  it("a built-in deletion goes the delete_file way (a step), not refused", async () => {
    const { cfg, log } = await config();
    const out = await cfg.onPermissionRequest({ kind: "write", fileName: path.join(WS, "c.js"), intention: "Drop it", diff: "", fileEdits: [{ before: { path: path.join(WS, "c.js"), content: "c\n" } }], toolCallId: "e3" });
    expect(out.kind).toBe("reject");
    expect(out.feedback).toContain("deleted c.js");
    expect(log).toEqual(["delete:c.js"]);
  });
});

describe("Claude: the backend's own tools", () => {
  async function options() {
    const calls: any[] = [];
    const sdk: ClaudeSdk = {
      tool: ((name: string) => ({ name })) as any,
      createSdkMcpServer: ((o: any) => ({ type: "sdk", name: o.name, tools: o.tools })) as any,
      query: ((p: any) => (calls.push(p.options), Object.assign((async function* () {})(), { interrupt: async () => {}, close: () => {} }))) as any,
    };
    const t = tools();
    await createClaudeAgentFactory({ provider: "anthropic", model: "m", settings: { apiKey: "k" } }, { sdk }).create({ workspace: WS, model: "m", hooks: t.hooks });
    const o = calls[0];
    const sig = { signal: new AbortController().signal };
    const pre = (tool_name: string, tool_input: unknown, id: string) => o.hooks.PreToolUse[0].hooks[0]({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: id }, id, sig);
    const post = (tool_name: string, tool_response: unknown, id: string) => o.hooks.PostToolUse[0].hooks[0]({ hook_event_name: "PostToolUse", tool_name, tool_input: {}, tool_response, tool_use_id: id }, id, sig);
    return { o, log: t.log, pre, post, sig };
  }

  it("offers Bash, the file editors, web and sub-agents", async () => {
    const { o } = await options();
    for (const t of ["Read", "Bash", "Edit", "Write", "MultiEdit", "WebFetch", "WebSearch", "Task"]) expect(o.tools).toContain(t);
    for (const t of ["Bash", "Edit", "Write", "MultiEdit", "WebFetch", "WebSearch", "Task"]) expect(CLAUDE_DISALLOWED_TOOLS).not.toContain(t);
    expect(CLAUDE_DISALLOWED_TOOLS).toContain("NotebookEdit");
  });

  it("web and sub-agents: approved at live, ended with their result", async () => {
    const { pre, post, log } = await options();
    expect((await pre("WebSearch", { query: "q" }, "w1")).hookSpecificOutput.permissionDecision).toBe("allow");
    await post("WebSearch", { results: ["r"] }, "w1");
    expect(log).toEqual(["toolStart:w1:WebSearch", 'toolEnd:w1:{"results":["r"]}']);
  });

  it("Bash: approved at live, its output shown when it ends", async () => {
    const { pre, post, log, o, sig } = await options();
    expect((await pre("Bash", { command: "ls" }, "b1")).hookSpecificOutput.permissionDecision).toBe("allow");
    expect(await o.canUseTool("Bash", { command: "ls" }, sig)).toMatchObject({ behavior: "allow" });
    await post("Bash", { stdout: "a.txt\n", stderr: "" }, "b1");
    expect(log).toEqual(["shellStart:b1:ls", "shellEnd:b1:a.txt\n"]);
  });

  it("Edit / Write / MultiEdit: denied — and typed in the shared editor instead", async () => {
    await fs.mkdir(WS, { recursive: true });
    await fs.writeFile(path.join(WS, "c.js"), "one two one\n");
    const { pre, log } = await options();
    const edit = await pre("Edit", { file_path: path.join(WS, "c.js"), old_string: "two", new_string: "2" }, "e1");
    expect(edit.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(edit.hookSpecificOutput.permissionDecisionReason).toMatch(/^Applied in the navigator's shared editor/);
    expect(log.at(-1)).toBe('edit:c.js:"one two one\\n"→"one 2 one\\n"');
    await pre("MultiEdit", { file_path: path.join(WS, "c.js"), edits: [{ old_string: "one", new_string: "1", replace_all: true }, { old_string: "two", new_string: "2" }] }, "e2");
    expect(log.at(-1)).toBe('edit:c.js:"one two one\\n"→"1 2 1\\n"');
    await pre("Write", { file_path: path.join(WS, "d.js"), content: "d\n" }, "e3");
    expect(log.at(-1)).toBe('edit:d.js:null→"d\\n"');
    const missing = await pre("Edit", { file_path: path.join(WS, "c.js"), old_string: "zzz", new_string: "y" }, "e4");
    expect(missing.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(missing.hookSpecificOutput.permissionDecisionReason).toMatch(/not found/);
  });
});
