import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ModelInfo } from "../../shared/protocol";
import { ResumeUnavailable, type AgentCreateOptions, type AgentFactory, type AgentHooks, type DriverAgent } from "./types";
import type { ProviderSettings } from "./agentSettings";
import { backendToolsRule, driverSystemPrompt } from "./systemPrompt";
import { CUSTOM_TOOL_SPECS } from "./toolSpecs";
import { CLAUDE_BACKEND_TOOLS, CLAUDE_MCP_SERVER, CLAUDE_READ_TOOLS, CLAUDE_TOOL_NAMES, NOT_READ, applyClaudeEdits, permissionDecision, postToolUseGate, preToolUseDecision, resultText, toolKind } from "./gating";
import { InputQueue, TurnTracker } from "./turns";
import { readActivity } from "../../shared/activity";

type Sdk = typeof import("@anthropic-ai/claude-agent-sdk");
/** The parts of the Claude Agent SDK the adapter uses (injectable for tests). */
export type ClaudeSdk = Pick<Sdk, "query" | "createSdkMcpServer" | "tool">;

export interface ClaudeConfig {
  provider: "anthropic" | "bedrock" | "vertex";
  model: string;
  settings: ProviderSettings;
  /** Extra env for the Claude Code process (tests isolate CLAUDE_CONFIG_DIR). */
  extraEnv?: Record<string, string>;
}

/**
 * How long one of Pairspective's tool calls may take before the CLI gives up on it. A call
 * blocks while the navigator is paused, rewound or answering ask_navigator, so the bound
 * is long: 24 hours (the MCP tool timeout, and the hook timeout for gated reads).
 * Past it, the CLI fails the call; a read whose hook times out is not executed.
 */
export const CLAUDE_TOOL_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/** Built-ins the driver must never get, on top of the explicit `tools` allow-list. */
export const CLAUDE_DISALLOWED_TOOLS = [
  "BashOutput",
  "KillShell",
  "NotebookEdit",
  "TodoWrite",
  "Skill",
  "SlashCommand",
  "ExitPlanMode",
  "AskUserQuestion",
];

/** Current Claude models on the Anthropic API (used if listing fails). */
export const CLAUDE_API_MODELS: ModelInfo[] = [
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
];
/** Bedrock and Vertex: Claude Code's aliases, which it maps to each provider's model ids. */
export const CLAUDE_ALIASES: ModelInfo[] = [
  { id: "sonnet", name: "Sonnet (latest)" },
  { id: "opus", name: "Opus (latest)" },
  { id: "haiku", name: "Haiku (latest)" },
];

const PROVIDER_FLAGS = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

/** The Claude Code process's environment for a provider (it replaces, not extends, the inherited one). */
export function claudeEnv(cfg: ClaudeConfig, base: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  for (const k of PROVIDER_FLAGS) delete env[k];
  const s = cfg.settings;
  if (cfg.provider === "anthropic") {
    if (s.apiKey) {
      env.ANTHROPIC_API_KEY = s.apiKey;
      delete env.ANTHROPIC_AUTH_TOKEN;
    }
    if (s.baseUrl) env.ANTHROPIC_BASE_URL = s.baseUrl;
    else delete env.ANTHROPIC_BASE_URL;
  } else {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_BASE_URL;
    if (cfg.provider === "bedrock") {
      env.CLAUDE_CODE_USE_BEDROCK = "1";
      if (s.region) env.AWS_REGION = s.region;
    } else {
      env.CLAUDE_CODE_USE_VERTEX = "1";
      if (s.project) env.ANTHROPIC_VERTEX_PROJECT_ID = s.project;
      if (s.region) env.CLOUD_ML_REGION = s.region;
    }
  }
  env.MCP_TOOL_TIMEOUT = String(CLAUDE_TOOL_TIMEOUT_MS);
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  env.DISABLE_AUTOUPDATER = "1";
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "pairspective/1.0.0";
  return { ...env, ...(cfg.extraEnv ?? {}) };
}

