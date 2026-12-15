import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { Hub } from "../src/server/hub";
import type { AgentFactory, AgentHooks } from "../src/server/agent/types";
import type { Room } from "../src/server/room";
import { SessionStore } from "../src/server/sessionStore";
import { conditionalWrite } from "../src/server/core/safeWrite";
import type { WheelDeps } from "../src/server/wheelController";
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
  of<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.received.filter((m) => m.type === type) as Extract<ServerMessage, { type: T }>[];
  }
  wheel() {
    return this.of("wheel").at(-1);
  }
}

interface StubAgent {
  prompts: string[];
  hooks: AgentHooks;
}

/** A backend whose turns stay open until the test ends them (it drives the tool calls by hand). */
function factory() {
  const agents: StubAgent[] = [];
  const f: AgentFactory = {
    kind: "fake",
    defaultModel: "m",
    listModels: async () => [{ id: "m", name: "M" }],
    create: async (o) => {
      const a: StubAgent = { prompts: [], hooks: o.hooks };
      agents.push(a);
      return { kind: "fake", send: async (p: string) => void a.prompts.push(p), abort: async () => {}, dispose: async () => {}, resumeHandle: () => ({}) };
    },
    shutdown: async () => {},
  };
  return Object.assign(f, { agents });
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await tick();
  }
}

const ROOT = path.resolve(".test-workspaces", `wheel-${process.pid}`);
afterAll(async () => {
  await fs.rm(ROOT, { recursive: true, force: true });
});

let n = 0;
async function started(hub: Hub, f: ReturnType<typeof factory>) {
  const ws = new FakeSocket();
  hub.attach(ws as unknown as WebSocket);
  // Instant typing, no voice, no pauses: the tests drive the tools directly.
  ws.msg({ type: "settings", speed: 0, muted: true, editPauseMs: 0 });
  const workspace = path.join(ROOT, `w${++n}`);
  ws.msg({ type: "start", task: "an adder", workspace });
  await waitFor(() => ws.of("session_started").length > 0);
  const id = ws.of("session_started")[0]!.session.id;
  await waitFor(() => !!hub.room(id)?.live && f.agents.length > 0);
  const room = hub.room(id)!;
  const agent = f.agents.at(-1)!;
  return { room, ws, workspace, agent, tools: agent.hooks.tools };
}

/** Another tab on the session; `lease`: a reload of the driving tab, presenting its drive's credential. */
function join(hub: Hub, room: Room, lease?: string): FakeSocket {
  const ws = new FakeSocket();
  hub.attach(ws as unknown as WebSocket, room.id, lease ? { lease } : undefined);
  return ws;
}

