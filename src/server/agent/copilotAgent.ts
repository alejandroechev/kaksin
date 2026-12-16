import { CopilotClient, defineTool, type CopilotSession } from "@github/copilot-sdk";
import { z } from "zod";
import { ResumeUnavailable, type AgentCreateOptions, type AgentFactory, type DriverAgent } from "./types";
import { DRIVER_SYSTEM_PROMPT } from "./systemPrompt";
import { CUSTOM_TOOLS, READ_ONLY_BUILTINS, permissionDecision, postToolUseGate, preToolUseDecision, readIdCorrelator } from "./gating";
import { CUSTOM_TOOL_SPECS } from "./toolSpecs";
import { PREFERRED_MODEL } from "./models";
import type { ModelInfo } from "../../shared/protocol";
import { readActivity } from "../../shared/activity";

export { CUSTOM_TOOLS, READ_ONLY_BUILTINS };

/** PAIRPILOT_DEBUG_GATE=1 logs each gated decision (the real smoke run checks reads are gated). */
function traced<T>(what: string, decision: T): T {
  if (process.env.PAIRPILOT_DEBUG_GATE) console.log(`[gate] ${what} → ${JSON.stringify(decision)}`);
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
      handler: (args: unknown) => spec.invoke(host, args),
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
export function copilotSessionConfig(opts: AgentCreateOptions) {
  const tools = opts.hooks.tools;
  // Built-in reads are correlated pre → post by tool call id (in order, on runtimes without one).
  const readId = readIdCorrelator();
  return {
    model: opts.model || PREFERRED_MODEL,
    streaming: true,
    workingDirectory: opts.workspace,
    // Built-in reads wait until the navigator is at live (they're held while rewound).
    onPermissionRequest: async (request: { kind: string }) => traced(`permission ${request.kind}`, await permissionDecision(request.kind, () => tools.readPermission())),
    hooks: {
      // A read starts only at live and holds rewinds until its result is handed back, at live.
      onPreToolUse: async (input: { toolName: string; toolCallId?: string; toolArgs?: unknown }) =>
        traced(`preToolUse ${input.toolName}`, await preToolUseDecision(input.toolName, () => tools.readStart(readId(input.toolCallId, true), readActivity(input.toolName, input.toolArgs)))),
      onPostToolUse: (input: { toolName: string; toolCallId?: string }) => postToolUseGate(input.toolName, () => tools.readEnd(readId(input.toolCallId, false))),
      onPostToolUseFailure: (input: { toolName: string; toolCallId?: string }) => postToolUseGate(input.toolName, () => tools.readEnd(readId(input.toolCallId, false))),
    },
    skipCustomInstructions: true,
    enableSkills: false,
    enableSessionStore: false,
    mcpServers: {},
    availableTools: [...READ_ONLY_BUILTINS, ...CUSTOM_TOOLS],
    systemMessage: { mode: "append" as const, content: DRIVER_SYSTEM_PROMPT },
    tools: buildTools(opts),
  };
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