/** A path argument (absolute or relative to the workspace) that stays inside the workspace. */
function insideWorkspace(workspace: string, p: unknown): boolean {
  if (p === undefined || p === null || p === "") return true;
  if (typeof p !== "string") return false;
  const rel = path.relative(path.resolve(workspace), path.resolve(workspace, p));
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

function readTarget(input: unknown): unknown {
  const a = (input ?? {}) as Record<string, unknown>;
  return a.file_path ?? a.path;
}

const isRead = (name: string) => (CLAUDE_READ_TOOLS as readonly string[]).includes(name);

/** A read's chip text: the tool and its target, relative to the workspace. */
export function readNote(workspace: string, toolName: string, input: unknown): string {
  const a = (input ?? {}) as Record<string, unknown>;
  let target = String(a.file_path ?? a.pattern ?? a.path ?? "");
  if (path.isAbsolute(target)) target = path.relative(workspace, target) || ".";
  return `🔍 ${toolName} ${target}`.trim();
}

/** Claude Code's config directory (its sessions live in <dir>/projects/<project>/<id>.jsonl). */
export function claudeConfigDir(cfg: ClaudeConfig, env: Record<string, string | undefined> = process.env): string {
  return cfg.extraEnv?.CLAUDE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
}

/** Does Claude Code still have session `id` (any project)? */
export async function claudeSessionExists(configDir: string, id: string): Promise<boolean> {
  if (!/^[\w-]+$/.test(id)) return false;
  let projects: string[];
  try {
    projects = await fs.readdir(path.join(configDir, "projects"));
  } catch {
    return false;
  }
  for (const p of projects) {
    if (
      await fs
        .access(path.join(configDir, "projects", p, `${id}.jsonl`))
        .then(() => true)
        .catch(() => false)
    )
      return true;
  }
  return false;
}

class ClaudeAgent implements DriverAgent {
  readonly kind = "claude" as const;
  private readonly input = new InputQueue<any>();
  private readonly turns: TurnTracker;
  private readonly q: ReturnType<ClaudeSdk["query"]>;
  private disposed = false;
  private sessionId: string | undefined;

  constructor(sdk: ClaudeSdk, options: Record<string, unknown>, private readonly hooks: AgentHooks) {
    this.sessionId = typeof options.resume === "string" ? options.resume : undefined;
    this.turns = new TurnTracker(() => {
      if (!this.disposed) hooks.onTurnEnd();
    });
    this.q = sdk.query({ prompt: this.input, options: options as never });
    void this.pump();
  }

  private async pump(): Promise<void> {
    try {
      for await (const m of this.q as AsyncIterable<any>) this.handle(m);
      if (!this.disposed) this.hooks.onError("The Claude Code session ended.");
    } catch (e) {
      if (!this.disposed) this.hooks.onError(`Claude Code: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (this.turns.isRunning) {
      this.hooks.tools.endReads();
      this.turns.ended();
    }
  }

  private handle(m: any): void {
    if (typeof m?.session_id === "string" && m.session_id) this.sessionId = m.session_id;
    if (m.type === "assistant" && m.parent_tool_use_id === null) {
      for (const block of m.message?.content ?? []) {
        if (block.type === "text" && block.text?.trim()) this.hooks.onText(block.text.trim());
        else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) this.hooks.onReasoning?.(block.thinking);
      }
    } else if (m.type === "system" && m.subtype === "init") {
      const ours = (m.mcp_servers ?? []).find((s: any) => s.name === CLAUDE_MCP_SERVER);
      if (ours && ours.status !== "connected" && ours.status !== "pending") this.hooks.onError(`Pairspective's tool server (${CLAUDE_MCP_SERVER}) is ${ours.status}.`);
    } else if (m.type === "result") {
      // A read whose result never came back (denied, timed out) stops holding rewinds.
      this.hooks.tools.endReads();
      const interrupted = !this.turns.isRunning || m.subtype === "error_during_execution";
      if (m.is_error && !(interrupted && !(m.errors ?? []).length)) {
        const text = (m.errors ?? []).join("; ") || (typeof m.result === "string" ? m.result : "") || m.subtype;
        this.hooks.onError(text);
      }
      this.turns.ended();
    }
  }

  async send(prompt: string): Promise<void> {
    if (this.disposed) throw new Error("The session was closed.");
    await this.turns.beforeSend();
    this.input.push({ type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null });
  }

  async abort(): Promise<void> {
    await this.turns.abort(() => this.q.interrupt());
  }

  resumeHandle(): { sessionId: string } | undefined {
    return this.sessionId ? { sessionId: this.sessionId } : undefined;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.input.close();
    try {
      this.q.close();
    } catch {
      /* ignore */
    }
  }
}

const kindOf = (name: string) => toolKind(name, CLAUDE_TOOL_NAMES, CLAUDE_BACKEND_TOOLS);

/** Claude's own Edit / Write / MultiEdit: the result computed here and typed in the shared editor instead. What the denial says. */
async function claudeEdit(host: AgentCreateOptions["hooks"]["tools"], workspace: string, tool: string, input: Record<string, any>): Promise<string> {
  const file = String(input.file_path ?? "");
  if (!file) return "NOT applied: no file_path.";
  const abs = path.isAbsolute(file) ? file : path.join(workspace, file);
  let current: string | null;
  try {
    current = await fs.readFile(abs, "utf8");
  } catch {
    current = null;
  }
  let after: string;
  if (tool === "Write") after = String(input.content ?? "");
  else {
    if (current === null) return `NOT applied: ${file} doesn't exist. Use Write (or type_code) to create it.`;
    const edits = tool === "MultiEdit" ? ((input.edits as any[]) ?? []) : [input];
    const applied = applyClaudeEdits(current, edits);
    if (!applied.ok) return `NOT applied: ${applied.error}`;
    after = applied.text;
  }
  return (await host.applyExternalEdit({ path: abs, before: current, after, explanation: "" })).message;
}

export function createClaudeAgentFactory(cfg: ClaudeConfig, deps: { sdk?: ClaudeSdk; fetch?: typeof fetch; sessionExists?: (configDir: string, id: string) => Promise<boolean> } = {}): AgentFactory {
  const loadSdk = async (): Promise<ClaudeSdk> => deps.sdk ?? (await import("@anthropic-ai/claude-agent-sdk"));
  const doFetch = deps.fetch ?? fetch;
  const defaultModel = cfg.model || (cfg.provider === "anthropic" ? CLAUDE_API_MODELS[0]!.id : CLAUDE_ALIASES[0]!.id);
  return {
    kind: "claude",
    defaultModel,
    async listModels(): Promise<ModelInfo[]> {
      if (cfg.provider !== "anthropic") return CLAUDE_ALIASES;
      if (!cfg.settings.apiKey) throw new Error("No Anthropic API key.");
      const base = (cfg.settings.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
      const res = await doFetch(`${base}/v1/models?limit=100`, {
        headers: { "x-api-key": cfg.settings.apiKey, "anthropic-version": "2023-06-01" },
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      let body: any;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${body?.error?.message ?? text.slice(0, 200)}`);
      return ((body?.data ?? []) as { id: string; display_name?: string }[]).map((m) => ({ id: m.id, name: m.display_name ?? m.id }));
    },
    async create(opts: AgentCreateOptions): Promise<DriverAgent> {
      let resume: string | undefined;
      if (opts.resume !== undefined) {
        const id = (opts.resume as { sessionId?: unknown } | null)?.sessionId;
        if (typeof id !== "string" || !id) throw new ResumeUnavailable("The stored Claude Code session id isn't usable.");
        if (!(await (deps.sessionExists ?? claudeSessionExists)(claudeConfigDir(cfg), id))) throw new ResumeUnavailable(`Claude Code no longer has session ${id}.`);
        resume = id;
      }
      const sdk = await loadSdk();
      const host = opts.hooks.tools;
      const server = sdk.createSdkMcpServer({
        name: CLAUDE_MCP_SERVER,
        version: "1.0.0",
        timeout: CLAUDE_TOOL_TIMEOUT_MS,
        alwaysLoad: true,
        tools: CUSTOM_TOOL_SPECS.map((spec) =>
          sdk.tool(spec.name, spec.description, spec.shape, async (args: unknown) => ({ content: [{ type: "text" as const, text: await spec.invoke(host, args) }] })),
        ),
      });
      const workspace = opts.workspace;
      const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } });
      const timeout = CLAUDE_TOOL_TIMEOUT_MS / 1000;
      const options = {
        cwd: workspace,
        model: opts.model || defaultModel,
        systemPrompt: driverSystemPrompt("Read, Glob and Grep", backendToolsRule("Bash", "Edit, Write, MultiEdit")),
        mcpServers: { [CLAUDE_MCP_SERVER]: server },
        strictMcpConfig: true,
        // The backend's own tools too: Bash (run at live, mirrored), the editors (typed in the shared editor instead), web and sub-agents.
        tools: [...CLAUDE_READ_TOOLS, ...CLAUDE_BACKEND_TOOLS.shell, ...CLAUDE_BACKEND_TOOLS.edits, ...CLAUDE_BACKEND_TOOLS.others],
        allowedTools: [...CLAUDE_TOOL_NAMES.custom],
        disallowedTools: CLAUDE_DISALLOWED_TOOLS,
        permissionMode: "default",
        settingSources: [],
        // Claude Code keeps the conversation (in its config dir) so a stored session can resume it.
        persistSession: true,
        ...(resume ? { resume } : {}),
        maxTurns: 1000,
        // Anything not pre-approved asks here: reads wait for live; nothing else is allowed.
        canUseTool: async (toolName: string, input: Record<string, unknown>) => {
          if (CLAUDE_TOOL_NAMES.custom.includes(toolName)) return { behavior: "allow", updatedInput: input };
          if (isRead(toolName) && insideWorkspace(workspace, readTarget(input))) {
            const d = await permissionDecision("read", () => host.readPermission());
            return d.kind === "approve-once" ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: NOT_READ };
          }
          // Approved at live by the pre-tool-use hook (the shell, web, MCP tools, sub-agents).
          const k = kindOf(toolName);
          if (k === "shell" || k === "external") return { behavior: "allow", updatedInput: input };
          return { behavior: "deny", message: `${toolName} is not available in a Pairspective session.` };
        },
        hooks: {
          // A read starts only at live and holds rewinds until its result is handed back, at live.
          PreToolUse: [
            {
              timeout,
              hooks: [
                async (input: any) => {
                  const k = kindOf(input.tool_name);
                  const allow = { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const } };
                  if (k === "shell") return (await host.shellStart(input.tool_use_id, String(input.tool_input?.command ?? ""))) === "approved" ? allow : deny("Not run: the navigator interrupted or stopped. Wait for their next message.");
                  if (k === "edit") return deny(await claudeEdit(host, workspace, input.tool_name, input.tool_input ?? {}));
                  if (k === "external") return (await host.toolStart(input.tool_use_id, { tool: input.tool_name, args: input.tool_input })) === "approved" ? allow : deny("Not run: the navigator interrupted or stopped. Wait for their next message.");
                  if (isRead(input.tool_name) && !insideWorkspace(workspace, readTarget(input.tool_input))) return deny("Only files inside the workspace can be read.");
                  const d = await preToolUseDecision(input.tool_name, () => host.readStart(input.tool_use_id, readActivity(input.tool_name, input.tool_input)), CLAUDE_TOOL_NAMES);
                  if (!d.permissionDecision) return {};
                  // The chip shows once the read was approved, at live.
                  if (d.permissionDecision === "allow") opts.hooks.onToolNote(readNote(workspace, input.tool_name, input.tool_input));
                  return { hookSpecificOutput: { hookEventName: "PreToolUse", ...d } };
                },
              ],
            },
          ],
          PostToolUse: [{ timeout, hooks: [async (input: any) => postTool(input.tool_name, input.tool_use_id, input.tool_response)] }],
          PostToolUseFailure: [{ timeout, hooks: [async (input: any) => postTool(input.tool_name, input.tool_use_id, `ERROR: ${input.error ?? "failed"}`)] }],
        },
        env: claudeEnv(cfg),
        ...(process.env.PAIRSPECTIVE_DEBUG_CLAUDE ? { stderr: (d: string) => process.stderr.write(`[claude] ${d}`) } : {}),
      };
      async function postTool(name: string, id: string, response: unknown): Promise<Record<string, never>> {
        const k = kindOf(name);
        if (k === "shell") {
          const r = (response ?? {}) as { stdout?: unknown; stderr?: unknown };
          const output = typeof response === "string" ? response : [r.stdout, r.stderr].filter((x) => typeof x === "string" && x).join("");
          await host.shellEnd(id, { output });
          return {};
        }
        if (k === "external") {
          await host.toolEnd(id, resultText(response));
          return {};
        }
        return postToolUseGate(name, () => host.readEnd(id), CLAUDE_TOOL_NAMES);
      }
      return new ClaudeAgent(sdk, options, opts.hooks);
    },
    async shutdown(): Promise<void> {},
  };
}
