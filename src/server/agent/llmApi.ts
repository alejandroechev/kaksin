import { z } from "zod";
import type { ModelInfo } from "../../shared/protocol";
import { PROVIDER_BASE_URLS, PROVIDER_LABELS, type ProviderId } from "../../shared/agents";
import type { ProviderSettings } from "./agentSettings";

/**
 * The LLM API mode's wire layer: three provider protocols over plain `fetch` (no SDK).
 * A neutral conversation (ApiMessage[]) is converted to each protocol's request, and
 * each reply back to text + tool calls. Errors carry the provider's own message; 429
 * and 5xx are retried a couple of times with backoff.
 */

export type ApiProtocol = "anthropic" | "openai-chat" | "gemini";

export interface ApiToolCall {
  id: string;
  name: string;
  args: unknown;
  /** The arguments couldn't be parsed (the model gets this back as an error). */
  argsError?: string;
  /** Pairspective made the id up (Gemini without call ids): it isn't sent back. */
  synthetic?: boolean;
}

export type ApiMessage =
  | { role: "user"; text: string }
  /** `raw`: the provider's own content for this turn, echoed back verbatim (thinking blocks, Gemini thought signatures). */
  | { role: "assistant"; text: string; calls: ApiToolCall[]; raw?: unknown }
  | { role: "tool"; results: { id: string; name: string; output: string }[] };

export interface ApiTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ApiReply {
  text: string;
  calls: ApiToolCall[];
  raw?: unknown;
}

export interface ApiEndpoint {
  provider: ProviderId;
  model: string;
  settings: ProviderSettings;
}

export interface CompleteRequest {
  system: string;
  tools: ApiTool[];
  messages: ApiMessage[];
  signal?: AbortSignal;
}

export interface LlmClient {
  complete(req: CompleteRequest): Promise<ApiReply>;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
}

export function protocolFor(provider: ProviderId): ApiProtocol {
  return provider === "anthropic" ? "anthropic" : provider === "gemini" ? "gemini" : "openai-chat";
}

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** JSON Schema for a tool's zod shape, trimmed to what every provider accepts. */
export function toolSchema(shape: z.ZodRawShape, protocol: ApiProtocol): Record<string, unknown> {
  const clean = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(clean);
    if (!v || typeof v !== "object") return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === "$schema") continue;
      if (k === "additionalProperties" && protocol === "gemini") continue;
      if ((k === "minimum" && x === -MAX_SAFE) || (k === "maximum" && x === MAX_SAFE)) continue;
      out[k] = clean(x);
    }
    return out;
  };
  return clean(z.toJSONSchema(z.object(shape))) as Record<string, unknown>;
}