describe("Taking the wheel", () => {
  it("an idle agent hands over at once: the agent is held, only the owner's tab may drive", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, agent } = await started(hub, f);
    agent.hooks.onTurnEnd();
    const other = join(hub, room);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    expect(ws.wheel()).toMatchObject({ state: "navigator", mine: true });
    expect(other.wheel()).toMatchObject({ state: "navigator", mine: false });
    expect(room.gate.paused).toBe(true);
    // Another tab can't take it, or save.
    other.msg({ type: "wheel", action: "take" });
    other.msg({ type: "wheel_save", path: "x.js", content: "nope", expected: null });
    await tick(30);
    expect(other.of("wheel_error").length).toBeGreaterThan(0);
  });

  it("saves through the workspace-confined, conditional, atomic path, and broadcasts each save", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, workspace, agent } = await started(hub, f);
    agent.hooks.onTurnEnd();
    await fs.writeFile(path.join(workspace, "a.js"), "one\n");
    const other = join(hub, room);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    ws.msg({ type: "wheel_save", path: "a.js", content: "one\ntwo\n", expected: "one\n" });
    ws.msg({ type: "wheel_save", path: "notes/new.md", content: "hi\n", expected: null });
    await waitFor(() => other.of("wheel_saved").length === 2);
    expect(await fs.readFile(path.join(workspace, "a.js"), "utf8")).toBe("one\ntwo\n");
    expect(await fs.readFile(path.join(workspace, "notes/new.md"), "utf8")).toBe("hi\n");
    expect(other.of("wheel_saved")).toEqual([
      expect.objectContaining({ path: "a.js", content: "one\ntwo\n", original: "one\n", created: false }),
      expect.objectContaining({ path: "notes/new.md", content: "hi\n", original: null, created: true }),
    ]);
    // A second save keeps the original from before driving.
    ws.msg({ type: "wheel_save", path: "a.js", content: "one\nTWO\n", expected: "one\ntwo\n" });
    await waitFor(() => other.of("wheel_saved").length === 3);
    expect(other.of("wheel_saved")[2]).toMatchObject({ original: "one\n" });
    // Outside the workspace: refused. Changed on disk meanwhile: refused, with what's there now.
    ws.msg({ type: "wheel_save", path: "../escape.js", content: "x", expected: null });
    await fs.writeFile(path.join(workspace, "a.js"), "someone else\n");
    ws.msg({ type: "wheel_save", path: "a.js", content: "mine\n", expected: "one\nTWO\n" });
    await waitFor(() => ws.of("wheel_error").length === 2);
    expect(ws.of("wheel_error")[0]).toMatchObject({ path: "../escape.js" });
    expect(ws.of("wheel_error")[1]).toMatchObject({ path: "a.js", disk: "someone else\n" });
    await expect(fs.stat(path.join(ROOT, "escape.js"))).rejects.toThrow();
    expect(await fs.readFile(path.join(workspace, "a.js"), "utf8")).toBe("someone else\n");
  });

  it("a busy agent finishes its step; its next call is held, not run, and the hand back answers it NOT RUN with the changes and the note", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, workspace, tools } = await started(hub, f);
    await fs.writeFile(path.join(workspace, "a.js"), "const a = 1;\n");
    // The agent is mid-step (a command runs) when the navigator takes the wheel.
    const step = tools.runCommand({ command: "sleep 0.3", explanation: "" });
    await waitFor(() => ws.of("term_start").length > 0);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "pending");
    expect(room.gate.paused).toBe(false);
    expect(await step).toMatch(/exit code 0/);
    await waitFor(() => ws.wheel()?.state === "navigator");
    expect(room.gate.paused).toBe(true);
    // Its next call is held: nothing shows, runs or returns.
    let result: string | undefined;
    void tools.replaceCode({ path: "a.js", find: "const a = 1;", replace: "const a = 2;", explanation: "" }).then((r) => (result = r));
    await tick(100);
    expect(result).toBeUndefined();
    expect(ws.of("editor_open")).toEqual([]);
    ws.msg({ type: "wheel_save", path: "a.js", content: "const a = 10;\n", expected: "const a = 1;\n" });
    await waitFor(() => ws.of("wheel_saved").length === 1);
    ws.msg({ type: "wheel", action: "handback", note: "I set a to 10." });
    await waitFor(() => result !== undefined);
    expect(result).toMatch(/^NOT RUN: the navigator took the wheel and changed files\./);
    expect(result).toContain("a.js (edited, +1 −1)");
    expect(result).toContain("+const a = 10;");
    expect(result).toContain('Their note: "I set a to 10."');
    expect(await fs.readFile(path.join(workspace, "a.js"), "utf8")).toBe("const a = 10;\n");
    expect(ws.wheel()).toMatchObject({ state: "agent" });
    expect(room.gate.paused).toBe(false);
  });

  it("“Take it now” ends the step early; an idle agent gets the hand back as a new prompt", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, workspace, agent, tools } = await started(hub, f);
    const step = tools.runCommand({ command: "sleep 5", explanation: "" });
    await waitFor(() => ws.of("term_start").length > 0);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "pending");
    ws.msg({ type: "wheel", action: "take_now" });
    expect(await step).toMatch(/^INTERRUPTED: the navigator took the wheel\./);
    await waitFor(() => ws.wheel()?.state === "navigator");
    // The turn ends with nothing waiting.
    agent.hooks.onTurnEnd();
    ws.msg({ type: "wheel_save", path: "b.js", content: "b\n", expected: null });
    await waitFor(() => ws.of("wheel_saved").length === 1);
    ws.msg({ type: "wheel", action: "handback", note: "" });
    await waitFor(() => agent.prompts.length === 2);
    expect(agent.prompts[1]).toMatch(/^The navigator drove and changed: Files:\n- b\.js \(created, \+1\)/);
    expect(agent.prompts[1]).toMatch(/Continue\.$/);
    expect(await fs.readFile(path.join(workspace, "b.js"), "utf8")).toBe("b\n");
  });

  it("an agent waiting on its question gets the hand back as its answer", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, tools } = await started(hub, f);
    const asked = tools.askNavigator({ question: "Shall I go on?" });
    await waitFor(() => ws.of("waiting_for_navigator").length > 0);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    ws.msg({ type: "wheel", action: "handback", note: "Yes, go on." });
    expect(await asked).toMatch(/^The navigator answered: "The navigator drove and changed: They changed no files\.\nNote: Yes, go on\. Continue\."/);
  });

  it("the driving tab may reload within the grace period; past it, the wheel is handed back for them", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT, wheelGraceMs: 150 });
    const { room, ws, agent } = await started(hub, f);
    agent.hooks.onTurnEnd();
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    const lease = ws.wheel()!.lease!;
    ws.close();
    await tick(50);
    const again = join(hub, room, lease);
    await waitFor(() => again.wheel()?.mine === true);
    await tick(250);
    expect(room.gate.paused).toBe(true);
    again.close();
    const watcher = join(hub, room);
    await waitFor(() => watcher.wheel()?.state === "agent", 2000);
    expect(room.gate.paused).toBe(false);
    await waitFor(() => agent.prompts.length === 2);
    expect(agent.prompts[1]).toContain("Note: (navigator disconnected).");
  });

  it("a server restart while driving: the session resumes as handed back, telling the agent what changed", async () => {
    const f = factory();
    const store = new SessionStore(path.join(ROOT, `store-${++n}`), { debounceMs: 1 });
    const hub = new Hub({ factory: f, workspaceRoot: ROOT, store });
    const { room, ws, agent } = await started(hub, f);
    agent.hooks.onTurnEnd();
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    ws.msg({ type: "wheel_save", path: "c.js", content: "c\n", expected: null });
    await waitFor(() => ws.of("wheel_saved").length === 1);
    await hub.shutdown();
    const hub2 = new Hub({ factory: f, workspaceRoot: ROOT, store });
    await hub2.init();
    const back = new FakeSocket();
    hub2.attach(back as unknown as WebSocket, room.id);
    await waitFor(() => back.of("hello").length > 0);
    expect(back.wheel()).toMatchObject({ state: "agent" });
    back.msg({ type: "utterance", text: "what changed?", via: "text" });
    await waitFor(() => f.agents.length === 2 && f.agents[1]!.prompts.length > 0);
    expect(f.agents[1]!.prompts[0]).toMatch(/The navigator drove and changed: Files:\n- c\.js \(created, \+1\)[\s\S]*what changed\?/);
  });
});

