import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  anthropicRequest,
  createLlmClient,
  geminiRequest,
  httpJson,
  openaiChatRequest,
  parseAnthropic,
  parseGemini,
  parseOpenAIChat,
  protocolFor,
  toolSchema,
  type ApiMessage,
  type ApiTool,
} from "../src/server/agent/llmApi";

const TOOLS: ApiTool[] = [{ name: "say", description: "Speak.", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }];

/** A turn that called two tools, then the navigator's next prompt. */
const HISTORY: ApiMessage[] = [
  { role: "user", text: "build it" },
  {
    role: "assistant",
    text: "On it.",
    calls: [
      { id: "c1", name: "say", args: { text: "hi" } },
      { id: "c2", name: "view", args: { path: "a.js" } },
    ],
  },
  {
    role: "tool",
    results: [
      { id: "c1", name: "say", output: "said" },
      { id: "c2", name: "view", output: "1\tx" },
    ],
  },
  { role: "user", text: "next" },
];

describe("tool schemas", () => {
  it("JSON Schema from the zod shape, without $schema or the safe-integer bounds; Gemini also without additionalProperties", () => {
    const shape = { path: z.string().describe("p"), n: z.number().int().optional() };
    const s = toolSchema(shape, "anthropic") as any;
    expect(s.$schema).toBeUndefined();
    expect(s.properties.n).toEqual({ type: "integer" });
    expect(s.required).toEqual(["path"]);
    expect(s.properties.path.description).toBe("p");
    const g = toolSchema(shape, "gemini") as any;
    expect(JSON.stringify(g)).not.toContain("additionalProperties");
  });

  it("each provider speaks one of three protocols", () => {
    expect(protocolFor("anthropic")).toBe("anthropic");
    expect(protocolFor("gemini")).toBe("gemini");
    for (const p of ["openai", "azure", "ollama", "lmstudio", "openrouter", "groq", "compatible"] as const) expect(protocolFor(p)).toBe("openai-chat");
  });
});

