import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { Hub, type HubOptions } from "./hub";
import type { AgentService } from "./agent/service";
import { isAgentKind, isProviderFor, type AgentChoice } from "../shared/agents";
import { cleanTitle, isSessionId } from "../shared/sessions";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export const DEFAULT_STATIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/client");

export interface AppOptions extends HubOptions {
  port: number;
  host?: string;
  staticDir?: string;
}

export interface RunningApp {
  url: string;
  hub: Hub;
  close(): Promise<void>;
}

/** HTTP (static UI) + WebSocket (/ws) server. */
export async function startApp(opts: AppOptions): Promise<RunningApp> {
  const staticDir = opts.staticDir ?? DEFAULT_STATIC_DIR;
  const hub = new Hub(opts);
  await hub.init();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, agent: hub.factory.kind }));
      return;
    }
    if (url.pathname === "/api/fake/log" && hub.factory.debugLog) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(hub.factory.debugLog()));
      return;
    }
    if (url.pathname === "/api/sessions" || url.pathname.startsWith("/api/sessions/")) {
      await sessionsApi(hub, url.pathname, req, res);
      return;
    }
    if (url.pathname.startsWith("/api/agent") && opts.agents) {
      await agentApi(opts.agents, url.pathname, req, res);
      return;
    }
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
    const file = path.resolve(staticDir, rel);
    const inside = file.startsWith(staticDir + path.sep);
    try {
      const data = await fs.readFile(inside ? file : path.join(staticDir, "index.html"));
      res.writeHead(200, { "content-type": MIME[path.extname(inside ? file : "x.html")] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      try {
        const index = await fs.readFile(path.join(staticDir, "index.html"));
        res.writeHead(200, { "content-type": MIME[".html"] });
        res.end(index);
      } catch {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("UI not built. Run `npm run build` (or `npm start`, which builds first).");
      }
    }
  });
  const wss = new WebSocketServer({ server, path: "/ws" });
  // /ws?session=<id>: a session's page; /ws: the sessions home and the start screen.
  wss.on("connection", (ws, req) => {
    const params = new URL(req.url ?? "/ws", "http://localhost").searchParams;
    const id = params.get("session") ?? undefined;
    const lease = params.get("lease");
    hub.attach(ws, isSessionId(id) ? id : id ? "unknown" : undefined, lease ? { lease } : {});
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host ?? "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port;
  return {
    url: `http://localhost:${port}`,
    hub,
    async close() {
      await hub.shutdown();
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
      await hub.factory.shutdown();
    },
  };
}

/** Reads a small JSON body. */
async function readJson(req: http.IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error("Request too large.");
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

/**
 * Only this page may change the driver: a POST must be JSON (so a cross-site form
 * can't send it without a CORS preflight, which is never answered) and, when the
 * browser says where it comes from, from this server's own origin.
 */
export function sameOriginJson(req: http.IncomingMessage): boolean {
  const type = String(req.headers["content-type"] ?? "");
  if (!type.toLowerCase().startsWith("application/json")) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/**
 * The start screen's Agent step. GET /api/agent → options, readiness, masked keys;
 * POST /api/agent/detect → detect again; POST /api/agent/test → list the candidate's
 * models; POST /api/agent → save the choice (next session). Keys go in, never out.
 */
async function agentApi(agents: AgentService, pathname: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    if (req.method === "GET" && pathname === "/api/agent") return json(200, await agents.state());
    if (req.method !== "POST") return json(405, { error: "Method not allowed." });
    if (!sameOriginJson(req)) return json(403, { error: "Forbidden." });
    if (pathname === "/api/agent/detect") return json(200, await agents.state(true));
    const choice = (await readJson(req)) as AgentChoice;
    if (!choice || !isAgentKind(choice.agent) || !isProviderFor(choice.agent, choice.provider)) return json(400, { error: "Unknown agent or provider." });
    if (pathname === "/api/agent/test") return json(200, await agents.test(choice));
    if (pathname === "/api/agent") return json(200, await agents.choose(choice));
    return json(404, { error: "Not found." });
  } catch (e) {
    return json(500, { error: (e as Error).message });
  }
}

/**
 * The sessions home: GET /api/sessions → the list; POST /api/sessions/<id>/rename {title};
 * POST /api/sessions/<id>/end (closes its backend; it resumes later); POST
 * /api/sessions/<id>/delete (removes the stored session, never its workspace); POST
 * /api/sessions/<id>/wheel {action: take | take_now | handback | save, note?, path?,
 * content?, expected?} (take the wheel from scripts; see Room.wheelApi).
 */
async function sessionsApi(hub: Hub, pathname: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    if (pathname === "/api/sessions") return req.method === "GET" ? json(200, hub.sessions()) : json(405, { error: "Method not allowed." });
    const m = /^\/api\/sessions\/([^/]+)\/(rename|end|delete|wheel)$/.exec(pathname);
    if (!m || !isSessionId(m[1])) return json(404, { error: "Not found." });
    if (req.method !== "POST") return json(405, { error: "Method not allowed." });
    if (!sameOriginJson(req)) return json(403, { error: "Forbidden." });
    const id = m[1]!;
    if (m[2] === "rename") {
      const title = cleanTitle(((await readJson(req)) as { title?: unknown })?.title);
      if (!title) return json(400, { error: "Give the session a name." });
      return hub.rename(id, title) ? json(200, { ok: true }) : json(404, { error: "No such session." });
    }
    if (m[2] === "wheel") {
      const room = hub.room(id);
      if (!room) return json(404, { error: "No such session." });
      const out = await room.wheelApi(((await readJson(req)) ?? {}) as Record<string, unknown>);
      return json(out.status, out.body);
    }
    if (m[2] === "end") return (await hub.end(id)) ? json(200, { ok: true }) : json(404, { error: "No such session." });
    return (await hub.delete(id)) ? json(200, { ok: true }) : json(404, { error: "No such session." });
  } catch (e) {
    return json(500, { error: (e as Error).message });
  }
}
