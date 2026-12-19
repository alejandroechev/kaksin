import { CopilotClient, defineTool, type CopilotSession } from "@github/copilot-sdk";
import { z } from "zod";
import { ResumeUnavailable, type AgentCreateOptions, type AgentFactory, type DriverAgent } from "./types";
import { backendToolsRule, driverSystemPrompt } from "./systemPrompt";
import { COPILOT_BACKEND_TOOLS, COPILOT_TOOL_NAMES, CUSTOM_TOOLS, NOT_READ, READ_ONLY_BUILTINS, permissionDecision, postToolUseGate, preToolUseDecision, readIdCorrelator, resultText, toolKind } from "./gating";
import { CUSTOM_TOOL_SPECS } from "./toolSpecs";
import { PREFERRED_MODEL } from "./models";
import type { ModelInfo } from "../../shared/protocol";
import { readActivity } from "../../shared/activity";

export { CUSTOM_TOOLS, READ_ONLY_BUILTINS };

/** KAKSIN_DEBUG_GATE=1 logs each gated decision (the real smoke run checks reads are gated). */
function traced<T>(what: string, decision: T): T {
  if (process.env.KAKSIN_DEBUG_GATE) console.log(`[gate] ${what} → ${JSON.stringify(decision)}`);
  return decision;
}

let sharedClient: Promise<CopilotClient> | undefined;

function getClient(): Promise<CopilotClient> {
  if (!sharedClient) {
    // The user's shell may point COPILOT_CLI_PATH at a newer CLI speaking a protocol
    // this SDK version doesn't support. Always use the SDK's bundled runtime.
    delete process.env.COPILOT_CLI_PATH;
    sharedClient = (async () => {
      const client = new CopilotClient();
      await client.start();
      return client;
    })();
    sharedClient.catch(() => (sharedClient = undefined));
  }
  return sharedClient;
}

export function buildTools(opts: AgentCreateOptions) {
  const host = opts.hooks.tools;
  return CUSTOM_TOOL_SPECS.map((spec) =>
    defineTool(spec.name, {
      description: spec.description,
      parameters: z.object(spec.shape),
      skipPermission: true,
      handler: spec.invokeRich
        ? // read_board: Copilot takes the sketch's snapshot as an image.
          async (args: unknown) => {
            const out = await spec.invokeRich!(host, args);
            return out.image ? { textResultForLlm: out.text, binaryResultsForLlm: [{ data: out.image.data, mimeType: out.image.mimeType, type: "image" as const }], resultType: "success" as const } : out.text;
          }
        : (args: unknown) => spec.invoke(host, args),
    }),
  );
}

class CopilotAgent implements DriverAgent {
  readonly kind = "copilot" as const;
  private disposed = false;

  constructor(private readonly session: CopilotSession, private readonly opts: AgentCreateOptions) {
    const { hooks } = opts;
    session.on("assistant.message", (e) => {
      const content = (e.data as { content?: string }).content?.trim();
      if (content) hooks.onText(content);
    });
    session.on("assistant.reasoning", (e) => {
      const content = (e.data as { content?: string }).content;
      if (content?.trim()) hooks.onReasoning?.(content);
    });
    session.on("tool.execution_start", (e) => {
      const d = e.data as { toolName?: string; arguments?: Record<string, unknown> };
      if (d.toolName && (READ_ONLY_BUILTINS as readonly string[]).includes(d.toolName)) {
        const a = d.arguments ?? {};
        const target = a.path ?? a.pattern ?? a.query ?? "";
        hooks.onToolNote(`🔍 ${d.toolName} ${String(target)}`.trim());
      }
    });
    // The backend's own shell: its output, as it streams, into the visible terminal.
    session.on("tool.shell_output" as never, (e: { data: { toolCallId?: string; text?: string } }) => {
      if (e.data.toolCallId && e.data.text) hooks.tools.shellOutput(e.data.toolCallId, e.data.text);
    });
    session.on("session.idle", () => {
      // A read whose result never came back (denied, timed out) stops holding rewinds.
      hooks.tools.endReads();
      if (!this.disposed) hooks.onTurnEnd();
    });
    session.on("session.error", (e) => {
      hooks.onError((e.data as { message?: string }).message ?? "Unknown Copilot session error");
    });
  }

