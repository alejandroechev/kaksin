import type { ModelInfo } from "../../shared/protocol";
import { ResumeUnavailable, type AgentCreateOptions, type AgentFactory, type AgentHooks, type DriverAgent } from "./types";
import type { ProviderSettings } from "./agentSettings";
import { z } from "zod";
import { driverSystemPrompt } from "./systemPrompt";
import { CUSTOM_TOOL_SPECS, READ_TOOL_SPECS } from "./toolSpecs";
import { toolSchema } from "./llmApi";
import { gatedRead } from "./gating";
import { globFiles, grepFiles, viewFile } from "./readTools";
import { TurnTracker } from "./turns";
import { ABORTED_RESULT } from "../tools/toolHost";
import { readActivity } from "../../shared/activity";

type Sdk = typeof import("@openai/agents");
/** The parts of @openai/agents the adapter uses (injectable for tests). */
export type AgentsSdk = Pick<Sdk, "Agent" | "run" | "tool" | "OpenAIResponsesModel" | "OpenAIChatCompletionsModel" | "setTracingDisabled">;

export interface OpenAIConfig {
  provider: "openai" | "azure" | "compatible";
  model: string;
  settings: ProviderSettings;
}

/** A model client: `openai`'s OpenAI or AzureOpenAI (only models.list is used directly). */
export interface ModelClient {
  models: { list(): Promise<unknown> | AsyncIterable<unknown> };
}

export const AZURE_DEFAULT_API_VERSION = "2024-10-21";
/** The agent loop's model-call budget for one navigator turn (each tool call is one). */
export const OPENAI_MAX_TURNS = 1000;

/** How the `openai` client is constructed for a provider. */
export function openaiClientOptions(cfg: OpenAIConfig): { kind: "openai" | "azure"; options: Record<string, string> } {
  const s = cfg.settings;
  if (cfg.provider === "azure") {
    return { kind: "azure", options: { apiKey: s.apiKey ?? "", endpoint: s.endpoint ?? "", apiVersion: s.apiVersion || AZURE_DEFAULT_API_VERSION, deployment: cfg.model } };
  }
  if (cfg.provider === "compatible") return { kind: "openai", options: { apiKey: s.apiKey || "not-needed", baseURL: s.baseUrl ?? "" } };
  return { kind: "openai", options: { apiKey: s.apiKey ?? "", ...(s.baseUrl ? { baseURL: s.baseUrl } : {}) } };
}

async function defaultMakeClient(cfg: OpenAIConfig): Promise<ModelClient> {
  const { default: OpenAI, AzureOpenAI } = await import("openai");
  const { kind, options } = openaiClientOptions(cfg);
  return (kind === "azure" ? new AzureOpenAI(options) : new OpenAI(options)) as unknown as ModelClient;
}

const NOT_CHAT = /embedding|tts|whisper|dall-e|moderation|transcribe|audio|realtime|image|search|davinci|babbage|sora/i;

/** The configured model, else a current GPT model if listed, else the first. */
export function pickOpenAIModel(models: readonly ModelInfo[], configured: string): string {
  if (configured) return configured;
  for (const id of ["gpt-5.5", "gpt-5", "gpt-4.1", "gpt-4o"]) if (models.some((m) => m.id === id)) return id;
  return (models.find((m) => /^gpt-/.test(m.id)) ?? models[0])?.id ?? "";
}

/** Function calls an abort left unanswered get an ABORTED result, so the next request is valid. */
export function sanitizeHistory(items: any[]): any[] {
  const answered = new Set(items.filter((i) => i?.type === "function_call_result").map((i) => i.callId));
  const out: any[] = [];
  for (const i of items) {
    out.push(i);
    if (i?.type === "function_call" && !answered.has(i.callId)) {
      out.push({ type: "function_call_result", callId: i.callId, name: i.name, status: "completed", output: { type: "text", text: ABORTED_RESULT } });
    }
  }
  return out;
}

/** The stored history's budget (the session file caps handles at 4 MB). */
export const OPENAI_HISTORY_MAX_BYTES = 2 * 1024 * 1024;

/** Drops the oldest items until the history fits `maxBytes`; it always starts with a navigator message. */
export function trimOpenAIHistory(items: any[], maxBytes = OPENAI_HISTORY_MAX_BYTES): any[] {
  let start = 0;
  const size = (from: number) => JSON.stringify(items.slice(from)).length;
  while (start < items.length && size(start) > maxBytes) {
    start++;
    while (start < items.length && items[start]?.role !== "user") start++;
  }
  return items.slice(start);
}

/**
 * Strict function tools (what OpenAI's API wants) can't have plain optional fields: each
 * becomes nullable ("null" means "not given"), and still optional when parsed, for
 * OpenAI-compatible servers that don't enforce the schema and let a model omit it.
 */
export function strictShape(shape: z.ZodRawShape): z.ZodRawShape {
  const out: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(shape)) {
    if (v instanceof z.ZodOptional) {
      const inner = (v.unwrap() as z.ZodType).nullable().optional();
      out[k] = v.description ? inner.describe(v.description) : inner;
    } else out[k] = v as z.ZodType;
  }
  return out as z.ZodRawShape;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

class OpenAIAgent implements DriverAgent {
  readonly kind = "openai" as const;
  private history: any[] = [];
  private ac: AbortController | undefined;
  private readonly turns: TurnTracker;
  private disposed = false;

  constructor(
    private readonly sdk: AgentsSdk,
    readonly agent: unknown,
    private readonly hooks: AgentHooks,
    restored: any[] = [],
  ) {
    this.history = restored;
    this.turns = new TurnTracker(() => {
      if (!this.disposed) hooks.onTurnEnd();
    });
  }

