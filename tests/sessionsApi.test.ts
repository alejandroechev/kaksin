import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startApp, type RunningApp } from "../src/server/app";
import { SessionStore } from "../src/server/sessionStore";
import { fakeAgentFactory } from "../src/server/agent/fakeAgent";
import type { ServerMessage } from "../src/shared/protocol";
import type { SessionSummary } from "../src/shared/sessions";

const ROOT = path.resolve(".test-workspaces", `sessions-api-${process.pid}`);
let app: RunningApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  await fs.rm(ROOT, { recursive: true, force: true });
});

async function serve() {
  const store = new SessionStore(path.join(ROOT, "home", ".pairspective", "sessions"), { debounceMs: 5 });
  app = await startApp({ port: 0, factory: fakeAgentFactory, store, workspaceRoot: path.join(ROOT, "ws"), staticDir: path.join(ROOT, "none") });
  return { url: app.url, store };
}

function open(url: string, session?: string) {
  const ws = new WebSocket(`${url.replace("http", "ws")}/ws?token=${app!.token}${session ? `&session=${session}` : ""}`);
  const got: ServerMessage[] = [];
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  return { ws, got, ready: new Promise((r) => ws.once("open", r)) };
}

const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const post = (url: string, body: unknown, headers: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-pairspective-token": app!.token, ...headers }, body: JSON.stringify(body) });

describe("the sessions API and /ws?session=", () => {
  it("a session started on /ws gets an id; /ws?session=<id> reattaches; list, rename and delete over HTTP", async () => {
    const { url, store } = await serve();
    const a = open(url);
    await a.ready;
    a.ws.send(JSON.stringify({ type: "start", task: "Build FizzBuzz", workspace: path.join(ROOT, "ws", "one") }));
    await until(() => a.got.some((m) => m.type === "session_started"));
    const id = (a.got.find((m) => m.type === "session_started") as Extract<ServerMessage, { type: "session_started" }>).session.id;

    const b = open(url, id);
    await until(() => b.got.some((m) => m.type === "hello"));
    expect((b.got.find((m) => m.type === "hello") as any).session.id).toBe(id);

    const list = (await (await fetch(`${url}/api/sessions`, { headers: { "x-pairspective-token": app!.token } })).json()) as SessionSummary[];
    expect(list.map((s) => [s.id, s.title])).toEqual([[id, "Build FizzBuzz"]]);

    expect((await post(`${url}/api/sessions/${id}/rename`, { title: "  FizzBuzz   kata " })).status).toBe(200);
    expect(((await (await fetch(`${url}/api/sessions`, { headers: { "x-pairspective-token": app!.token } })).json()) as SessionSummary[])[0]!.title).toBe("FizzBuzz kata");
    expect((await post(`${url}/api/sessions/${id}/rename`, { title: "  " })).status).toBe(400);
    expect((await post(`${url}/api/sessions/${id}/end`, {})).status).toBe(200);
    await until(() => b.got.some((m) => m.type === "sessions" && m.sessions[0]?.status === "ended"));
    // Only this page may change sessions.
    expect((await post(`${url}/api/sessions/${id}/delete`, {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await fetch(`${url}/api/sessions/${id}/delete`, { method: "POST", headers: { "content-type": "text/plain", "x-pairspective-token": app!.token }, body: "{}" })).status).toBe(403);

    expect((await post(`${url}/api/sessions/${id}/delete`, {})).status).toBe(200);
    await until(() => b.got.some((m) => m.type === "session_gone"));
    expect(await (await fetch(`${url}/api/sessions`, { headers: { "x-pairspective-token": app!.token } })).json()).toEqual([]);
    await store.flush();
    expect(await store.list()).toEqual([]);
    // The workspace stays.
    expect((await fs.stat(path.join(ROOT, "ws", "one"))).isDirectory()).toBe(true);
    expect((await post(`${url}/api/sessions/${id}/delete`, {})).status).toBe(404);
    a.ws.close();
    b.ws.close();
  });

  it("a bad or unknown session id lands on the home with an error", async () => {
    const { url } = await serve();
    for (const bad of ["../x", "20260101-000000-cafebabe"]) {
      const c = open(url, encodeURIComponent(bad));
      await until(() => c.got.some((m) => m.type === "error"));
      expect((c.got.find((m) => m.type === "hello") as any).session).toBeNull();
      c.ws.close();
    }
  });
});

describe("the wheel over HTTP (parity with the tile's pair.wheel)", () => {
  it("take, save, hand back with a note; other tabs see it; bad actions and paths are refused", async () => {
    const { url } = await serve();
    const a = open(url);
    await a.ready;
    const workspace = path.join(ROOT, "ws", "wheel");
    a.ws.send(JSON.stringify({ type: "start", task: "Build FizzBuzz", workspace }));
    await until(() => a.got.some((m) => m.type === "session_started"));
    // This script plays no audio (it never reports speech ending): the driver paces by reading time.
    a.ws.send(JSON.stringify({ type: "audible", audible: false }));
    // Taken while the driver works (its first step under way), as a navigator would.
    await until(() => a.got.some((m) => m.type === "status" && m.status === "speaking"), 10_000);
    const id = (a.got.find((m) => m.type === "session_started") as Extract<ServerMessage, { type: "session_started" }>).session.id;
    const wheel = (body: unknown) => post(`${url}/api/sessions/${id}/wheel`, body);
    const lastWheel = () => a.got.filter((m) => m.type === "wheel").at(-1) as Extract<ServerMessage, { type: "wheel" }> | undefined;

    const took = await wheel({ action: "take" });
    expect(took.status).toBe(200);
    expect(["pending", "navigator"]).toContain(((await took.json()) as { state: string }).state);
    await until(() => lastWheel()?.state === "navigator", 15_000);
    expect(lastWheel()?.mine).toBe(false);
    expect((await wheel({ action: "save", path: "api.txt", content: "from the API\n", expected: null })).status).toBe(200);
    expect(await fs.readFile(path.join(workspace, "api.txt"), "utf8")).toBe("from the API\n");
    expect((await wheel({ action: "save", path: "../out.txt", content: "x", expected: null })).status).toBe(400);
    expect((await wheel({ action: "spin" })).status).toBe(400);
    const back = await wheel({ action: "handback", note: "Added api.txt." });
    expect(back.status).toBe(200);
    await until(() => lastWheel()?.state === "agent");
    const received = async () => ((await (await fetch(`${url}/api/fake/log`)).json()) as { received: string[] }).received;
    let got: string[] = [];
    const end = Date.now() + 15_000;
    while (!got.some((r) => r.includes("api.txt (created, +1)")) && Date.now() < end) {
      got = await received();
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(got.find((r) => r.includes("api.txt (created, +1)"))).toMatch(/Added api\.txt\./);
  });
});
