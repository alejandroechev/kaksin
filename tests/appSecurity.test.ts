import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startApp, type RunningApp } from "../src/server/app";
import { fakeAgentFactory } from "../src/server/agent/fakeAgent";

const ROOT = path.resolve(".test-workspaces", `app-security-${process.pid}`);
let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  await fs.rm(ROOT, { recursive: true, force: true });
});

async function serve() {
  const staticDir = path.join(ROOT, "static");
  await fs.mkdir(staticDir, { recursive: true });
  await fs.writeFile(path.join(staticDir, "index.html"), "<!doctype html><html><head><title>Kaksin</title></head><body></body></html>");
  app = await startApp({ port: 0, factory: fakeAgentFactory, workspaceRoot: path.join(ROOT, "ws"), staticDir });
  return app;
}

/** A raw request, so the Host and Origin headers are exactly what a browser (or an attacker's page) would send. */
function request(url: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/** Opens /ws: "open", or the HTTP status it was refused with. */
function upgrade(url: string, headers: Record<string, string> = {}): Promise<"open" | number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => {
      ws.close();
      resolve("open");
    });
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => undefined);
  });
}

describe("only this page (or a script with the local token) drives Kaksin (review #2)", () => {
  it("the served page carries the token; the token isn't guessable", async () => {
    const a = await serve();
    expect(a.token).toMatch(/^[0-9a-f]{48}$/);
    const page = await request(`${a.url}/`);
    expect(page.body).toContain(`<meta name="kaksin-token" content="${a.token}">`);
  });

  it("a WebSocket from another origin is refused, even with the token; this page's origin with the token is let in", async () => {
    const a = await serve();
    const ws = `${a.url.replace("http", "ws")}/ws`;
    expect(await upgrade(`${ws}?token=${a.token}`, { origin: "https://evil.example" })).toBe(403);
    expect(await upgrade(`${ws}`, { origin: a.url })).toBe(403);
    expect(await upgrade(`${ws}?token=nope`, { origin: a.url })).toBe(403);
    expect(await upgrade(`${ws}?token=${a.token}`, { origin: a.url })).toBe("open");
    // A script (no Origin) with the token.
    expect(await upgrade(`${ws}?token=${a.token}`)).toBe("open");
    expect(await upgrade(`${ws}`)).toBe(403);
  });

  it("a request for another host name (DNS rebinding) is refused — the page and the API", async () => {
    const a = await serve();
    const evil = { host: `evil.example:${new URL(a.url).port}` };
    expect((await request(`${a.url}/`, { headers: evil })).status).toBe(403);
    expect((await request(`${a.url}/api/sessions`, { headers: { ...evil, "x-kaksin-token": a.token } })).status).toBe(403);
    expect(await upgrade(`${a.url.replace("http", "ws")}/ws?token=${a.token}`, evil)).toBe(403);
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) expect((await request(`${a.url}/`, { headers: { host: `${host}:${new URL(a.url).port}` } })).status).toBe(200);
  });

  it("the sessions and agent APIs need the token; a mutation without an Origin isn't trusted without it", async () => {
    const a = await serve();
    const json = { "content-type": "application/json" };
    expect((await request(`${a.url}/api/sessions`)).status).toBe(403);
    expect((await request(`${a.url}/api/agent`)).status).toBe(403);
    expect((await request(`${a.url}/api/settings`)).status).toBe(403);
    expect((await request(`${a.url}/api/sessions/00000000-0000-4000-8000-000000000000/end`, { method: "POST", headers: json, body: "{}" })).status).toBe(403);
    expect((await request(`${a.url}/api/sessions/00000000-0000-4000-8000-000000000000/wheel`, { method: "POST", headers: json, body: '{"action":"take"}' })).status).toBe(403);
    const ok = { ...json, "x-kaksin-token": a.token };
    expect((await request(`${a.url}/api/sessions`, { headers: { "x-kaksin-token": a.token } })).status).toBe(200);
    expect((await request(`${a.url}/api/sessions/00000000-0000-4000-8000-000000000000/end`, { method: "POST", headers: ok, body: "{}" })).status).toBe(404);
    // The token doesn't make another origin trusted.
    expect((await request(`${a.url}/api/sessions/00000000-0000-4000-8000-000000000000/end`, { method: "POST", headers: { ...ok, origin: "https://evil.example" }, body: "{}" })).status).toBe(403);
    expect((await request(`${a.url}/api/health`)).status).toBe(200);
  });

  it("the folder browser needs the token and this origin; changes must be JSON", async () => {
    const a = await serve();
    const tok = { "x-kaksin-token": a.token };
    const list = `${a.url}/api/fs/list?path=${encodeURIComponent(ROOT)}`;
    expect((await request(list)).status).toBe(403);
    expect((await request(list, { headers: { ...tok, origin: "https://evil.example" } })).status).toBe(403);
    expect((await request(list, { headers: { ...tok, host: `evil.example:${new URL(a.url).port}` } })).status).toBe(403);
    expect((await request(list, { headers: tok })).status).toBe(200);
    const mkdir = { method: "POST", body: JSON.stringify({ parent: ROOT, name: "x", git: false }) };
    expect((await request(`${a.url}/api/fs/mkdir`, { ...mkdir, headers: { "content-type": "application/json" } })).status).toBe(403);
    expect((await request(`${a.url}/api/fs/mkdir`, { ...mkdir, headers: { ...tok, "content-type": "text/plain" } })).status).toBe(403);
    await expect(fs.stat(path.join(ROOT, "x"))).rejects.toThrow();
  });

  it("the old headers (x-pairspective-token, x-pairpilot-token) are still accepted, for scripts written before the renames", async () => {
    const a = await serve();
    expect((await request(`${a.url}/api/sessions`, { headers: { "x-pairpilot-token": a.token } })).status).toBe(200);
    expect((await request(`${a.url}/api/sessions`, { headers: { "x-pairpilot-token": "nope" } })).status).toBe(403);
    expect((await request(`${a.url}/api/sessions`, { headers: { "x-pairspective-token": a.token } })).status).toBe(200);
    expect((await request(`${a.url}/api/sessions`, { headers: { "x-pairspective-token": "nope" } })).status).toBe(403);
  });
});