  async send(prompt: string): Promise<void> {
    if (this.disposed) throw new Error("The session was closed.");
    await this.turns.beforeSend();
    const ac = new AbortController();
    this.ac = ac;
    const input = [...this.history, { role: "user", content: prompt }];
    // A snapshot taken mid-turn (resumeHandle) includes the prompt.
    this.history = input;
    void this.runTurn(input, ac);
  }

  private async runTurn(input: any[], ac: AbortController): Promise<void> {
    let result: any;
    try {
      result = await this.sdk.run(this.agent as never, input, { stream: true, signal: ac.signal, maxTurns: OPENAI_MAX_TURNS });
      for await (const ev of result as AsyncIterable<any>) {
        if (ev?.type === "run_item_stream_event" && ev.name === "message_output_created") {
          const text = (ev.item?.rawItem?.content ?? [])
            .filter((c: any) => c?.type === "output_text")
            .map((c: any) => c.text)
            .join("")
            .trim();
          if (text) this.hooks.onText(text);
        }
      }
      await result.completed;
      if (result.error && !ac.signal.aborted) this.hooks.onError(errorText(result.error));
    } catch (e) {
      if (!ac.signal.aborted && !this.disposed) this.hooks.onError(errorText(e));
    }
    // The conversation so far (with a partial turn's tool calls, answered) carries into the next turn.
    let history: any[] | undefined;
    try {
      history = result?.history;
    } catch {
      history = undefined;
    }
    this.history = sanitizeHistory(Array.isArray(history) && history.length >= input.length ? history : input);
    if (this.ac === ac) this.ac = undefined;
    this.hooks.tools.endReads();
    this.turns.ended();
  }

  async abort(): Promise<void> {
    await this.turns.abort(() => this.ac?.abort());
  }

  resumeHandle(): any[] {
    return trimOpenAIHistory(this.history);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.ac?.abort();
  }
}

export function createOpenAIAgentFactory(cfg: OpenAIConfig, deps: { sdk?: AgentsSdk; makeClient?: (cfg: OpenAIConfig) => ModelClient | Promise<ModelClient> } = {}): AgentFactory {
  const loadSdk = async (): Promise<AgentsSdk> => deps.sdk ?? (await import("@openai/agents"));
  const makeClient = deps.makeClient ?? defaultMakeClient;
  const defaultModel = cfg.model || (cfg.provider === "openai" ? "gpt-5" : "");
  return {
    kind: "openai",
    defaultModel,
    async listModels(): Promise<ModelInfo[]> {
      const client = await makeClient(cfg);
      const page: any = await client.models.list();
      if (cfg.provider === "azure") {
        // Listing checks the endpoint and key; Azure lists base models, not deployments: the deployment is the model.
        return cfg.model ? [{ id: cfg.model, name: `${cfg.model} (deployment)` }] : [];
      }
      const ids: string[] = [];
      if (page && Array.isArray(page.data)) for (const m of page.data) ids.push(m.id);
      else for await (const m of page as AsyncIterable<{ id: string }>) ids.push(m.id);
      const chat = ids.filter((id) => !NOT_CHAT.test(id));
      return (chat.length ? chat : ids).sort().map((id) => ({ id, name: id }));
    },
    async create(opts: AgentCreateOptions): Promise<DriverAgent> {
      const sdk = await loadSdk();
      // Traces would go to OpenAI's tracing backend (with the conversation): keep them off.
      sdk.setTracingDisabled(true);
      const model = opts.model || defaultModel;
      const client = await makeClient({ ...cfg, model });
      const llm = cfg.provider === "openai" ? new sdk.OpenAIResponsesModel(client as never, model) : new sdk.OpenAIChatCompletionsModel(client as never, model);
      const host = opts.hooks.tools;
      const ws = opts.workspace;
      let seq = 0;
      const read = (name: "view" | "glob" | "grep", run: (args: any) => Promise<string>) =>
        sdk.tool({
          name,
          description: READ_TOOL_SPECS[name].description,
          parameters: z.object(strictShape(READ_TOOL_SPECS[name].shape)),
          execute: (args: any) =>
            gatedRead(
              host,
              `read-${++seq}`,
              () => run(args),
              () => opts.hooks.onToolNote(`🔍 ${name} ${String(args?.path ?? args?.pattern ?? "")}`.trim()),
              readActivity(name, args),
            ),
        } as never);
      const tools = [
        ...CUSTOM_TOOL_SPECS.map((spec) =>
          sdk.tool(
            (spec.loose
              ? // Nested objects with optional fields: a non-strict JSON schema (a strict one would make the model fill every field).
                { name: spec.name, description: spec.description, parameters: toolSchema(spec.shape, "openai-chat"), strict: false, execute: (args: unknown) => spec.invoke(host, typeof args === "string" ? JSON.parse(args) : args) }
              : { name: spec.name, description: spec.description, parameters: z.object(strictShape(spec.shape)), execute: (args: unknown) => spec.invoke(host, args) }) as never,
          ),
        ),
        read("view", (a) => viewFile(ws, a)),
        read("glob", (a) => globFiles(ws, a)),
        read("grep", (a) => grepFiles(ws, a)),
      ];
      const agent = new sdk.Agent({
        name: "Kaksin driver",
        instructions: driverSystemPrompt(),
        model: llm,
        tools,
        modelSettings: { parallelToolCalls: false },
      } as never);
      let restored: any[] = [];
      if (opts.resume !== undefined) {
        if (!Array.isArray(opts.resume) || !opts.resume.every((i) => i && typeof i === "object")) throw new ResumeUnavailable("The stored conversation isn't usable.");
        restored = sanitizeHistory(opts.resume);
      }
      return new OpenAIAgent(sdk, agent, opts.hooks, restored);
    },
    async shutdown(): Promise<void> {},
  };
}
