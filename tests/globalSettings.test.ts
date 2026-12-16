import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { Hub } from "../src/server/hub";
import { fakeAgentFactory } from "../src/server/agent/fakeAgent";
import { SessionStore } from "../src/server/sessionStore";
import { GlobalSettings } from "../src/server/globalSettings";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol";

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  received: ServerMessage[] = [];
  send(data: string) {
    this.received.push(JSON.parse(data) as ServerMessage);
  }
  close() {
    this.readyState = WebSocket.CLOSED;
    this.emit("close");
  }
  msg(m: ClientMessage) {
    this.emit("message", JSON.stringify(m));
  }
  last<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    return (this.received.filter((m) => m.type === type) as Extract<ServerMessage, { type: T }>[]).at(-1);
  }
}

const ROOT = path.resolve(".test-workspaces", `global-settings-${process.pid}`);
afterAll(async () => {
  await fs.rm(ROOT, { recursive: true, force: true });
});
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await tick();
  }
}
let n = 0;
async function start(hub: Hub) {
  const ws = new FakeSocket();
  hub.attach(ws as unknown as WebSocket);
  ws.msg({ type: "start", task: "an adder", workspace: path.join(ROOT, `w${++n}`) });
  await waitFor(() => ws.received.some((m) => m.type === "session_started"));
  const id = ws.last("session_started")!.session.id;
  await waitFor(() => !!hub.room(id));
  return { ws, room: hub.room(id)! };
}

describe("one global settings record (every session and tab)", () => {
  it("is saved to its own file (0600) and read back", async () => {
    const file = path.join(ROOT, `cfg-${++n}`, "settings.json");
    const g = await GlobalSettings.open(file, { debounceMs: 1 });
    g.apply({ speed: 33, voice: "Daniel" });
    await g.flush();
    expect(((await fs.stat(file)).mode & 0o777).toString(8)).toBe("600");
    const again = await GlobalSettings.open(file);
    expect(again.settings).toMatchObject({ speed: 33, voice: "Daniel" });
  });

  it("with no file yet, starts from the most recently used stored session's settings", async () => {
    const dir = path.join(ROOT, `cfg-${++n}`);
    const store = new SessionStore(path.join(dir, "sessions"), { debounceMs: 1 });
    const hub = new Hub({ factory: fakeAgentFactory, workspaceRoot: ROOT, store });
    await hub.init();
    const { ws } = await start(hub);
    ws.msg({ type: "settings", speed: 33, editPauseMs: 500 });
    await tick(50);
    await hub.shutdown();
    const g = await GlobalSettings.open(path.join(dir, "settings.json"), { seed: () => store.list().then((all) => all.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.settings) });
    expect(g.settings).toMatchObject({ speed: 33, editPauseMs: 500 });
  });

  it("a change in one session reaches every tab (other sessions and the home too), live, and new sessions start with it", async () => {
    const hub = new Hub({ factory: fakeAgentFactory, workspaceRoot: ROOT });
    await hub.init();
    const a = await start(hub);
    const b = await start(hub);
    const home = new FakeSocket();
    hub.attach(home as unknown as WebSocket);
    a.ws.msg({ type: "settings", editPauseMs: 400, voice: "Ava (Premium)" });
    await waitFor(() => b.ws.last("settings")?.settings.editPauseMs === 400);
    expect(b.ws.last("settings")!.settings).toMatchObject({ editPauseMs: 400, voice: "Ava (Premium)" });
    expect(home.last("settings")!.settings).toMatchObject({ editPauseMs: 400 });
    expect(b.room.settings.editPauseMs).toBe(400);
    const c = await start(hub);
    expect(c.room.settings).toMatchObject({ editPauseMs: 400, voice: "Ava (Premium)" });
    await hub.shutdown();
  });
});

describe("only the Settings panel is global: Follow file, Follow scroll and the open pane stay per tab", () => {
  it("toggling them in one tab doesn't reach another tab, nor the saved settings", async () => {
    const file = path.join(ROOT, `cfg-${++n}`, "settings.json");
    const hub = new Hub({ factory: fakeAgentFactory, workspaceRoot: ROOT, settings: await GlobalSettings.open(file, { debounceMs: 1 }) });
    await hub.init();
    const a = await start(hub);
    const b = await start(hub);
    const before = b.ws.received.filter((m) => m.type === "settings").length;
    a.ws.msg({ type: "settings", followFile: false, followScroll: false, pane: "chat" } as unknown as ClientMessage);
    a.ws.msg({ type: "settings", narrateFirst: false });
    await waitFor(() => b.ws.last("settings")?.settings.narrateFirst === false);
    for (const m of b.ws.received.filter((x) => x.type === "settings").slice(before) as unknown as Array<{ settings: Record<string, unknown> }>) {
      expect(m.settings).not.toHaveProperty("followFile");
      expect(m.settings).not.toHaveProperty("followScroll");
      expect(m.settings).not.toHaveProperty("pane");
    }
    await hub.shutdown();
    const saved = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    expect(saved.narrateFirst).toBe(false);
    for (const k of ["followFile", "followScroll", "pane"]) expect(saved).not.toHaveProperty(k);
  });

  it("an older settings file with them: ignored on load", async () => {
    const file = path.join(ROOT, `cfg-${++n}`, "settings.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ speed: 25, followFile: false, followScroll: false, pane: "tools" }));
    const g = await GlobalSettings.open(file);
    expect(g.settings.speed).toBe(25);
    for (const k of ["followFile", "followScroll", "pane"]) expect(g.settings).not.toHaveProperty(k);
  });
});

describe("the player's speed and the change marks are each session's own, not global", () => {
  it("a speed set in one session paces that session (its tabs see it) — not another one, nor the saved settings", async () => {
    const file = path.join(ROOT, `cfg-${++n}`, "settings.json");
    const hub = new Hub({ factory: fakeAgentFactory, workspaceRoot: ROOT, settings: await GlobalSettings.open(file, { debounceMs: 1 }) });
    await hub.init();
    const a = await start(hub);
    const b = await start(hub);
    const twin = new FakeSocket();
    hub.attach(twin as unknown as WebSocket, a.room.id);
    a.ws.msg({ type: "settings", rate: 2 });
    a.ws.msg({ type: "settings", changeView: "off", baseline: "edit" } as unknown as ClientMessage);
    await waitFor(() => twin.last("settings")?.settings.rate === 2);
    expect(a.room.settings.rate).toBe(2);
    expect(b.room.settings.rate ?? 1).toBe(1);
    expect(b.ws.received.filter((m) => m.type === "settings").every((m) => (m as { settings: { rate?: number } }).settings.rate !== 2)).toBe(true);
    const c = await start(hub);
    expect(c.room.settings.rate ?? 1).toBe(1);
    await hub.shutdown();
    const saved = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    for (const k of ["rate", "changeView", "baseline"]) expect(saved).not.toHaveProperty(k);
  });

  it("an older settings file with them: ignored on load", async () => {
    const file = path.join(ROOT, `cfg-${++n}`, "settings.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ speed: 25, rate: 4, changeView: "off", baseline: "edit" }));
    const g = await GlobalSettings.open(file);
    expect(g.settings.speed).toBe(25);
    for (const k of ["changeView", "baseline"]) expect(g.settings).not.toHaveProperty(k);
    expect(g.settings).not.toHaveProperty("rate");
  });
});