let synthSeq = 0;
const synthId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++synthSeq}`;

// ---------------------------------------------------------------- Anthropic Messages

export const ANTHROPIC_MAX_TOKENS = 16_000;

export function anthropicRequest(model: string, system: string, tools: ApiTool[], messages: ApiMessage[]): Record<string, unknown> {
  const out: { role: "user" | "assistant"; content: any }[] = [];
  const userBlocks = (blocks: any[]) => {
    const last = out.at(-1);
    if (last?.role === "user") last.content = [...(typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content), ...blocks];
    else out.push({ role: "user", content: blocks });
  };
  for (const m of messages) {
    if (m.role === "user") userBlocks([{ type: "text", text: m.text }]);
    else if (m.role === "tool") userBlocks(m.results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.output })));
    else {
      const content = m.raw ?? [...(m.text ? [{ type: "text", text: m.text }] : []), ...m.calls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.args ?? {} }))];
      out.push({ role: "assistant", content });
    }
  }
  // A lone text block reads better as a plain string.
  for (const m of out) if (m.role === "user" && Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === "text") m.content = m.content[0].text;
  return {
    model,
    max_tokens: ANTHROPIC_MAX_TOKENS,
    system,
    messages: out,
    tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
    tool_choice: { type: "auto", disable_parallel_tool_use: true },
  };
}

export function parseAnthropic(body: any): ApiReply {
  const content: any[] = Array.isArray(body?.content) ? body.content : [];
  const text = content
    .filter((b) => b?.type === "text")
    .map((b) => b.text)
    .join("");
  const calls = content.filter((b) => b?.type === "tool_use").map((b) => ({ id: String(b.id), name: String(b.name), args: b.input ?? {} }));
  return { text, calls, raw: content };
}

// ---------------------------------------------------------------- OpenAI Chat Completions

export function openaiChatRequest(model: string, system: string, tools: ApiTool[], messages: ApiMessage[], opts: { parallel?: boolean }): Record<string, unknown> {
  const out: any[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.text });
    else if (m.role === "tool") for (const r of m.results) out.push({ role: "tool", tool_call_id: r.id, content: r.output });
    else {
      const msg: any = { role: "assistant", content: m.text || null };
      if (m.calls.length) msg.tool_calls = m.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } }));
      out.push(msg);
    }
  }
  return {
    model,
    messages: out,
    tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })),
    ...(opts.parallel === false ? { parallel_tool_calls: false } : {}),
  };
}

export function parseOpenAIChat(body: any): ApiReply {
  const msg = body?.choices?.[0]?.message ?? {};
  const text = typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map((c: any) => c?.text ?? "").join("") : "";
  const calls: ApiToolCall[] = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).map((tc: any) => {
    const raw = tc?.function?.arguments;
    const call: ApiToolCall = { id: tc?.id ? String(tc.id) : synthId("call"), name: String(tc?.function?.name ?? ""), args: {} };
    if (typeof raw === "string") {
      try {
        call.args = raw.trim() ? JSON.parse(raw) : {};
      } catch (e) {
        call.argsError = `the arguments aren't valid JSON (${(e as Error).message})`;
      }
    } else if (raw && typeof raw === "object") call.args = raw;
    return call;
  });
  return { text, calls };
}

// ---------------------------------------------------------------- Gemini generateContent

export function geminiRequest(system: string, tools: ApiTool[], messages: ApiMessage[]): Record<string, unknown> {
  const contents: { role: "user" | "model"; parts: any }[] = [];
  const synthetic = new Set<string>();
  const userParts = (parts: any[]) => {
    const last = contents.at(-1);
    if (last?.role === "user") last.parts = [...last.parts, ...parts];
    else contents.push({ role: "user", parts });
  };
  for (const m of messages) {
    if (m.role === "user") userParts([{ text: m.text }]);
    else if (m.role === "tool") userParts(m.results.map((r) => ({ functionResponse: { ...(synthetic.has(r.id) ? {} : { id: r.id }), name: r.name, response: { result: r.output } } })));
    else {
      for (const c of m.calls) if (c.synthetic) synthetic.add(c.id);
      const parts = m.raw ?? [...(m.text ? [{ text: m.text }] : []), ...m.calls.map((c) => ({ functionCall: { ...(c.synthetic ? {} : { id: c.id }), name: c.name, args: c.args ?? {} } }))];
      contents.push({ role: "model", parts });
    }
  }
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }],
    toolConfig: { functionCallingConfig: { mode: "AUTO" } },
  };
}

export function parseGemini(body: any): ApiReply {
  const cand = body?.candidates?.[0];
  if (!cand) {
    const reason = body?.promptFeedback?.blockReason;
    throw new Error(reason ? `Gemini blocked the request: ${reason}` : "Gemini returned no candidates.");
  }
  const parts: any[] = Array.isArray(cand.content?.parts) ? cand.content.parts : [];
  const text = parts
    .filter((p) => typeof p?.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("");
  const calls: ApiToolCall[] = parts
    .filter((p) => p?.functionCall)
    .map((p) => {
      const fc = p.functionCall;
      return fc.id ? { id: String(fc.id), name: String(fc.name), args: fc.args ?? {} } : { id: synthId("gemini"), name: String(fc.name), args: fc.args ?? {}, synthetic: true };
    });
  return { text, calls, raw: parts };
}

// ---------------------------------------------------------------- HTTP

export interface HttpOptions {
  /** e.g. "Anthropic API": prefixes error messages. */
  label: string;
  signal?: AbortSignal;
  /** Per attempt (default 10 minutes: local models can be slow). */
  timeoutMs?: number;
  /** Extra attempts after a 429 / 5xx / connection failure (default 2). */
  retries?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export const REQUEST_TIMEOUT_MS = 10 * 60_000;
const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504, 529]);

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortError(): Error {
  return Object.assign(new Error("The request was aborted."), { name: "AbortError" });
}