describe("Anthropic Messages API", () => {
  it("tool_use / tool_result blocks, no parallel tool use, and consecutive user content merged", () => {
    const body = anthropicRequest("claude-x", "SYS", TOOLS, HISTORY) as any;
    expect(body).toMatchObject({ model: "claude-x", system: "SYS", tool_choice: { type: "auto", disable_parallel_tool_use: true } });
    expect(body.max_tokens).toBeGreaterThanOrEqual(8192);
    expect(body.tools).toEqual([{ name: "say", description: "Speak.", input_schema: TOOLS[0]!.parameters }]);
    expect(body.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(body.messages[1].content).toEqual([
      { type: "text", text: "On it." },
      { type: "tool_use", id: "c1", name: "say", input: { text: "hi" } },
      { type: "tool_use", id: "c2", name: "view", input: { path: "a.js" } },
    ]);
    expect(body.messages[2].content).toEqual([
      { type: "tool_result", tool_use_id: "c1", content: "said" },
      { type: "tool_result", tool_use_id: "c2", content: "1\tx" },
      { type: "text", text: "next" },
    ]);
  });

  it("echoes the assistant's raw content blocks; parses text and tool_use", () => {
    const raw = [{ type: "thinking", thinking: "…", signature: "s" }, { type: "text", text: "Hi" }];
    const body = anthropicRequest("m", "S", TOOLS, [{ role: "user", text: "a" }, { role: "assistant", text: "Hi", calls: [], raw }, { role: "user", text: "b" }]) as any;
    expect(body.messages[1].content).toBe(raw);
    const reply = parseAnthropic({ content: [{ type: "text", text: "Hello " }, { type: "text", text: "there" }, { type: "tool_use", id: "t1", name: "say", input: { text: "x" } }] });
    expect(reply).toMatchObject({ text: "Hello there", calls: [{ id: "t1", name: "say", args: { text: "x" } }] });
  });
});

describe("OpenAI Chat Completions", () => {
  it("system first, assistant tool_calls with JSON arguments, one tool message per result", () => {
    const body = openaiChatRequest("gpt-x", "SYS", TOOLS, HISTORY, { parallel: false }) as any;
    expect(body.parallel_tool_calls).toBe(false);
    expect(body.tools).toEqual([{ type: "function", function: { name: "say", description: "Speak.", parameters: TOOLS[0]!.parameters } }]);
    expect(body.messages).toEqual([
      { role: "system", content: "SYS" },
      { role: "user", content: "build it" },
      {
        role: "assistant",
        content: "On it.",
        tool_calls: [
          { id: "c1", type: "function", function: { name: "say", arguments: '{"text":"hi"}' } },
          { id: "c2", type: "function", function: { name: "view", arguments: '{"path":"a.js"}' } },
        ],
      },
      { role: "tool", tool_call_id: "c1", content: "said" },
      { role: "tool", tool_call_id: "c2", content: "1\tx" },
      { role: "user", content: "next" },
    ]);
    // Local servers don't all know parallel_tool_calls: it's only sent when asked.
    expect(openaiChatRequest("m", "S", TOOLS, HISTORY, {}) as any).not.toHaveProperty("parallel_tool_calls");
  });

  it("parses tool calls; bad JSON arguments become an argument error, a missing id gets one", () => {
    const r = parseOpenAIChat({
      choices: [{ message: { content: null, tool_calls: [{ id: "x1", function: { name: "say", arguments: '{"text":"a"}' } }, { function: { name: "say", arguments: "{oops" } }] } }],
    });
    expect(r.text).toBe("");
    expect(r.calls[0]).toEqual({ id: "x1", name: "say", args: { text: "a" } });
    expect(r.calls[1]!.id).toMatch(/\S/);
    expect(r.calls[1]!.argsError).toMatch(/JSON/);
    expect(parseOpenAIChat({ choices: [{ message: { content: "done" } }] })).toEqual({ text: "done", calls: [] });
  });
});

describe("Google Gemini generateContent", () => {
  it("user/model contents, functionResponse (with the model's id only when it sent one), raw parts echoed", () => {
    const raw = [{ text: "On it." }, { functionCall: { name: "say", args: { text: "hi" } }, thoughtSignature: "sig-1" }, { functionCall: { id: "g2", name: "view", args: { path: "a.js" } } }];
    const history: ApiMessage[] = [
      HISTORY[0]!,
      { role: "assistant", text: "On it.", calls: [{ id: "gen-1", name: "say", args: { text: "hi" }, synthetic: true }, { id: "g2", name: "view", args: { path: "a.js" } }], raw },
      HISTORY[2]!,
      HISTORY[3]!,
    ];
    (history[2] as any).results = [
      { id: "gen-1", name: "say", output: "said" },
      { id: "g2", name: "view", output: "1\tx" },
    ];
    const body = geminiRequest("SYS", TOOLS, history) as any;
    expect(body.systemInstruction).toEqual({ parts: [{ text: "SYS" }] });
    expect(body.tools).toEqual([{ functionDeclarations: [{ name: "say", description: "Speak.", parameters: TOOLS[0]!.parameters }] }]);
    expect(body.contents.map((c: any) => c.role)).toEqual(["user", "model", "user"]);
    expect(body.contents[1].parts).toBe(raw);
    expect(body.contents[2].parts).toEqual([
      { functionResponse: { name: "say", response: { result: "said" } } },
      { functionResponse: { id: "g2", name: "view", response: { result: "1\tx" } } },
      { text: "next" },
    ]);
  });

  it("parses text and function calls (thoughts skipped), and reports a blocked prompt", () => {
    const r = parseGemini({ candidates: [{ content: { role: "model", parts: [{ text: "thinking…", thought: true }, { text: "Hi" }, { functionCall: { name: "say", args: { text: "x" } } }] } }] });
    expect(r.text).toBe("Hi");
    expect(r.calls).toEqual([{ id: expect.any(String), name: "say", args: { text: "x" }, synthetic: true }]);
    expect(() => parseGemini({ promptFeedback: { blockReason: "SAFETY" } })).toThrow(/SAFETY/);
  });
});

/** A scripted fetch: each call takes the next response (or throws it). */
function scriptedFetch(responses: Array<Response | Error>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const r = responses.shift();
    if (!r) throw new Error("no more responses");
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  return { f, calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("HTTP: errors and retries", () => {
  it("retries 429 and 5xx with backoff (Retry-After honoured), then succeeds", async () => {
    const { f, calls } = scriptedFetch([json(429, { error: { message: "slow down" } }, { "retry-after": "2" }), json(503, { error: { message: "busy" } }), json(200, { ok: 1 })]);
    const waits: number[] = [];
    const out = await httpJson("http://x/y", { method: "POST" }, { label: "Test API", fetch: f, sleep: async (ms) => void waits.push(ms) });
    expect(out).toEqual({ ok: 1 });
    expect(calls.length).toBe(3);
    expect(waits[0]).toBe(2000);
    expect(waits[1]).toBeGreaterThan(0);
  });

  it("gives up after the retries with the provider's own message; 4xx isn't retried", async () => {
    const busy = scriptedFetch([json(500, { error: { message: "overloaded" } }), json(500, { error: { message: "overloaded" } }), json(500, { error: { message: "overloaded" } })]);
    await expect(httpJson("http://x", {}, { label: "Anthropic API", fetch: busy.f, sleep: async () => {} })).rejects.toThrow("Anthropic API 500: overloaded");
    expect(busy.calls.length).toBe(3);
    const bad = scriptedFetch([json(401, { error: { message: "Incorrect API key provided." } })]);
    await expect(httpJson("http://x", {}, { label: "OpenAI", fetch: bad.f, sleep: async () => {} })).rejects.toThrow("OpenAI 401: Incorrect API key provided.");
    expect(bad.calls.length).toBe(1);
    // Ollama's errors are plain strings.
    const ollama = scriptedFetch([json(404, { error: "model 'nope' not found" })]);
    await expect(httpJson("http://x", {}, { label: "Ollama", fetch: ollama.f, sleep: async () => {} })).rejects.toThrow("Ollama 404: model 'nope' not found");
  });

  it("a server that can't be reached is a connection error; an abort isn't retried", async () => {
    const down = scriptedFetch([new TypeError("fetch failed"), new TypeError("fetch failed"), new TypeError("fetch failed")]);
    await expect(httpJson("http://127.0.0.1:9/v1/x", {}, { label: "X", fetch: down.f, sleep: async () => {} })).rejects.toThrow(/^Connection error: could not reach http:\/\/127\.0\.0\.1:9/);
    // The navigator interrupts while the request is in flight.
    const ac = new AbortController();
    let calls = 0;
    const inFlight = (async () => {
      calls++;
      ac.abort();
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    }) as unknown as typeof fetch;
    await expect(httpJson("http://x", {}, { label: "X", fetch: inFlight, sleep: async () => {}, signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
  });
});

describe("the client: URLs, headers, model lists", () => {
  const reply = { content: [{ type: "text", text: "ok" }] };
  const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

  it("Anthropic: x-api-key and version, default or custom base URL", async () => {
    const { f, calls } = scriptedFetch([json(200, reply), json(200, { data: [{ id: "claude-a", display_name: "Claude A" }] })]);
    const c = createLlmClient({ provider: "anthropic", model: "claude-a", settings: { apiKey: "k-a" } }, { fetch: f });
    expect((await c.complete({ system: "S", tools: TOOLS, messages: [{ role: "user", text: "hi" }] })).text).toBe("ok");
    expect(calls[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(header(calls[0]!.init, "x-api-key")).toBe("k-a");
    expect(header(calls[0]!.init, "anthropic-version")).toBe("2023-06-01");
    expect(await c.listModels()).toEqual([{ id: "claude-a", name: "Claude A" }]);
    expect(calls[1]!.url).toBe("https://api.anthropic.com/v1/models?limit=1000");
  });

  it("OpenAI-compatible presets: base URLs, bearer key only when there is one, OpenRouter's title", async () => {
    const chat = { choices: [{ message: { content: "ok" } }] };
    const cases = [
      { provider: "openai", key: "sk-o", url: "https://api.openai.com/v1/chat/completions" },
      { provider: "ollama", key: undefined, url: "http://localhost:11434/v1/chat/completions" },
      { provider: "lmstudio", key: undefined, url: "http://localhost:1234/v1/chat/completions" },
      { provider: "openrouter", key: "sk-or", url: "https://openrouter.ai/api/v1/chat/completions" },
      { provider: "groq", key: "gsk", url: "https://api.groq.com/openai/v1/chat/completions" },
    ] as const;
    for (const k of cases) {
      const { f, calls } = scriptedFetch([json(200, chat)]);
      await createLlmClient({ provider: k.provider, model: "m", settings: k.key ? { apiKey: k.key } : {} }, { fetch: f }).complete({ system: "S", tools: TOOLS, messages: [{ role: "user", text: "hi" }] });
      expect(calls[0]!.url).toBe(k.url);
      expect(header(calls[0]!.init, "authorization")).toBe(k.key ? `Bearer ${k.key}` : null);
      if (k.provider === "openrouter") expect(header(calls[0]!.init, "x-title")).toBe("Pairspective");
      const body = JSON.parse(String(calls[0]!.init.body));
      expect("parallel_tool_calls" in body).toBe(k.provider === "openai");
    }
  });

  it("a custom base URL wins over the preset; trailing slashes are fine", async () => {
    const { f, calls } = scriptedFetch([json(200, { object: "list", data: [{ id: "b" }, { id: "a" }, { id: "text-embedding-3-small" }] })]);
    const models = await createLlmClient({ provider: "compatible", model: "", settings: { baseUrl: "http://h:8000/v1/" } }, { fetch: f }).listModels();
    expect(calls[0]!.url).toBe("http://h:8000/v1/models");
    expect(models.map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("Azure: the deployment URL, api-key header and api-version; listing checks the key and returns the deployment", async () => {
    const { f, calls } = scriptedFetch([json(200, { choices: [{ message: { content: "ok" } }] }), json(200, { data: [] })]);
    const c = createLlmClient({ provider: "azure", model: "my-dep", settings: { endpoint: "https://r.openai.azure.com/", apiKey: "az", apiVersion: "2025-01-01" } }, { fetch: f });
    await c.complete({ system: "S", tools: TOOLS, messages: [{ role: "user", text: "hi" }] });
    expect(calls[0]!.url).toBe("https://r.openai.azure.com/openai/deployments/my-dep/chat/completions?api-version=2025-01-01");
    expect(header(calls[0]!.init, "api-key")).toBe("az");
    expect(await c.listModels()).toEqual([{ id: "my-dep", name: "my-dep (deployment)" }]);
    expect(calls[1]!.url).toBe("https://r.openai.azure.com/openai/models?api-version=2025-01-01");
  });

  it("Gemini: x-goog-api-key, the model's generateContent URL, and only models that can generate", async () => {
    const { f, calls } = scriptedFetch([
      json(200, { candidates: [{ content: { parts: [{ text: "ok" }] } }] }),
      json(200, {
        models: [
          { name: "models/gemini-x", displayName: "Gemini X", supportedGenerationMethods: ["generateContent", "countTokens"] },
          { name: "models/embed-y", displayName: "Embed Y", supportedGenerationMethods: ["embedContent"] },
        ],
      }),
    ]);
    const c = createLlmClient({ provider: "gemini", model: "gemini-x", settings: { apiKey: "AIza-k" } }, { fetch: f });
    await c.complete({ system: "S", tools: TOOLS, messages: [{ role: "user", text: "hi" }] });
    expect(calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent");
    expect(header(calls[0]!.init, "x-goog-api-key")).toBe("AIza-k");
    expect(await c.listModels()).toEqual([{ id: "gemini-x", name: "Gemini X" }]);
    expect(calls[1]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000");
  });

  it("key-based providers without a key fail before any request", async () => {
    const { f, calls } = scriptedFetch([]);
    await expect(createLlmClient({ provider: "gemini", model: "m", settings: {} }, { fetch: f }).listModels()).rejects.toThrow(/No Google Gemini API key/);
    expect(calls.length).toBe(0);
  });
});