describe("the drive's lease in the connection", () => {
  it("a reconnecting driver is told the wheel is theirs from its first message", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, agent } = await started(hub, f);
    agent.hooks.onTurnEnd();
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    const lease = ws.wheel()!.lease!;
    expect(lease).toMatch(/^[0-9a-f-]{36}$/);
    const again = new FakeSocket();
    hub.attach(again as unknown as WebSocket, room.id, { lease });
    expect(again.of("wheel")).toEqual([{ type: "wheel", state: "navigator", mine: true, lease }]);
  });
});

describe("a reload while driving", () => {
  it("reopens the file the navigator saved last", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, agent } = await started(hub, f);
    agent.hooks.onTurnEnd();
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    ws.msg({ type: "wheel_save", path: "d.js", content: "d\n", expected: null });
    await waitFor(() => ws.of("wheel_saved").length === 1);
    const again = new FakeSocket();
    hub.attach(again as unknown as WebSocket, room.id, { lease: ws.wheel()!.lease! });
    expect(again.of("hello")[0]!.liveDoc).toEqual({ path: "d.js", content: "d\n" });
  });
});

/** The navigator holds the wheel (an idle agent): the driving socket. */
async function driving(hub: Hub, f: ReturnType<typeof factory>) {
  const s = await started(hub, f);
  s.agent.hooks.onTurnEnd();
  s.ws.msg({ type: "wheel", action: "take" });
  await waitFor(() => s.ws.wheel()?.state === "navigator");
  return s;
}

