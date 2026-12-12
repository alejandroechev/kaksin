import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { Hub, type HubOptions } from "./hub";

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
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, agent: opts.factory.kind }));
      return;
    }
    if (url.pathname === "/api/fake/log" && opts.factory.debugLog) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(opts.factory.debugLog()));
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
  wss.on("connection", (ws) => hub.attach(ws));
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
      await opts.factory.shutdown();
    },
  };
}
