import type { ModelInfo } from "../../shared/protocol";
import { RECOMMENDED_MODELS, type ProviderId } from "../../shared/agents";
import type { AgentCreateOptions, AgentFactory, AgentHooks, DriverAgent } from "./types";
import type { ProviderSettings } from "./agentSettings";
import { z } from "zod";
import { driverSystemPrompt } from "./systemPrompt";
import { CUSTOM_TOOL_SPECS, READ_TOOL_SPECS } from "./toolSpecs";
import { gatedRead } from "./gating";
import { globFiles, grepFiles, viewFile } from "./readTools";
import { TurnTracker } from "./turns";
import { ABORTED_RESULT } from "../tools/toolHost";
import { createLlmClient, protocolFor, toolSchema, type ApiMessage, type ApiTool, type ApiToolCall, type LlmClient, type ApiEndpoint } from "./llmApi";

/**
 * The LLM API mode: PairPilot's own agent loop over a provider's HTTP API, no SDK.
 * Send the conversation and the tool schemas → run the model's tool calls one at a
 * time through the ToolHost (blocking: pacing, interruptions and the rewind hold live
 * there) → append the results → repeat until the model stops calling tools.
 */

export interface ApiConfig {
  provider: ProviderId;
  model: string;
  settings: ProviderSettings;
}

/** Model requests one navigator turn may make (each tool round is one). */
export const API_MAX_STEPS = 1000;

const READS = {
  view: viewFile,
  glob: globFiles,
  grep: grepFiles,
} as const;

export const API_TOOL_NAMES = [...CUSTOM_TOOL_SPECS.map((s) => s.name), ...(Object.keys(READS) as (keyof typeof READS)[])] as const;

/** The configured model, else the first recommended one the provider lists, else the first listed (or the top recommendation). */
export function pickApiModel(provider: ProviderId, models: readonly ModelInfo[], configured: string): string {
  if (configured) return configured;
  const rec = RECOMMENDED_MODELS[provider] ?? [];
  for (const id of rec) if (models.some((m) => m.id === id)) return id;
  return models[0]?.id ?? rec[0] ?? "";
}

class ApiAgent implements DriverAgent {
  readonly kind = "api" as const;
  private history: ApiMessage[] = [];
  private ac: AbortController | undefined;
  private readonly turns: TurnTracker;
  private disposed = false;
  private readonly tools: ApiTool[];
  private readonly validators = new Map<string, z.ZodType>();
  private readonly system = driverSystemPrompt();

  constructor(
    private readonly client: LlmClient,
    private readonly provider: ProviderId,
    private readonly workspace: string,
    private readonly hooks: AgentHooks,
  ) {
    this.turns = new TurnTracker(() => {
      if (!this.disposed) hooks.onTurnEnd();
    });
    const protocol = protocolFor(provider);
    const specs: { name: string; description: string; shape: z.ZodRawShape }[] = [
      ...CUSTOM_TOOL_SPECS,
      ...(Object.keys(READS) as (keyof typeof READS)[]).map((name) => ({ name, ...READ_TOOL_SPECS[name] })),
    ];
    this.tools = specs.map((s) => ({ name: s.name, description: s.description, parameters: toolSchema(s.shape, protocol) }));
    for (const s of specs) this.validators.set(s.name, z.object(s.shape));
  }

  async send(prompt: string): Promise<void> {
    if (this.disposed) throw new Error("The session was closed.");
    await this.turns.beforeSend();
    const ac = new AbortController();
    this.ac = ac;
    this.history.push({ role: "user", text: prompt });
    void this.loop(ac);
  }

  private async loop(ac: AbortController): Promise<void> {
    try {
      for (let step = 0; step < API_MAX_STEPS && !ac.signal.aborted; step++) {
        const reply = await this.client.complete({ system: this.system, tools: this.tools, messages: this.history, signal: ac.signal });
        if (this.disposed) return;
        if (reply.text.trim() || reply.calls.length) this.history.push({ role: "assistant", text: reply.text, calls: reply.calls, ...(reply.raw !== undefined ? { raw: reply.raw } : {}) });
        if (reply.text.trim()) this.hooks.onText(reply.text.trim());
        if (!reply.calls.length) break;
        const results: { id: string; name: string; output: string }[] = [];
        // One at a time, in order: one voice, one caret. A Stop answers the rest ABORTED.
        for (const c of reply.calls) results.push({ id: c.id, name: c.name, output: ac.signal.aborted ? ABORTED_RESULT : await this.run(c) });
        this.history.push({ role: "tool", results });
      }
    } catch (e) {
      if (!ac.signal.aborted && !this.disposed) this.hooks.onError(e instanceof Error ? e.message : String(e));
    } finally {
      if (this.ac === ac) this.ac = undefined;
      this.hooks.tools.endReads();
      this.turns.ended();
    }
  }

  private async run(c: ApiToolCall): Promise<string> {
    const schema = this.validators.get(c.name);
    if (!schema) return `ERROR: ${c.name} is not available in a PairPilot session. Use only: ${API_TOOL_NAMES.join(", ")}.`;
    if (c.argsError) return `ERROR: invalid arguments for ${c.name}: ${c.argsError}`;
    const parsed = schema.safeParse(stripNulls(c.args));
    if (!parsed.success) return `ERROR: invalid arguments for ${c.name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`;
    const args = parsed.data as Record<string, unknown>;
    try {
      const custom = CUSTOM_TOOL_SPECS.find((s) => s.name === c.name);
      if (custom) return await custom.invoke(this.hooks.tools, args);
      const name = c.name as keyof typeof READS;
      return await gatedRead(
        this.hooks.tools,
        c.id,
        () => READS[name](this.workspace, args as never),
        () => this.hooks.onToolNote(`🔍 ${name} ${String(args.path ?? args.pattern ?? "")}`.trim()),
      );
    } catch (e) {
      return `ERROR: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  async abort(): Promise<void> {
    await this.turns.abort(() => this.ac?.abort());
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.ac?.abort();
  }
}

/** Some models send `null` for "not given". */
function stripNulls(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));
}

export function createApiAgentFactory(cfg: ApiConfig, deps: { client?: (ep: ApiEndpoint) => LlmClient; fetch?: typeof fetch } = {}): AgentFactory {
  const makeClient = (model: string) => (deps.client ?? ((ep) => createLlmClient(ep, { fetch: deps.fetch })))({ provider: cfg.provider, model, settings: cfg.settings });
  const defaultModel = cfg.model || (RECOMMENDED_MODELS[cfg.provider]?.[0] ?? "");
  return {
    kind: "api",
    defaultModel,
    listModels: () => makeClient(cfg.model).listModels(),
    pickDefault: (models) => pickApiModel(cfg.provider, models, cfg.model),
    async create(opts: AgentCreateOptions): Promise<DriverAgent> {
      const model = opts.model || defaultModel;
      if (!model) throw new Error("Choose a model first (Settings → Driver → Model).");
      return new ApiAgent(makeClient(model), cfg.provider, opts.workspace, opts.hooks);
    },
    async shutdown(): Promise<void> {},
  };
}