describe("review: saves can't escape the workspace through a symbolic link (#1)", () => {
  it("a symlinked parent folder or target file is refused; nothing outside is written", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, workspace } = await driving(hub, f);
    const outside = path.join(ROOT, `outside-${++n}`);
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, "t.txt"), "keep\n");
    await fs.symlink(outside, path.join(workspace, "linked"));
    await fs.symlink(path.join(outside, "t.txt"), path.join(workspace, "t.txt"));
    ws.msg({ type: "wheel_save", path: "linked/evil.js", content: "x", expected: null, rev: 1 });
    ws.msg({ type: "wheel_save", path: "t.txt", content: "pwned\n", expected: "keep\n", rev: 2 });
    await waitFor(() => ws.of("wheel_error").length === 2);
    expect(ws.of("wheel_error").map((e) => e.rev)).toEqual([1, 2]);
    expect((await fs.readdir(outside)).sort()).toEqual(["t.txt"]);
    expect(await fs.readFile(path.join(outside, "t.txt"), "utf8")).toBe("keep\n");
  });
});

describe("review: the handover waits for the agent's effects in flight (#3, #4)", () => {
  it("after the session ended, a command still in flight keeps the wheel pending: no edit until it settles", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, agent } = await started(hub, f);
    agent.hooks.onTurnEnd();
    // A command (killed by the end) hasn't exited yet: it still holds its token.
    const release = room.gate.tryEnter("command")!;
    await room.end();
    expect(room.live).toBe(false);
    ws.msg({ type: "wheel", action: "take" });
    await tick(30);
    expect(ws.wheel()).toMatchObject({ state: "pending", mine: true });
    expect(room.gate.paused).toBe(true);
    ws.msg({ type: "wheel_save", path: "x.js", content: "x\n", expected: null, rev: 1 });
    await waitFor(() => ws.of("wheel_error").length === 1);
    expect(ws.of("wheel_saved")).toEqual([]);
    release();
    await waitFor(() => ws.wheel()?.state === "navigator");
    ws.msg({ type: "wheel_save", path: "x.js", content: "x\n", expected: null, rev: 2 });
    await waitFor(() => ws.of("wheel_saved").length === 1);
  });

  it("an approved built-in read is part of the step: the wheel waits for its post-tool hook", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, agent, tools } = await started(hub, f);
    agent.hooks.onTurnEnd();
    expect(await tools.readStart("read-1")).toBe("approved");
    ws.msg({ type: "wheel", action: "take" });
    await tick(30);
    expect(ws.wheel()).toMatchObject({ state: "pending" });
    expect(room.gate.paused).toBe(false);
    // Its post-tool hook: the read's result goes back (the step ends), and the navigator drives.
    await tools.readEnd("read-1");
    await waitFor(() => ws.wheel()?.state === "navigator");
    expect(room.gate.paused).toBe(true);
  });
});

