import { CopilotClient, approveAll, defineTool, type CopilotSession } from "@github/copilot-sdk";
import { z } from "zod";
import type { AgentCreateOptions, AgentFactory, DriverAgent } from "./types";
import { DRIVER_SYSTEM_PROMPT } from "./systemPrompt";
import type { ModelInfo } from "../../shared/protocol";

/** Read-only built-in tools the driver may use; everything else is ours. */
export const READ_ONLY_BUILTINS = ["view", "glob", "grep"] as const;
export const CUSTOM_TOOLS = ["say", "type_code", "replace_code", "run_command", "ask_navigator"] as const;

export const DEFAULT_MODEL = "claude-sonnet-5.5";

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
      description:
        "Speak to the navigator out loud (text-to-speech). Use short, conversational plain sentences — no markdown or code. Returns when speech finished, or an INTERRUPTED message if the navigator cut in.",
      parameters: z.object({ text: z.string().describe("What to say, 1–3 short sentences.") }),
      skipPermission: true,
      handler: (args) => host.say(args),
    }),
    defineTool("type_code", {
      description:
        "Type code into a workspace file at human pace while speaking `explanation` aloud, then save it. mode 'overwrite' (default) replaces the whole file with `code`; mode 'append' adds `code` to the end. Keep each call to roughly 5–40 lines. Returns 'typed N chars into <path>' or an INTERRUPTED message (the part typed so far is usually saved; the message says how to finish).",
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
      description:
        "Replace an exact snippet in an existing workspace file: highlights `find`, speaks `explanation`, deletes the snippet visibly and types `replace` at human pace, then saves. `find` must occur exactly once (copy it exactly, including indentation). Returns an error if not found exactly once, or an INTERRUPTED message (the part done so far is usually saved; the message says how to finish).",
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
      description:
        "Run a shell command in the workspace (the navigator watches the output in a terminal panel). Speaks `explanation` first. 120 s timeout. Returns the exit code and the last ~4 KB of output, or an INTERRUPTED message.",
      parameters: z.object({
        command: z.string().describe("Shell command to run from the workspace root."),
        explanation: z.string().describe("One spoken sentence on why you're running it."),
      }),
      skipPermission: true,
      handler: (args) => host.runCommand(args),
    }),
    defineTool("ask_navigator", {
      description:
        "Ask the navigator a question out loud and wait for their spoken answer. Use at natural decision points. Returns their answer.",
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
  defaultModel: DEFAULT_MODEL,
  async listModels(): Promise<ModelInfo[]> {
    const client = await getClient();
    const models = await client.listModels();
    return models
      .filter((m) => !m.policy || (m.policy as { state?: string }).state !== "disabled")
      .map((m) => ({ id: m.id, name: m.name ?? m.id }));
  },
  async create(opts: AgentCreateOptions): Promise<DriverAgent> {
    const client = await getClient();
    const session = await client.createSession({
      model: opts.model || DEFAULT_MODEL,
      streaming: true,
      workingDirectory: opts.workspace,
      onPermissionRequest: approveAll,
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