/** The provider's own error text from an error body. */
export function errorMessage(text: string): string {
  try {
    const b = JSON.parse(text);
    const e = Array.isArray(b) ? b[0]?.error : b?.error;
    if (typeof e === "string") return e;
    if (e?.message) return String(e.message);
    if (typeof b?.message === "string") return b.message;
    if (typeof b?.detail === "string") return b.detail;
  } catch {
    /* not JSON */
  }
  return text.trim().slice(0, 300) || "no details";
}

/** A JSON request with retries; throws `<label> <status>: <provider message>` or `Connection error: …`. */
export async function httpJson(url: string, init: RequestInit, opts: HttpOptions): Promise<any> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? abortableSleep;
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    if (opts.signal?.aborted) throw opts.signal.reason ?? abortError();
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await doFetch(url, { ...init, signal });
    } catch (e) {
      if (opts.signal?.aborted || (e as Error)?.name === "AbortError") throw e;
      const timedOut = timeout.aborted || (e as Error)?.name === "TimeoutError";
      const err = new Error(timedOut ? `${opts.label}: no answer within ${Math.round((opts.timeoutMs ?? REQUEST_TIMEOUT_MS) / 1000)} s.` : `Connection error: could not reach ${originOf(url)} (${causeOf(e)}).`);
      if (attempt < retries && !timedOut) {
        await sleep(backoff(attempt), opts.signal);
        continue;
      }
      throw err;
    }
    const text = await res.text();
    if (res.ok) {
      try {
        return text ? JSON.parse(text) : {};
      } catch {
        throw new Error(`${opts.label}: the answer isn't JSON (${text.slice(0, 120)}).`);
      }
    }
    if (RETRYABLE.has(res.status) && attempt < retries) {
      const after = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 30_000) : backoff(attempt), opts.signal);
      continue;
    }
    throw new Error(`${opts.label} ${res.status}: ${errorMessage(text)}`);
  }
}

const backoff = (attempt: number) => 1000 * 3 ** attempt;

function originOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/[^/]*$/, "")}`;
  } catch {
    return url;
  }
}

function causeOf(e: unknown): string {
  const c = (e as { cause?: { code?: string; message?: string } })?.cause;
  return c?.code ?? c?.message ?? (e as Error)?.message ?? String(e);
}

// ---------------------------------------------------------------- the client

const trimSlash = (s: string) => s.replace(/\/+$/, "");
export const AZURE_API_VERSION = "2024-10-21";
const NOT_CHAT = /embed|tts|whisper|dall-e|moderation|transcribe|audio|realtime|image|davinci|babbage|sora|rerank/i;
const KEYED = new Set<ProviderId>(["anthropic", "openai", "gemini", "openrouter", "groq", "azure"]);

export function createLlmClient(ep: ApiEndpoint, deps: { fetch?: typeof fetch; sleep?: HttpOptions["sleep"]; timeoutMs?: number } = {}): LlmClient {
  const s = ep.settings;
  const protocol = protocolFor(ep.provider);
  const label = ep.provider === "compatible" ? "OpenAI-compatible server" : PROVIDER_LABELS[ep.provider].replace(/ \(.*\)$/, "");
  const base = trimSlash(s.baseUrl || PROVIDER_BASE_URLS[ep.provider] || "");
  const http = (url: string, init: RequestInit, signal?: AbortSignal) => httpJson(url, init, { label, signal, fetch: deps.fetch, sleep: deps.sleep, timeoutMs: deps.timeoutMs });
  const need = () => {
    if (KEYED.has(ep.provider) && !s.apiKey) throw new Error(`No ${label} key.`);
    if (ep.provider === "azure" && !s.endpoint) throw new Error("No Azure OpenAI endpoint.");
    if (!base && ep.provider !== "azure") throw new Error(`No base URL for ${label}.`);
  };
  const json = (headers: Record<string, string>) => ({ "content-type": "application/json", ...headers });

  if (protocol === "anthropic") {
    const headers = () => ({ "x-api-key": s.apiKey ?? "", "anthropic-version": "2023-06-01" });
    return {
      async complete(req) {
        need();
        const body = anthropicRequest(ep.model, req.system, req.tools, req.messages);
        return parseAnthropic(await http(`${base}/v1/messages`, { method: "POST", headers: json(headers()), body: JSON.stringify(body) }, req.signal));
      },
      async listModels(signal) {
        need();
        const b = await http(`${base}/v1/models?limit=1000`, { headers: headers() }, signal);
        return ((b?.data ?? []) as { id: string; display_name?: string }[]).map((m) => ({ id: m.id, name: m.display_name ?? m.id }));
      },
    };
  }

  if (protocol === "gemini") {
    const headers = () => ({ "x-goog-api-key": s.apiKey ?? "" });
    return {
      async complete(req) {
        need();
        const model = ep.model.replace(/^models\//, "");
        const body = geminiRequest(req.system, req.tools, req.messages);
        return parseGemini(await http(`${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, { method: "POST", headers: json(headers()), body: JSON.stringify(body) }, req.signal));
      },
      async listModels(signal) {
        need();
        const b = await http(`${base}/v1beta/models?pageSize=1000`, { headers: headers() }, signal);
        return ((b?.models ?? []) as { name: string; displayName?: string; supportedGenerationMethods?: string[] }[])
          .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent"))
          .map((m) => {
            const id = m.name.replace(/^models\//, "");
            return { id, name: m.displayName ?? id };
          });
      },
    };
  }

  // OpenAI Chat Completions: OpenAI, Azure, and every OpenAI-compatible server.
  const azure = ep.provider === "azure";
  const endpoint = trimSlash(s.endpoint ?? "");
  const apiVersion = s.apiVersion || AZURE_API_VERSION;
  const headers = (): Record<string, string> => {
    if (azure) return { "api-key": s.apiKey ?? "" };
    const h: Record<string, string> = s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {};
    if (ep.provider === "openrouter") Object.assign(h, { "x-title": "Pairspective", "http-referer": "https://alejandroechev.github.io/pairspective/" });
    return h;
  };
  return {
    async complete(req) {
      need();
      const url = azure ? `${endpoint}/openai/deployments/${encodeURIComponent(ep.model)}/chat/completions?api-version=${apiVersion}` : `${base}/chat/completions`;
      const parallel = azure || ep.provider === "openai" ? { parallel: false } : {};
      const body = openaiChatRequest(ep.model, req.system, req.tools, req.messages, parallel);
      return parseOpenAIChat(await http(url, { method: "POST", headers: json(headers()), body: JSON.stringify(body) }, req.signal));
    },
    async listModels(signal) {
      need();
      if (azure) {
        // Checks the endpoint and key; Azure doesn't list deployments: the deployment is the model.
        await http(`${endpoint}/openai/models?api-version=${apiVersion}`, { headers: headers() }, signal);
        return ep.model ? [{ id: ep.model, name: `${ep.model} (deployment)` }] : [];
      }
      const b = await http(`${base}/models`, { headers: headers() }, signal);
      const ids: string[] = ((b?.data ?? []) as { id: string }[]).map((m) => m.id);
      const chat = ids.filter((id) => !NOT_CHAT.test(id));
      return (chat.length ? chat : ids).sort().map((id) => ({ id, name: id }));
    },
  };
}