describe("review: hand back closes the saves first; the summary is what the navigator committed (#5, #6)", () => {
  it("a save sent after the hand back is refused; an external change isn't attributed to the navigator", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, workspace, agent } = await driving(hub, f);
    await fs.writeFile(path.join(workspace, "a.js"), "one\n");
    ws.msg({ type: "wheel_save", path: "a.js", content: "mine\n", expected: "one\n", rev: 1 });
    await waitFor(() => ws.of("wheel_saved").length === 1);
    expect(ws.of("wheel_saved")[0]).toMatchObject({ rev: 1 });
    // Someone else edits it afterwards: not the navigator's change.
    await fs.writeFile(path.join(workspace, "a.js"), "external\n");
    ws.msg({ type: "wheel", action: "handback", note: "" });
    ws.msg({ type: "wheel_save", path: "late.js", content: "late\n", expected: null, rev: 2 });
    await waitFor(() => agent.prompts.length === 2);
    expect(agent.prompts[1]).toContain("+mine");
    expect(agent.prompts[1]).not.toContain("external");
    expect(agent.prompts[1]).not.toContain("late.js");
    await expect(fs.stat(path.join(workspace, "late.js"))).rejects.toThrow();
  });

  it("a save refused (conflict) is not counted as driven", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, workspace, agent } = await driving(hub, f);
    await fs.writeFile(path.join(workspace, "b.js"), "disk\n");
    ws.msg({ type: "wheel_save", path: "b.js", content: "mine\n", expected: "stale\n", rev: 1 });
    await waitFor(() => ws.of("wheel_error").length === 1);
    expect(ws.of("wheel_error")[0]).toMatchObject({ rev: 1, conflict: true, disk: "disk\n" });
    // The draft is theirs to resolve: the hand back below is about the files they did save (none).
    ws.msg({ type: "wheel", action: "handback", note: "" });
    await waitFor(() => agent.prompts.length === 2);
    expect(agent.prompts[1]).toMatch(/They changed no files/);
  });

  it("a save that fails while the hand back drains them stops the hand back: the navigator keeps the wheel", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, workspace, agent } = await driving(hub, f);
    await fs.writeFile(path.join(workspace, "c.js"), "disk\n");
    ws.msg({ type: "wheel_save", path: "c.js", content: "mine\n", expected: "stale\n", rev: 1 });
    ws.msg({ type: "wheel", action: "handback", note: "done" });
    await waitFor(() => ws.of("wheel_error").some((e) => e.handback));
    expect(ws.wheel()).toMatchObject({ state: "navigator", mine: true });
    expect(room.gate.paused).toBe(true);
    expect(agent.prompts.length).toBe(1);
    // Fixed (a save that works), the hand back goes through.
    ws.msg({ type: "wheel_save", path: "c.js", content: "mine\n", expected: "disk\n", rev: 2 });
    await waitFor(() => ws.of("wheel_saved").length === 1);
    ws.msg({ type: "wheel", action: "handback", note: "done" });
    await waitFor(() => agent.prompts.length === 2);
    expect(agent.prompts[1]).toContain("+mine");
  });
});

describe("review: a question is a handover boundary (#8, #9)", () => {
  it("taking during the question's narration hands over once it waits for the answer; the hand back answers it", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, tools } = await started(hub, f);
    ws.msg({ type: "settings", muted: false });
    const asked = tools.askNavigator({ question: "Shall I go on?" });
    await waitFor(() => ws.of("speak").length > 0);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "pending");
    ws.msg({ type: "speech_done", id: ws.of("speak")[0]!.id });
    await waitFor(() => ws.wheel()?.state === "navigator");
    ws.msg({ type: "wheel", action: "handback", note: "Go on." });
    expect(await asked).toMatch(/^The navigator answered: "The navigator drove and changed: They changed no files\.\nNote: Go on\. Continue\."/);
  });

  it("“Take it now” during the narration isn't an answer: the question waits and the hand back answers it", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, tools } = await started(hub, f);
    ws.msg({ type: "settings", muted: false });
    let result: string | undefined;
    void tools.askNavigator({ question: "Shall I go on? It is a long question." }).then((r) => (result = r));
    await waitFor(() => ws.of("speak").length > 0);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "pending");
    ws.msg({ type: "wheel", action: "take_now" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    await tick(30);
    expect(result).toBeUndefined();
    ws.msg({ type: "wheel", action: "handback", note: "Yes." });
    await waitFor(() => result !== undefined);
    expect(result).toMatch(/^The navigator answered: "The navigator drove and changed: /);
    expect(result).not.toContain("took the wheel\"");
  });

  it("calls queued behind the question when the navigator hands back are NOT RUN", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, workspace, tools } = await started(hub, f);
    const asked = tools.askNavigator({ question: "Ok?" });
    const queued = tools.typeCode({ path: "q.js", code: "q\n", explanation: "" });
    await waitFor(() => ws.of("waiting_for_navigator").length > 0);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "navigator");
    ws.msg({ type: "wheel", action: "handback", note: "" });
    expect(await asked).toMatch(/^The navigator answered/);
    expect(await queued).toMatch(/^NOT RUN: the navigator took the wheel/);
    await expect(fs.stat(path.join(workspace, "q.js"))).rejects.toThrow();
  });

  it("every call of a parallel batch held while driving is NOT RUN (the first with the summary)", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { ws, workspace, tools } = await started(hub, f);
    const step = tools.runCommand({ command: "sleep 0.2", explanation: "" });
    await waitFor(() => ws.of("term_start").length > 0);
    ws.msg({ type: "wheel", action: "take" });
    await waitFor(() => ws.wheel()?.state === "pending");
    await step;
    await waitFor(() => ws.wheel()?.state === "navigator");
    const a = tools.typeCode({ path: "p1.js", code: "1\n", explanation: "" });
    const b = tools.typeCode({ path: "p2.js", code: "2\n", explanation: "" });
    const c = tools.runCommand({ command: "echo hi", explanation: "" });
    ws.msg({ type: "wheel_save", path: "nav.js", content: "n\n", expected: null, rev: 1 });
    await waitFor(() => ws.of("wheel_saved").length === 1);
    ws.msg({ type: "wheel", action: "handback", note: "" });
    expect(await a).toMatch(/^NOT RUN: the navigator took the wheel and changed files\. Files:/);
    expect(await b).toMatch(/^NOT RUN: the navigator took the wheel/);
    expect(await c).toMatch(/^NOT RUN: the navigator took the wheel/);
    for (const p of ["p1.js", "p2.js"]) await expect(fs.stat(path.join(workspace, p))).rejects.toThrow();
    expect(ws.of("term_start").length).toBe(1);
  });
});

