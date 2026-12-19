import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { Hub, type HubOptions } from "./hub";
import type { AgentService } from "./agent/service";
import { isAgentKind, isProviderFor, type AgentChoice } from "../shared/agents";
import { cleanTitle, isSessionId } from "../shared/sessions";
import { createFolder, listFolder, worktreeDefaults, WorkspaceError } from "./workspaces";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

export const DEFAULT_STATIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/client");

export interface AppOptions extends HubOptions {
  port: number;
  host?: string;
  staticDir?: string;
  /** The local credential (default: random per start; KAKSIN_TOKEN in main.ts). */
  token?: string;
  /** Host names the browser may use besides localhost, 127.0.0.1 and [::1]. */
  allowedHosts?: string[];
}

export interface RunningApp {
  url: string;
  hub: Hub;
  /** The local credential: in the served page, and what scripts send (`x-kaksin-token`, `/ws?token=`). */
  token: string;
  close(): Promise<void>;
}

export const TOKEN_HEADER = "x-kaksin-token";
/** The headers from before the renames (Pairspective, PairPilot), still accepted for now. */
export const LEGACY_TOKEN_HEADERS = ["x-pairspective-token", "x-pairpilot-token"];
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** The request is for this machine by a name we expect (a DNS-rebinding page uses its own host name). */
export function allowedHost(req: http.IncomingMessage, extra: readonly string[] = []): boolean {
  const host = req.headers.host;
  if (!host) return false;
  try {
    const name = new URL(`http://${host}`).hostname.toLowerCase();
    return LOOPBACK.has(name) || extra.includes(name);
  } catch {
    return false;
  }
}

/** No Origin (a script), or this server's own. */
export function sameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** The local credential matches (constant time). */
export function tokenOk(given: unknown, token: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** HTTP (static UI) + WebSocket (/ws) server. */
export async function startApp(opts: AppOptions): Promise<RunningApp> {
  const staticDir = opts.staticDir ?? DEFAULT_STATIC_DIR;
  const token = opts.token || randomBytes(24).toString("hex");
  const extraHosts = (opts.allowedHosts ?? []).map((h) => h.toLowerCase());
  const hub = new Hub(opts);
  await hub.init();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!allowedHost(req, extraHosts)) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("Forbidden: unexpected host name.");
      return;
    }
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
    const api = url.pathname === "/api/sessions" || url.pathname.startsWith("/api/sessions/") || url.pathname.startsWith("/api/agent") || url.pathname === "/api/settings" || url.pathname.startsWith("/api/fs/");
    // The sessions and the driver's settings: this page's origin (or none: a script) and the local token, always.
    if (api && (!sameOrigin(req) || !tokenOk(req.headers[TOKEN_HEADER] ?? LEGACY_TOKEN_HEADERS.map((h) => req.headers[h]).find((v) => v !== undefined), token))) {
      res.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Forbidden." }));
      return;
    }
    if (url.pathname === "/api/sessions" || url.pathname.startsWith("/api/sessions/")) {
      await sessionsApi(hub, url.pathname, req, res);
      return;
    }
    if (url.pathname === "/api/settings") {
      // The global settings: GET them; POST a change (JSON), or {"reset": true} for the defaults.
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET") return json(200, hub.global.settings);
      if (req.method !== "POST") return json(405, { error: "Method not allowed." });
      if (!sameOriginJson(req)) return json(403, { error: "Forbidden." });
      try {
        const body = ((await readJson(req)) ?? {}) as Record<string, unknown>;
        const { reset, ...change } = body;
        return json(200, hub.changeSettings(change, reset === true));
      } catch (e) {
        return json(400, { error: (e as Error).message });
      }
    }
    if (url.pathname.startsWith("/api/fs/")) {
      await fsApi(hub, url, req, res);
      return;
    }
    if (url.pathname.startsWith("/api/agent") && opts.agents) {
      await agentApi(opts.agents, url.pathname, req, res);
      return;
    }
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
    const file = path.resolve(staticDir, rel);
    const inside = file.startsWith(staticDir + path.sep);
    // The page carries the local token (only a same-origin page can read it).
    const page = (html: Buffer) => {
      res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" });
      res.end(html.toString("utf8").replace("</head>", `<meta name="kaksin-token" content="${token}"></head>`));
    };
    try {
      const target = inside ? file : path.join(staticDir, "index.html");
      const data = await fs.readFile(target);
      if (path.extname(target) === ".html") return page(data);
      res.writeHead(200, { "content-type": MIME[path.extname(target)] ?? "application/octet-stream" });
      res.end(data);
    } catch {
      try {
        page(await fs.readFile(path.join(staticDir, "index.html")));
      } catch {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("UI not built. Run `npm run build` (or `npm start`, which builds first).");
      }
    }
  });
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    // This machine by an expected name, this page's origin (or a script), and the local token.
    verifyClient: (info: { req: http.IncomingMessage }, cb: (ok: boolean, code?: number) => void) => {
      const params = new URL(info.req.url ?? "/ws", "http://localhost").searchParams;
      const ok = allowedHost(info.req, extraHosts) && sameOrigin(info.req) && tokenOk(params.get("token"), token);
      cb(ok, ok ? undefined : 403);
    },
  });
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
    token,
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
 * A change must be JSON (a cross-site form can't send it without a CORS preflight,
 * which is never answered) from this server's own origin (or a script); the local
 * token was checked before (see startApp).
 */