  async send(prompt: string): Promise<void> {
    await this.session.send({ prompt });
  }

  async abort(): Promise<void> {
    await this.session.abort();
  }

  resumeHandle(): { sessionId: string } | undefined {
    const id = this.session.sessionId;
    return id ? { sessionId: id } : undefined;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    try {
      await this.session.disconnect();
    } catch {
      /* ignore */
    }
    void this.opts;
  }
}

/** The parts of CopilotClient the factory uses (injectable for tests). */
export interface CopilotClientLike {
  listModels(): Promise<Array<{ id: string; name?: string; policy?: unknown }>>;
  createSession(config: Parameters<CopilotClient["createSession"]>[0]): Promise<CopilotSession>;
  resumeSession(id: string, config: Parameters<CopilotClient["resumeSession"]>[1]): Promise<CopilotSession>;
  stop(): Promise<unknown>;
}

/** The session config, the same for a new session and a resumed one (the driver rules are re-supplied). */
/** Copilot's driver rules: the shared ones, plus how its own shell, editors and other tools behave here. */
export const COPILOT_SYSTEM_PROMPT = driverSystemPrompt("view, glob and grep", backendToolsRule("bash", "edit, create, apply_patch"));

/**
 * Copilot's own file write (edit / create / apply_patch): each file's change typed in the
 * shared editor instead. What the denial tells the model.
 */
async function applyCopilotWrite(tools: AgentCreateOptions["hooks"]["tools"], request: Record<string, any>): Promise<string> {
  const edits: Array<{ path: string; before: string | null; after: string | null }> = [];
  for (const fe of (request.fileEdits as any[] | undefined) ?? []) {
    const p = fe?.after?.path ?? fe?.before?.path;
    if (typeof p === "string") edits.push({ path: p, before: typeof fe.before?.content === "string" ? fe.before.content : null, after: typeof fe.after?.content === "string" ? fe.after.content : null });
  }
  if (!edits.length && typeof request.newFileContents === "string" && typeof request.fileName === "string") edits.push({ path: request.fileName, before: null, after: request.newFileContents });
  if (!edits.length) return "NOT applied: this edit can't be shown in the navigator's shared editor. Use replace_code or type_code instead.";
  const out: string[] = [];
  for (const e of edits) {
    if (e.after === null) {
      // A deletion goes the same way as delete_file (paced, at live, a step).
      out.push(await tools.deleteFile({ path: e.path, explanation: String(request.intention ?? "") }));
      continue;
    }
    out.push((await tools.applyExternalEdit({ path: e.path, before: e.before, after: e.after, explanation: String(request.intention ?? "") })).message);
  }
  return out.join("\n");
}

