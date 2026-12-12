import http from "node:http";
import type { FakeStep, RecordedRequest } from "./fakeAnthropic";

export interface FakeOpenAI {
  /** Base URL including /v1. */
  url: string;
  /** The server root (for Azure-style endpoints). */
  origin: string;
  requests: RecordedRequest[];
  /** Tool results the driver sent back, in order (call id → output). */
  toolResults: { id: string; text: string }[];
  /** Model requests (Responses or Chat Completions). */
  mainRequests(): RecordedRequest[];
  close(): Promise<void>;
}

/**
 * A minimal OpenAI-compatible server: the Responses API and Chat Completions (JSON or
 * SSE), scripted statelessly (the step is the number of tool results the conversation
 * already holds), plus /models. Azure-style paths (/openai/deployments/<d>/chat/completions)
 * are accepted too.
 */
export async function startFakeOpenAI(opts: {
  script: FakeStep[];
  models?: string[];
  requireKey?: string;
  onStep?: (index: number, step: FakeStep) => void;
  /** Fixed port (default: any free one). */
  port?: number;
}): Promise<FakeOpenAI> {
  const requests: RecordedRequest[] = [];
  const toolResults: { id: string; text: string }[] = [];
  let seq = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      let body: any;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      requests.push({ path: url.pathname, headers: req.headers, body });
      const auth = String(req.headers.authorization ?? req.headers["api-key"] ?? "");
      if (opts.requireKey && !auth.includes(opts.requireKey)) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Incorrect API key provided.", type: "invalid_request_error", code: "invalid_api_key" } }));
        return;
      }
      if (req.method === "GET" && url.pathname.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: (opts.models ?? ["gpt-fake-1", "gpt-fake-mini"]).map((id) => ({ id, object: "model", created: 1, owned_by: "fake" })) }));
        return;
      }
      const id = ++seq;
      if (url.pathname.endsWith("/responses")) {
        const input: any[] = Array.isArray(body?.input) ? body.input : [];
        for (const it of input) if (it?.type === "function_call_output") toolResults.push({ id: it.call_id, text: typeof it.output === "string" ? it.output : JSON.stringify(it.output) });
        const index = input.filter((it) => it?.type === "function_call_output").length;
        const step = opts.script[index] ?? { text: "All done." };
        opts.onStep?.(index, step);
        responses(res, body, step, id);
        return;
      }
      if (url.pathname.endsWith("/chat/completions")) {
        const msgs: any[] = Array.isArray(body?.messages) ? body.messages : [];
        for (const m of msgs) if (m?.role === "tool") toolResults.push({ id: m.tool_call_id, text: typeof m.content === "string" ? m.content : JSON.stringify(m.content) });
        const index = msgs.filter((m) => m?.role === "tool").length;
        const step = opts.script[index] ?? { text: "All done." };
        opts.onStep?.(index, step);
        chat(res, body, step, id);
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `no route ${url.pathname}` } }));
    });
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  // Tool results are re-sent with every request: keep the unique ones, in order.
  const unique = () => {
    const seen = new Set<string>();
    return toolResults.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
  };
  return {
    url: `http://127.0.0.1:${port}/v1`,
    origin: `http://127.0.0.1:${port}`,
    requests,
    get toolResults() {
      return unique();
    },
    mainRequests: () => requests.filter((r) => r.path.endsWith("/responses") || r.path.endsWith("/chat/completions")),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}

function responses(res: http.ServerResponse, body: any, step: FakeStep, n: number): void {
  const output: any[] = [];
  if (step.text) output.push({ type: "message", id: `msg_${n}`, status: "completed", role: "assistant", content: [{ type: "output_text", text: step.text, annotations: [] }] });
  if (step.tool) output.push({ type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: step.tool.name, arguments: JSON.stringify(step.tool.input), status: "completed" });
  const response = {
    id: `resp_${n}`,
    object: "response",
    created_at: 1,
    status: "completed",
    model: body?.model ?? "gpt-fake-1",
    output,
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
    parallel_tool_calls: false,
    tool_choice: "auto",
    tools: [],
    error: null,
    incomplete_details: null,
  };
  if (!body?.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  let sq = 0;
  const ev = (data: any) => res.write(`event: ${data.type}\ndata: ${JSON.stringify({ ...data, sequence_number: sq++ })}\n\n`);
  ev({ type: "response.created", response: { ...response, status: "in_progress", output: [] } });
  output.forEach((item, i) => {
    ev({ type: "response.output_item.added", output_index: i, item: item.type === "message" ? { ...item, content: [], status: "in_progress" } : { ...item, arguments: "", status: "in_progress" } });
    if (item.type === "message") ev({ type: "response.output_text.delta", item_id: item.id, output_index: i, content_index: 0, delta: step.text, logprobs: [] });
    else ev({ type: "response.function_call_arguments.delta", item_id: item.id, output_index: i, delta: item.arguments });
    ev({ type: "response.output_item.done", output_index: i, item });
  });
  ev({ type: "response.completed", response });
  res.end();
}

function chat(res: http.ServerResponse, body: any, step: FakeStep, n: number): void {
  const model = body?.model ?? "gpt-fake-1";
  const toolCalls = step.tool ? [{ id: `call_${n}`, type: "function", function: { name: step.tool.name, arguments: JSON.stringify(step.tool.input) } }] : undefined;
  const finish = step.tool ? "tool_calls" : "stop";
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  if (!body?.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: `chatcmpl_${n}`,
        object: "chat.completion",
        created: 1,
        model,
        choices: [{ index: 0, message: { role: "assistant", content: step.text ?? null, ...(toolCalls ? { tool_calls: toolCalls } : {}) }, finish_reason: finish }],
        usage,
      }),
    );
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const chunk = (delta: any, finish_reason: string | null, extra: any = {}) =>
    res.write(`data: ${JSON.stringify({ id: `chatcmpl_${n}`, object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`);
  chunk({ role: "assistant", content: "" }, null);
  if (step.text) chunk({ content: step.text }, null);
  if (toolCalls) chunk({ tool_calls: toolCalls.map((t, index) => ({ index, ...t })) }, null);
  chunk({}, finish, { usage });
  res.write("data: [DONE]\n\n");
  res.end();
}