export function sameOriginJson(req: http.IncomingMessage): boolean {
  const type = String(req.headers["content-type"] ?? "");
  return type.toLowerCase().startsWith("application/json") && sameOrigin(req);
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
 * The workspace chooser: GET /api/fs/list?path= → a folder's subfolders (no path: the last
 * used workspace's folder, else home); POST /api/fs/mkdir {parent, name, git} → {path};
 * GET /api/fs/worktree?path=&task= → a new worktree's defaults (branch, base, path).
 */
async function fsApi(hub: Hub, url: URL, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    if (url.pathname === "/api/fs/list" && req.method === "GET") {
      const last = hub.global.settings.recentWorkspaces?.[0];
      const start = url.searchParams.get("path") || (last && (await fs.stat(path.dirname(last)).then((s) => s.isDirectory(), () => false)) ? path.dirname(last) : os.homedir());
      return json(200, await listFolder(start));
    }
    if (url.pathname === "/api/fs/worktree" && req.method === "GET") return json(200, await worktreeDefaults(url.searchParams.get("path") ?? "", url.searchParams.get("task") ?? ""));
    if (url.pathname === "/api/fs/mkdir" && req.method === "POST") {
      if (!sameOriginJson(req)) return json(403, { error: "Forbidden." });
      const body = ((await readJson(req)) ?? {}) as { parent?: unknown; name?: unknown; git?: unknown };
      return json(200, { path: await createFolder(String(body.parent ?? ""), String(body.name ?? ""), { git: body.git === true }) });
    }
    return json(404, { error: "Not found." });
  } catch (e) {
    return json(e instanceof WorkspaceError ? 400 : 500, { error: (e as Error).message });
  }
}

/**
 * The sessions home: GET /api/sessions → the list; POST /api/sessions/<id>/rename {title};
 * POST /api/sessions/<id>/end (closes its backend; it resumes later); POST
 * /api/sessions/<id>/delete (removes the stored session, never its workspace); POST
 * /api/sessions/<id>/wheel {action: take | take_now | state | handback | save, note?, path?,
 * content?, expected?} (take the wheel from scripts; see Room.wheelApi).
 */
async function sessionsApi(hub: Hub, pathname: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    if (pathname === "/api/sessions") return req.method === "GET" ? json(200, hub.sessions()) : json(405, { error: "Method not allowed." });
    const b = /^\/api\/sessions\/([^/]+)\/boards(?:\/([^/]+))?$/.exec(pathname);
    if (b && isSessionId(b[1])) {
      if (req.method !== "GET") return json(405, { error: "Method not allowed." });
      const room = hub.room(b[1]!);
      if (!room) return json(404, { error: "No such session." });
      const out = await room.boardsApi(b[2] === undefined ? undefined : decodeURIComponent(b[2]));
      return json(out.status, out.body);
    }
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