describe("review: the wheel belongs to a server-issued lease, one socket at a time (#10)", () => {
  it("a second socket presenting the lease takes over; the old one can't save any more; a wrong lease gets nothing", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws } = await driving(hub, f);
    const lease = ws.wheel()!.lease!;
    const wrong = join(hub, room, "00000000-0000-4000-8000-000000000000");
    expect(wrong.wheel()).toMatchObject({ mine: false });
    expect(wrong.wheel()!.lease).toBeUndefined();
    const again = join(hub, room, lease);
    expect(again.wheel()).toMatchObject({ mine: true, lease });
    await waitFor(() => ws.wheel()?.mine === false);
    ws.msg({ type: "wheel_save", path: "old.js", content: "x", expected: null, rev: 1 });
    await waitFor(() => ws.of("wheel_error").length === 1);
    again.msg({ type: "wheel_save", path: "new.js", content: "y", expected: null, rev: 1 });
    await waitFor(() => again.of("wheel_saved").length === 1);
  });

  it("the HTTP driver is its own principal: no socket can act for it", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT });
    const { room, ws, agent } = await started(hub, f);
    agent.hooks.onTurnEnd();
    expect((await room.wheelApi({ action: "take" })).status).toBe(200);
    await waitFor(() => ws.wheel()?.state === "navigator");
    expect(ws.wheel()).toMatchObject({ mine: false });
    ws.msg({ type: "wheel", action: "handback", note: "" });
    ws.msg({ type: "wheel_save", path: "s.js", content: "x", expected: null, rev: 1 });
    await waitFor(() => ws.of("wheel_error").length === 2);
    expect(ws.wheel()).toMatchObject({ state: "navigator" });
    expect((await room.wheelApi({ action: "handback" })).status).toBe(200);
  });
});

describe("review: a reload during the grace period's hand back calls it off (#10)", () => {
  it("the auto hand back is draining a slow save when the driver comes back: they keep driving", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: ROOT, wheelGraceMs: 30 });
    const { room, ws, agent } = await driving(hub, f);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const deps = (room.wheel as unknown as { deps: WheelDeps }).deps;
    const real = deps.write ?? conditionalWrite;
    deps.write = async (...a) => {
      await gate;
      return real(...a);
    };
    const lease = ws.wheel()!.lease!;
    ws.msg({ type: "wheel_save", path: "slow.js", content: "s\n", expected: null, rev: 1 });
    await tick(10);
    ws.close();
    // The grace period ends: the hand back starts, and waits for the save.
    await tick(80);
    const again = join(hub, room, lease);
    release();
    await tick(50);
    expect(again.wheel()).toMatchObject({ state: "navigator", mine: true, lease });
    expect(room.gate.paused).toBe(true);
    expect(agent.prompts.length).toBe(1);
    // Still theirs: saves work and their own hand back goes through.
    again.msg({ type: "wheel_save", path: "more.js", content: "m\n", expected: null, rev: 2 });
    await waitFor(() => again.of("wheel_saved").some((m) => m.rev === 2));
    again.msg({ type: "wheel", action: "handback", note: "" });
    await waitFor(() => agent.prompts.length === 2);
    expect(agent.prompts[1]).toContain("slow.js");
    expect(agent.prompts[1]).toContain("more.js");
  });
});
