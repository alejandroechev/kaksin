import { CopilotClient, defineTool, type CopilotSession } from "@github/copilot-sdk";
import { z } from "zod";
import type { AgentCreateOptions, AgentFactory, DriverAgent } from "./types";
import { DRIVER_SYSTEM_PROMPT, TOOL_DESCRIPTIONS } from "./systemPrompt";
import { CUSTOM_TOOLS, READ_ONLY_BUILTINS, permissionDecision, postToolUseGate, preToolUseDecision } from "./gating";
import { PREFERRED_MODEL } from "./models";
import type { ModelInfo } from "../../shared/protocol";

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
  return [
    defineTool("say", {
      description: TOOL_DESCRIPTIONS.say,
      parameters: z.object({ text: z.string().describe("What to say, 1–3 short sentences.") }),
      skipPermission: true,
      handler: (args) => host.say(args),
    }),
    defineTool("type_code", {
      description: TOOL_DESCRIPTIONS.type_code,
      parameters: z.object({
        path: z.string().describe("File path relative to the workspace root."),
        code: z.string().describe("The exact code to type."),
        explanation: z.string().describe("One or two spoken sentences: what you're typing and why."),
        mode: z.enum(["overwrite", "append"]).optional().describe("Default 'overwrite'."),
      }),
      skipPermission: true,
      handler: (args) => host.typeCode(args),
    }),
    defineTool("replace_code", {
      description: TOOL_DESCRIPTIONS.replace_code,
      parameters: z.object({
        path: z.string().describe("File path relative to the workspace root."),
        find: z.string().describe("Exact existing text to replace (must match exactly once)."),
        replace: z.string().describe("Replacement text."),
        explanation: z.string().describe("One or two spoken sentences: what you're changing and why."),
      }),
      skipPermission: true,
      handler: (args) => host.replaceCode(args),
    }),
    defineTool("run_command", {
      description: TOOL_DESCRIPTIONS.run_command,
      parameters: z.object({
        command: z.string().describe("Shell command to run from the workspace root."),
        explanation: z.string().describe("One spoken sentence on why you're running it."),
      }),
      skipPermission: true,
      handler: (args) => host.runCommand(args),
    }),
    defineTool("ask_navigator", {
      description: TOOL_DESCRIPTIONS.ask_navigator,
      parameters: z.object({ question: z.string().describe("A short spoken question.") }),
      skipPermission: true,
      handler: (args) => host.askNavigator(args),
    }),
  ];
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

export const copilotAgentFactory: AgentFactory = {
  kind: "copilot",
  defaultModel: PREFERRED_MODEL,
  async listModels(): Promise<ModelInfo[]> {
    const client = await getClient();
    const models = await client.listModels();
    return models
      .filter((m) => !m.policy || (m.policy as { state?: string }).state !== "disabled")
      .map((m) => ({ id: m.id, name: m.name ?? m.id }));
  },
  async create(opts: AgentCreateOptions): Promise<DriverAgent> {
    const client = await getClient();
    const tools = opts.hooks.tools;
    // Built-in reads are correlated pre → post by tool call id (in order, on runtimes without one).
    const unnamed: string[] = [];
    let seq = 0;
    const readId = (toolCallId: string | undefined, starting: boolean) => {
      if (toolCallId) return toolCallId;
      if (!starting) return unnamed.shift() ?? "";
      const id = `read-${++seq}`;
      unnamed.push(id);
      return id;
    };
    const session = await client.createSession({
      model: opts.model || PREFERRED_MODEL,
      streaming: true,
      workingDirectory: opts.workspace,
      // Built-in reads wait until the navigator is at live (they're held while rewound).
      onPermissionRequest: async (request) => traced(`permission ${request.kind}`, await permissionDecision(request.kind, () => tools.readPermission())),
      hooks: {
        // A read starts only at live and holds rewinds until its result is handed back, at live.
        onPreToolUse: async (input) => traced(`preToolUse ${input.toolName}`, await preToolUseDecision(input.toolName, () => tools.readStart(readId(input.toolCallId, true)))),
        onPostToolUse: (input) => postToolUseGate(input.toolName, () => tools.readEnd(readId(input.toolCallId, false))),
        onPostToolUseFailure: (input) => postToolUseGate(input.toolName, () => tools.readEnd(readId(input.toolCallId, false))),
      },
      skipCustomInstructions: true,
      enableSkills: false,
      enableSessionStore: false,
      mcpServers: {},
      availableTools: [...READ_ONLY_BUILTINS, ...CUSTOM_TOOLS],
      systemMessage: { mode: "append", content: DRIVER_SYSTEM_PROMPT },
      tools: buildTools(opts),
    });
    return new CopilotAgent(session, opts);
  },
  async shutdown(): Promise<void> {
    if (!sharedClient) return;
    try {
      const c = await sharedClient;
      await c.stop();
    } catch {
      /* ignore */
    }
    sharedClient = undefined;
  },
};
