import http from "node:http";
import type { FakeStep, RecordedRequest } from "./fakeAnthropic";

export interface FakeGemini {
  /** The base URL (without /v1beta). */
  url: string;
  requests: RecordedRequest[];
  /** Function responses the driver sent back, in order (name → result text). */
  toolResults: { name: string; text: string }[];
  /** generateContent requests. */
  mainRequests(): RecordedRequest[];
  close(): Promise<void>;
}

/**
 * A minimal Gemini API: POST /v1beta/models/<model>:generateContent with function
 * calling (scripted statelessly: the step is the number of functionResponse parts the
 * conversation holds), GET /v1beta/models. Function calls carry no id but a
 * thoughtSignature, which — like the real API — must come back in the history.
 */
export async function startFakeGemini(opts: {
  script: FakeStep[];
  models?: string[];
  requireKey?: string;
  onStep?: (index: number, step: FakeStep) => void;
  port?: number;
}): Promise<FakeGemini> {
  const requests: RecordedRequest[] = [];
  const toolResults: { name: string; text: string }[] = [];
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
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      const key = String(req.headers["x-goog-api-key"] ?? url.searchParams.get("key") ?? "");
      if (opts.requireKey && key !== opts.requireKey) {
        return send(400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } });
      }
      if (req.method === "GET" && url.pathname === "/v1beta/models") {
        const models = (opts.models ?? ["gemini-fake-pro", "gemini-fake-flash"]).map((id) => ({ name: `models/${id}`, displayName: id.replace(/-/g, " "), supportedGenerationMethods: ["generateContent", "countTokens"] }));
        return send(200, { models: [...models, { name: "models/fake-embedding", displayName: "Embedding", supportedGenerationMethods: ["embedContent"] }] });
      }
      const m = /^\/v1beta\/models\/([^:]+):generateContent$/.exec(url.pathname);
      if (req.method !== "POST" || !m) return send(404, { error: { code: 404, message: `no route ${url.pathname}`, status: "NOT_FOUND" } });
      const contents: any[] = Array.isArray(body?.contents) ? body.contents : [];
      // Every model turn that called a function must carry its thought signature back.
      for (const c of contents) {
        if (c?.role !== "model") continue;
        for (const p of c.parts ?? []) {
          if (p?.functionCall && !p.thoughtSignature) return send(400, { error: { code: 400, message: "Function call is missing a thought_signature in functionCall parts.", status: "INVALID_ARGUMENT" } });
        }
      }
      const responses = contents.flatMap((c: any) => (c?.parts ?? []).filter((p: any) => p?.functionResponse));
      const last = contents.at(-1);
      for (const p of last?.parts ?? []) {
        if (p?.functionResponse) toolResults.push({ name: p.functionResponse.name, text: String(p.functionResponse.response?.result ?? JSON.stringify(p.functionResponse.response)) });
      }
      const index = responses.length;
      const step = opts.script[index] ?? { text: "All done." };
      opts.onStep?.(index, step);
      const parts: any[] = [];
      if (step.text) parts.push({ text: step.text });
      if (step.tool) parts.push({ functionCall: { name: step.tool.name, args: step.tool.input }, thoughtSignature: `sig-${index}` });
      send(200, {
        candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
        modelVersion: m[1],
      });
    });
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    get toolResults() {
      return toolResults;
    },
    mainRequests: () => requests.filter((r) => r.path.endsWith(":generateContent")),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}
