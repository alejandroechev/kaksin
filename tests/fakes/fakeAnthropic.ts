import http from "node:http";

/** One scripted assistant reply: optional text, then optionally one tool call. */
export interface FakeStep {
  text?: string;
  tool?: { name: string; input: Record<string, unknown> };
}

export interface RecordedRequest {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

export interface FakeAnthropic {
  url: string;
  requests: RecordedRequest[];
  /** Tool results the driver sent back, in order (tool_use_id → text). */
  toolResults: { id: string; text: string }[];
  /** The main-loop requests (those offering Pairspective's tools). */
  mainRequests(): RecordedRequest[];
  close(): Promise<void>;
}

const DEFAULT_MODELS = [
  { id: "claude-fake-1", display_name: "Claude Fake 1" },
  { id: "claude-fake-2", display_name: "Claude Fake 2" },
];

/**
 * A minimal Anthropic Messages API: streaming SSE (and JSON) replies with text and
 * tool_use blocks, scripted per request that offers Pairspective's tools; anything
 * else (title generation, side queries) gets a short text reply. GET /v1/models lists models.
 */
export async function startFakeAnthropic(opts: {
  script: FakeStep[];
  models?: { id: string; display_name: string }[];
  requireKey?: string;
  /** Called as a main-loop reply is served (step index = tool results so far in the conversation). */
  onStep?: (index: number, step: FakeStep) => void;
  /** Fixed port (default: any free one). */
  port?: number;
}): Promise<FakeAnthropic> {
  const requests: RecordedRequest[] = [];
  const toolResults: { id: string; text: string }[] = [];
  let seq = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      let body: any = undefined;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      requests.push({ path: url.pathname, headers: req.headers, body });
      if (opts.requireKey && req.headers["x-api-key"] !== opts.requireKey) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: (opts.models ?? DEFAULT_MODELS).map((m) => ({ type: "model", ...m, created_at: "2026-01-01T00:00:00Z" })), has_more: false, first_id: null, last_id: null }));
        return;
      }
      if (url.pathname === "/v1/messages/count_tokens") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 42 }));
        return;
      }
      if (url.pathname !== "/v1/messages") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: `no ${url.pathname}` } }));
        return;
      }
      // Collect tool results this request carries (the last user turn).
      const last = body?.messages?.[body.messages.length - 1];
      if (last?.role === "user" && Array.isArray(last.content)) {
        for (const b of last.content) {
          if (b?.type === "tool_result") {
            const text = typeof b.content === "string" ? b.content : (b.content ?? []).map((c: any) => c?.text ?? "").join("");
            toolResults.push({ id: b.tool_use_id, text });
          }
        }
      }
      const main = Array.isArray(body?.tools) && body.tools.some((t: any) => typeof t?.name === "string" && t.name.endsWith("type_code"));
      // Stateless: the step is the number of tool results the conversation already holds.
      const index = (body?.messages ?? []).reduce((n: number, m: any) => n + (Array.isArray(m.content) ? m.content.filter((b: any) => b?.type === "tool_result").length : 0), 0);
      let step: FakeStep = main ? (opts.script[index] ?? { text: "All done." }) : { text: "ok" };
      // The same script serves the LLM API mode ("say") and the Claude Agent SDK ("mcp__pairpilot__say").
      const offered = new Set<string>((body?.tools ?? []).map((t: any) => t?.name));
      if (step.tool && !offered.has(step.tool.name) && offered.has(`mcp__pairpilot__${step.tool.name}`)) step = { ...step, tool: { ...step.tool, name: `mcp__pairpilot__${step.tool.name}` } };
      if (main) opts.onStep?.(index, step);
      reply(res, body, step, `msg_${++seq}`, `toolu_${seq}`);
    });
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, "127.0.0.1", () => r()));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    toolResults,
    mainRequests: () => requests.filter((r) => r.path === "/v1/messages" && Array.isArray(r.body?.tools) && r.body.tools.some((t: any) => String(t?.name).endsWith("type_code"))),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

function reply(res: http.ServerResponse, body: any, step: FakeStep, id: string, toolId: string): void {
  const model = body?.model ?? "claude-fake-1";
  const content: any[] = [];
  if (step.text) content.push({ type: "text", text: step.text });
  if (step.tool) content.push({ type: "tool_use", id: toolId, name: step.tool.name, input: step.tool.input });
  const stop = step.tool ? "tool_use" : "end_turn";
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  if (!body?.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id, type: "message", role: "assistant", model, content, stop_reason: stop, stop_sequence: null, usage }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const ev = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  ev("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } });
  content.forEach((block, index) => {
    if (block.type === "text") {
      ev("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } });
    } else {
      ev("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
      ev("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    }
    ev("content_block_stop", { type: "content_block_stop", index });
  });
  ev("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
  ev("message_stop", { type: "message_stop" });
  res.end();
}