export function copilotSessionConfig(opts: AgentCreateOptions) {
  const tools = opts.hooks.tools;
  // Built-in reads are correlated pre → post by tool call id (in order, on runtimes without one).
  const readId = readIdCorrelator();
  let seq = 0;
  const callId = (id: string | undefined) => id ?? `copilot-${++seq}`;
  const kind = (name: string) => toolKind(name, COPILOT_TOOL_NAMES, COPILOT_BACKEND_TOOLS);
  return {
    model: opts.model || PREFERRED_MODEL,
    streaming: true,
    workingDirectory: opts.workspace,
    // Reads, the shell and the rest wait until the navigator is at live; a file write is typed in the shared editor instead.
    onPermissionRequest: async (request: { kind: string; [k: string]: any }) => {
      switch (request.kind) {
        case "shell":
          return traced(
            `permission shell ${request.fullCommandText}`,
            (await tools.shellStart(callId(request.toolCallId), String(request.fullCommandText ?? ""))) === "approved" ? { kind: "approve-once" as const } : { kind: "reject" as const, feedback: NOT_READ.replace("Not read", "Not run") },
          );
        case "write":
          return traced(`permission write ${request.fileName}`, { kind: "reject" as const, feedback: await applyCopilotWrite(tools, request) });
        case "url":
        case "mcp":
          // Started at live by the pre-tool-use hook (a timeline step).
          return traced(`permission ${request.kind}`, { kind: "approve-once" as const });
        default:
          return traced(`permission ${request.kind}`, await permissionDecision(request.kind, () => tools.readPermission()));
      }
    },
    hooks: {
      // A read starts only at live and holds rewinds until its result is handed back, at live; so do
      // web, MCP and sub-agent tools (timeline steps). The shell and the editors go through the permission request.
      onPreToolUse: async (input: { toolName: string; toolCallId?: string; toolArgs?: unknown }) => {
        switch (kind(input.toolName)) {
          case "shell":
          case "edit":
            return traced(`preToolUse ${input.toolName}`, {});
          case "external": {
            const ok = (await tools.toolStart(callId(input.toolCallId), { tool: input.toolName, args: input.toolArgs })) === "approved";
            return traced(`preToolUse ${input.toolName}`, ok ? { permissionDecision: "allow" as const } : { permissionDecision: "deny" as const, permissionDecisionReason: NOT_READ.replace("Not read", "Not run") });
          }
          default:
            return traced(`preToolUse ${input.toolName}`, await preToolUseDecision(input.toolName, () => tools.readStart(readId(input.toolCallId, true), readActivity(input.toolName, input.toolArgs))));
        }
      },
      onPostToolUse: (input: { toolName: string; toolCallId?: string; toolResult?: unknown }) => postTool(input.toolName, input.toolCallId, resultText(input.toolResult)),
      onPostToolUseFailure: (input: { toolName: string; toolCallId?: string; error?: string }) => postTool(input.toolName, input.toolCallId, `ERROR: ${input.error ?? "failed"}`),
    },
    skipCustomInstructions: true,
    enableSkills: false,
    enableSessionStore: false,
    // The backend's own tools: the shell, the editors (typed in the shared editor instead), web, sub-agents, and any MCP tools.
    availableTools: [...READ_ONLY_BUILTINS, ...CUSTOM_TOOLS, ...COPILOT_BACKEND_TOOLS.shell, ...COPILOT_BACKEND_TOOLS.edits, ...COPILOT_BACKEND_TOOLS.others, "mcp:*"],
    systemMessage: { mode: "append" as const, content: COPILOT_SYSTEM_PROMPT },
    tools: buildTools(opts),
  };

  async function postTool(name: string, id: string | undefined, result: string): Promise<Record<string, never>> {
    switch (kind(name)) {
      case "shell":
        await tools.shellEnd(callId(id), { output: result });
        return {};
      case "external":
        await tools.toolEnd(callId(id), result);
        return {};
      default:
        return postToolUseGate(name, () => tools.readEnd(readId(id, false)));
    }
  }
}

export function createCopilotAgentFactory(deps: { client?: () => Promise<CopilotClientLike> } = {}): AgentFactory {
  const client = deps.client ?? (getClient as () => Promise<CopilotClientLike>);
  return {
    kind: "copilot",
    defaultModel: PREFERRED_MODEL,
    async listModels(): Promise<ModelInfo[]> {
      const models = await (await client()).listModels();
      return models.filter((m) => !m.policy || (m.policy as { state?: string }).state !== "disabled").map((m) => ({ id: m.id, name: m.name ?? m.id }));
    },
    async create(opts: AgentCreateOptions): Promise<DriverAgent> {
      const c = await client();
      const config = copilotSessionConfig(opts) as never;
      if (opts.resume === undefined) return new CopilotAgent(await c.createSession(config), opts);
      const id = (opts.resume as { sessionId?: unknown } | null)?.sessionId;
      if (typeof id !== "string" || !id) throw new ResumeUnavailable("The stored Copilot session id isn't usable.");
      let session: CopilotSession;
      try {
        session = await c.resumeSession(id, config);
      } catch (e) {
        throw new ResumeUnavailable(`Copilot couldn't resume session ${id}: ${(e as Error).message}`);
      }
      return new CopilotAgent(session, opts);
    },
    async shutdown(): Promise<void> {
      if (deps.client || !sharedClient) return;
      try {
        const c = await sharedClient;
        await c.stop();
      } catch {
        /* ignore */
      }
      sharedClient = undefined;
    },
  };
}

export const copilotAgentFactory: AgentFactory = createCopilotAgentFactory();
