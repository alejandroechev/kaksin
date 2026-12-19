import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { Hub } from "../src/server/hub";
import { pickDefaultModel } from "../src/server/agent/models";
import type { AgentFactory, AgentHooks } from "../src/server/agent/types";
import type { Room } from "../src/server/room";
import { SessionStore } from "../src/server/sessionStore";
import { BoardStore } from "../src/server/boards";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol";

/** A stand-in for a connected browser socket. */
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
}

interface StubAgent {
  prompts: string[];
  hooks: AgentHooks;
  resume: unknown;
  disposed: boolean;
}

/** A backend whose agents record their prompts; `busy` keeps a turn open (status stays non-idle). */
const factory = (models = [{ id: "a", name: "A" }], opts: { busy?: boolean } = {}) => {
  const agents: StubAgent[] = [];
  const f: AgentFactory = {
    kind: "fake",
    defaultModel: "claude-opus-5.5",
    listModels: async () => models,
    create: async (o) => {
      const a: StubAgent = { prompts: [], hooks: o.hooks, resume: o.resume, disposed: false };
      agents.push(a);
      return {
        kind: "fake",
        send: async (p: string) => {
          a.prompts.push(p);
          if (!opts.busy) setTimeout(() => o.hooks.onTurnEnd(), 1);
        },
        abort: async () => {},
        dispose: async () => void (a.disposed = true),
        resumeHandle: () => ({ prompts: a.prompts.length }),
      };
    },
    shutdown: async () => {},
  };
  return Object.assign(f, { agents });
};

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const WS_ROOT = path.resolve(".test-workspaces", `hub-${process.pid}`);
afterAll(async () => {
  await fs.rm(WS_ROOT, { recursive: true, force: true });
});

function connect(hub: Hub, sessionId?: string): FakeSocket {
  const ws = new FakeSocket();
  hub.attach(ws as unknown as WebSocket, sessionId);
  return ws;
}

let n = 0;
/** Starts a session from a browser on the start screen; returns the room and that browser. */
async function started(hub: Hub, task = "an adder"): Promise<{ room: Room; ws: FakeSocket }> {
  const ws = connect(hub);
  ws.msg({ type: "start", task, workspace: path.join(WS_ROOT, `w${++n}`) });
  await waitFor(() => ws.of("session_started").length > 0);
  const id = ws.of("session_started")[0]!.session.id;
  await waitFor(() => !!hub.room(id)?.live);
  return { room: hub.room(id)!, ws };
}

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await tick();
  }
}

describe("Hub: navigators hold the driver of their own session", () => {
  it("holds the session's gate while any of its browsers holds, and tells them", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT });
    const { room, ws: a } = await started(hub);
    const b = connect(hub, room.id);
    a.msg({ type: "hold", hold: true });
    await tick();
    expect(room.gate.paused).toBe(true);
    expect(b.of("paused").at(-1)).toEqual({ type: "paused", paused: true });
    b.msg({ type: "hold", hold: true });
    a.msg({ type: "hold", hold: false });
    await tick();
    expect(room.gate.paused).toBe(true);
    b.msg({ type: "hold", hold: false });
    await tick();
    expect(room.gate.paused).toBe(false);
    expect(a.of("paused").at(-1)).toEqual({ type: "paused", paused: false });
  });

  it("a browser that disconnects (or moves to another session) never leaves the driver held", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT });
    const { room, ws: a } = await started(hub);
    a.msg({ type: "hold", hold: true });
    await tick();
    expect(room.gate.paused).toBe(true);
    a.close();
    expect(room.gate.paused).toBe(false);
    const b = connect(hub, room.id);
    b.msg({ type: "hold", hold: true });
    await tick();
    b.msg({ type: "start", task: "another", workspace: path.join(WS_ROOT, "other") });
    await waitFor(() => b.of("session_started").length > 0);
    expect(room.gate.paused).toBe(false);
  });

  it("a rewind is ready at once when nothing is in flight", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT });
    const { ws: a } = await started(hub);
    a.msg({ type: "hold", hold: true, rewind: 7 });
    await tick();
    expect(a.of("rewind_pending")).toEqual([]);
    expect(a.of("rewind_ready")).toEqual([{ type: "rewind_ready", id: 7 }]);
  });

  it("a rewind waits for a save or a command in flight, with the gate held meanwhile", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT });
    const { room, ws: a } = await started(hub);
    const release = room.gate.tryEnter("command")!;
    a.msg({ type: "hold", hold: true, rewind: 3 });
    await tick();
    expect(room.gate.paused).toBe(true);
    expect(room.gate.tryEnter("step")).toBeNull();
    expect(a.of("rewind_pending")).toEqual([{ type: "rewind_pending", id: 3, kind: "command" }]);
    expect(a.of("rewind_ready")).toEqual([]);
    release();
    await tick();
    expect(a.of("rewind_ready")).toEqual([{ type: "rewind_ready", id: 3 }]);
  });
});

describe("Hub: sessions are isolated from each other", () => {
  it("holds, frames, interruptions and transcripts stay in their session", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: WS_ROOT });
    const one = await started(hub, "first task");
    const two = await started(hub, "second task");
    expect(one.room.id).not.toBe(two.room.id);
    one.ws.msg({ type: "hold", hold: true });
    await tick();
    expect(one.room.gate.paused).toBe(true);
    expect(two.room.gate.paused).toBe(false);
    expect(two.ws.of("paused")).toEqual([]);
    // My words reach my session's driver only.
    two.ws.msg({ type: "utterance", text: "hello two" });
    await waitFor(() => f.agents[1]!.prompts.length === 2);
    expect(f.agents[0]!.prompts.join()).not.toContain("hello two");
    expect(one.ws.of("transcript").map((m) => m.entry.text)).not.toContain("hello two");
    // A frame in one session isn't seen in the other.
    one.room.broadcast({ type: "editor_open", path: "a.js", content: "" });
    expect(two.ws.of("editor_open")).toEqual([]);
    expect(one.ws.of("editor_open").length).toBe(1);
  });

  it("a session with no browser attached keeps running, never held; reattaching gets hello with its transcript", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: WS_ROOT });
    const { room, ws } = await started(hub);
    ws.msg({ type: "hold", hold: true });
    await tick();
    ws.close();
    expect(room.gate.paused).toBe(false);
    room.transcript("agent", "still going");
    const again = connect(hub, room.id);
    const hello = again.of("hello")[0]!;
    expect(hello.session?.id).toBe(room.id);
    expect(hello.transcript.map((e) => e.text)).toContain("still going");
    expect(hello.resumed).toBe(false);
  });

  it("speech goes only to a tab that may speak; with none, the session is text-only", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT });
    const { room, ws: a } = await started(hub);
    const b = connect(hub, room.id);
    b.msg({ type: "audible", audible: false });
    await tick();
    const spoken = room.session.speech.speak("Hello there.", new AbortController().signal);
    await tick();
    expect(a.of("speak").length).toBe(1);
    expect(b.of("speak")).toEqual([]);
    a.msg({ type: "speech_done", id: a.of("speak")[0]!.id });
    await spoken;
    a.msg({ type: "audible", audible: false });
    await tick();
    const t0 = Date.now();
    await room.session.speech.speak("Hi.", new AbortController().signal);
    expect(a.of("speak").length).toBe(1);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it("an unknown session id lands on the sessions home with an error", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT });
    const ws = connect(hub, "20260101-000000-deadbeef");
    expect(ws.of("hello")[0]!.session).toBeNull();
    expect(ws.of("error")[0]!.message).toMatch(/doesn't exist/);
  });
});

describe("Hub: the session list", () => {
  it("lists sessions with title, workspace, backend and status; rename and delete; browsers are told", async () => {
    const hub = new Hub({ factory: factory([], { busy: true }), workspaceRoot: WS_ROOT });
    const one = await started(hub, "Build FizzBuzz\nwith tests");
    const home = connect(hub);
    expect(home.of("sessions")[0]!.sessions).toEqual([
      expect.objectContaining({ id: one.room.id, title: "Build FizzBuzz", status: "running", workspaceLabel: expect.stringContaining("w"), agentLabel: "Scripted demo" }),
    ]);
    expect(hub.rename(one.room.id, "FizzBuzz kata")).toBe(true);
    await waitFor(() => home.of("sessions").at(-1)!.sessions[0]!.title === "FizzBuzz kata");
    expect(await hub.delete(one.room.id)).toBe(true);
    expect(one.ws.of("session_gone")).toEqual([{ type: "session_gone", id: one.room.id }]);
    await waitFor(() => home.of("sessions").at(-1)!.sessions.length === 0);
    expect(hub.room(one.room.id)).toBeUndefined();
  });

  it("at most maxRunning live backends: an idle one is ended to make room (it resumes later); all busy → a clear error", async () => {
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: WS_ROOT, maxRunning: 2 });
    const one = await started(hub, "one");
    await waitFor(() => one.room.status === "idle");
    one.ws.close();
    const two = await started(hub, "two");
    await waitFor(() => two.room.status === "idle");
    await started(hub, "three");
    expect(one.room.live).toBe(false);
    expect(f.agents[0]!.disposed).toBe(true);
    expect(one.room.summary().status).toBe("ended");
    // Ended sessions resume with their handle when spoken to.
    const back = connect(hub, one.room.id);
    back.msg({ type: "utterance", text: "again" });
    await waitFor(() => one.room.live);
    expect(f.agents.at(-1)!.resume).toEqual({ prompts: 1 });

    const busy = factory([], { busy: true });
    const hub2 = new Hub({ factory: busy, workspaceRoot: WS_ROOT, maxRunning: 1 });
    await started(hub2, "busy one");
    const ws = connect(hub2);
    ws.msg({ type: "start", task: "too many", workspace: path.join(WS_ROOT, "x") });
    await waitFor(() => ws.of("error").length > 0);
    expect(ws.of("error")[0]!.message).toMatch(/1 sessions are already running.*KAKSIN_MAX_RUNNING.*End one on the sessions home/);
    // Ending the busy one (from the home) frees its slot.
    expect(await hub2.end(hub2.sessions()[0]!.id)).toBe(true);
    ws.msg({ type: "start", task: "now it fits", workspace: path.join(WS_ROOT, "y") });
    await waitFor(() => ws.of("session_started").length > 0);
    expect(hub2.sessions().length).toBe(2);
  });
});

describe("Hub: stored sessions", () => {
  const dir = path.join(WS_ROOT, "store");

  it("sessions are saved; after a restart they're listed (Ended) and resume with their backend's handle", async () => {
    const f = factory();
    const store = new SessionStore(dir, { debounceMs: 5 });
    const hub = new Hub({ factory: f, workspaceRoot: WS_ROOT, store });
    const { room, ws } = await started(hub, "Persist me");
    ws.msg({ type: "utterance", text: "and a test" });
    await waitFor(() => f.agents[0]!.prompts.length === 2);
    await waitFor(() => room.status === "idle");
    await hub.shutdown();

    const stored = (await store.list())[0]!;
    expect(stored).toMatchObject({ id: room.id, title: "Persist me", task: "Persist me", status: "ended", resume: { kind: "fake", handle: { prompts: 2 } } });
    expect(JSON.stringify(stored)).not.toMatch(/apiKey/);

    const f2 = factory();
    const hub2 = new Hub({ factory: f2, workspaceRoot: WS_ROOT, store: new SessionStore(dir, { debounceMs: 5 }) });
    await hub2.init();
    expect(hub2.sessions()).toEqual([expect.objectContaining({ id: room.id, title: "Persist me", status: "ended" })]);
    const back = connect(hub2, room.id);
    const hello = back.of("hello")[0]!;
    expect(hello.resumed).toBe(true);
    expect(hello.transcript.map((e) => e.text)).toContain("and a test");
    expect(f2.agents).toEqual([]);
    back.msg({ type: "utterance", text: "what was the task?" });
    await waitFor(() => f2.agents[0]?.prompts.length === 1);
    expect(f2.agents[0]!.resume).toEqual({ prompts: 2 });
    expect(f2.agents[0]!.prompts[0]).toContain("what was the task?");
    await hub2.shutdown();
  });
});

describe("default model", () => {
  it("prefers claude-opus-5.5, else the account's first model", () => {
    expect(pickDefaultModel([{ id: "gpt-x", name: "" }, { id: "claude-opus-5.5", name: "" }])).toBe("claude-opus-5.5");
    expect(pickDefaultModel([{ id: "gpt-x", name: "" }, { id: "b", name: "" }])).toBe("gpt-x");
    expect(pickDefaultModel([], "fallback")).toBe("fallback");
  });

  it("the hub tells clients the resolved default", async () => {
    const hub = new Hub({ factory: factory([{ id: "gpt-x", name: "X" }]) });
    const a = connect(hub);
    await tick();
    expect(a.of("models")[0]?.defaultModel).toBe("gpt-x");
  });
});

describe("tildify", () => {
  it("shows paths under the home folder with ~", async () => {
    const { tildify } = await import("../src/server/hub");
    const os = await import("node:os");
    expect(tildify(`${os.homedir()}/KaksinWorkspace/x`)).toBe("~/KaksinWorkspace/x");
    expect(tildify(os.homedir())).toBe("~");
    expect(tildify("/opt/work")).toBe("/opt/work");
  });
});

describe("Hub: choosing the workspace", () => {
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnv }).trim();
  async function repo(name: string): Promise<string> {
    const r = path.join(WS_ROOT, "repos", name);
    await fs.mkdir(r, { recursive: true });
    run(r, "init", "-q", "-b", "main");
    await fs.writeFile(path.join(r, "a.txt"), "a\n");
    run(r, "add", ".");
    run(r, "commit", "-q", "-m", "first");
    return r;
  }
  const before = process.env.GIT_CEILING_DIRECTORIES;
  beforeAll(() => void (process.env.GIT_CEILING_DIRECTORIES = path.join(WS_ROOT, "repos")));
  afterAll(() => void (before === undefined ? delete process.env.GIT_CEILING_DIRECTORIES : (process.env.GIT_CEILING_DIRECTORIES = before)));

  it("a new worktree on a new branch: the session runs there, records the branch, and lists it", async () => {
    const r = await repo("app");
    const wt = path.join(WS_ROOT, "repos", "app.worktrees", "kaksin-add-a-test");
    const hub = new Hub({ factory: factory([], { busy: true }), workspaceRoot: WS_ROOT });
    const ws = connect(hub);
    ws.msg({ type: "start", task: "Add a test", workspace: r, worktree: { branch: "kaksin/add-a-test", base: "main", path: wt } });
    await waitFor(() => ws.of("session_started").length > 0, 10_000);
    const info = ws.of("session_started")[0]!.session;
    expect(info).toMatchObject({ workspace: wt, branch: "kaksin/add-a-test" });
    expect(run(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("kaksin/add-a-test");
    expect(hub.sessions()[0]).toMatchObject({ workspace: wt, branch: "kaksin/add-a-test" });
    expect(hub.room(info.id)!.toRecord()).toMatchObject({ workspace: wt, branch: "kaksin/add-a-test" });
  });

  it("a worktree that can't be made is an error on the start screen, and nothing is started", async () => {
    const r = await repo("taken");
    run(r, "branch", "busy");
    const hub = new Hub({ factory: factory([], { busy: true }), workspaceRoot: WS_ROOT });
    const ws = connect(hub);
    ws.msg({ type: "start", task: "x", workspace: r, worktree: { branch: "busy", base: "main", path: path.join(WS_ROOT, "repos", "taken.worktrees", "busy") } });
    await waitFor(() => ws.of("error").length > 0, 10_000);
    expect(ws.of("error")[0]!.message).toMatch(/already exists/);
    expect(hub.sessions()).toEqual([]);
  });

  it("each session's workspace goes to the front of the recent list (global, at most 8, no repeats)", async () => {
    const hub = new Hub({ factory: factory([], { busy: true }), workspaceRoot: WS_ROOT });
    const a = await started(hub, "one");
    await started(hub, "two");
    const again = connect(hub);
    again.msg({ type: "start", task: "three", workspace: a.room.info.workspace });
    await waitFor(() => again.of("session_started").length > 0);
    const recent = hub.global.settings.recentWorkspaces!;
    expect(recent[0]).toBe(a.room.info.workspace);
    expect(new Set(recent).size).toBe(recent.length);
    expect(recent.length).toBe(2);
  });

  it("a relative path or one inside .git is refused", async () => {
    const hub = new Hub({ factory: factory([], { busy: true }), workspaceRoot: WS_ROOT });
    const ws = connect(hub);
    ws.msg({ type: "start", task: "x", workspace: "relative/dir" });
    ws.msg({ type: "start", task: "x", workspace: path.join(WS_ROOT, "r", ".git", "x") });
    await waitFor(() => ws.of("error").length === 2);
    expect(ws.of("error").map((e) => e.message)).toEqual([expect.stringMatching(/absolute/), expect.stringMatching(/\.git/)]);
  });
});

describe("Room: a session's recent files", () => {
  it("files I open and files the agent works on, newest first; a deleted one dropped; sent to the tabs, in hello, and stored", async () => {
    const hub = new Hub({ factory: factory([], { busy: true }), workspaceRoot: WS_ROOT });
    const { room, ws } = await started(hub, "recent");
    room.broadcast({ type: "editor_open", path: "a.js", content: "" });
    ws.msg({ type: "recent_file", path: "notes.md" });
    await waitFor(() => ws.of("recent_files").length >= 2);
    room.broadcast({ type: "editor_open", path: "b.js", content: "" });
    room.broadcast({ type: "editor_open", path: "a.js", content: "x" });
    room.broadcast({ type: "editor_removed", path: "b.js" });
    expect(ws.of("recent_files").at(-1)!.files).toEqual(["a.js", "notes.md"]);
    expect(room.toRecord().recentFiles).toEqual(["a.js", "notes.md"]);
    const again = connect(hub, room.id);
    expect(again.of("hello")[0]!.recentFiles).toEqual(["a.js", "notes.md"]);
  });
});

describe("Hub: design boards", () => {
  const boardStore = () => new BoardStore(path.join(WS_ROOT, `boards-${++n}`));

  it("a session hears its workspace's boards, and creating, renaming and deleting one tells every session on that folder", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT, boards: boardStore() });
    const { room, ws: a } = await started(hub);
    await waitFor(() => a.of("boards").length > 0);
    expect(a.of("boards").at(-1)!.boards).toEqual([]);
    const b = connect(hub, room.id);
    a.msg({ type: "board_create", name: "plan", boardType: "notes" });
    await waitFor(() => b.of("boards").some((m) => m.boards.length === 1));
    expect(b.of("boards").at(-1)!.boards.map((x) => [x.name, x.type])).toEqual([["plan", "notes"]]);
    a.msg({ type: "board_rename", name: "plan", to: "roadmap" });
    await waitFor(() => b.of("boards").at(-1)!.boards[0]?.name === "roadmap");
    a.msg({ type: "board_delete", name: "roadmap" });
    await waitFor(() => b.of("boards").at(-1)!.boards.length === 0);
  });

  it("a board that can't be created is an error for that tab only", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT, boards: boardStore() });
    const { ws: a } = await started(hub);
    a.msg({ type: "board_create", name: "a/b", boardType: "notes" });
    await waitFor(() => a.of("error").length > 0);
    expect(a.of("error")[0]!.message).toMatch(/can't contain/);
  });

  it("opens a board like a file (board:<name>), and reads it over the API", async () => {
    const store = boardStore();
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT, boards: store });
    const { room, ws: a } = await started(hub);
    const boards = store.forWorkspace(room.info.workspace);
    await boards.create("plan", "notes");
    await boards.write("plan", "# Plan\n", "");
    a.msg({ type: "open_file", path: "board:plan" });
    await waitFor(() => a.of("file_content").length > 0);
    expect(a.of("file_content")[0]).toEqual({ type: "file_content", path: "board:plan", content: "# Plan\n", boardId: expect.any(String) });
    expect(await room.boardsApi()).toEqual({ status: 200, body: [expect.objectContaining({ name: "plan", type: "notes" })] });
    expect(await room.boardsApi("plan")).toEqual({ status: 200, body: expect.objectContaining({ name: "plan", content: "# Plan\n" }) });
    expect((await room.boardsApi("nope")).status).toBe(404);
  });
});

describe("Hub: my own board edits while the agent is idle", () => {
  it("saves a board edit from a tab when the agent is idle: every tab records it as mine, only the sender gets its rev", async () => {
    const store = new BoardStore(path.join(WS_ROOT, `boards-own-${++n}`));
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT, boards: store });
    const { room, ws: a } = await started(hub);
    await waitFor(() => room.status === "idle");
    const b = connect(hub, room.id);
    await store.forWorkspace(room.info.workspace).create("plan", "notes");
    a.msg({ type: "board_save", path: "board:plan", content: "# Plan\n", expected: "", rev: 3 });
    await waitFor(() => a.of("wheel_saved").length > 0 && b.of("wheel_saved").length > 0);
    expect(a.of("wheel_saved")[0]).toMatchObject({ path: "board:plan", content: "# Plan\n", original: "", rev: 3 });
    expect(b.of("wheel_saved")[0]!.rev).toBeUndefined();
    expect(a.of("wheel_saved")[0]!.drive).toBeLessThan(0);
    expect((await store.forWorkspace(room.info.workspace).read("plan"))!.content).toBe("# Plan\n");
    // A conflict (what it expected isn't there) is refused, for that tab, with what's there now.
    a.msg({ type: "board_save", path: "board:plan", content: "x", expected: "old", rev: 4 });
    await waitFor(() => a.of("wheel_error").length > 0);
    expect(a.of("wheel_error")[0]).toMatchObject({ path: "board:plan", rev: 4, conflict: true, disk: "# Plan\n" });
  });

  it("refuses an edit while the agent works (take the wheel instead)", async () => {
    const store = new BoardStore(path.join(WS_ROOT, `boards-own-${++n}`));
    const hub = new Hub({ factory: factory([{ id: "a", name: "A" }], { busy: true }), workspaceRoot: WS_ROOT, boards: store });
    const { room, ws: a } = await started(hub);
    await store.forWorkspace(room.info.workspace).create("plan", "notes");
    a.msg({ type: "board_save", path: "board:plan", content: "x", expected: "", rev: 1 });
    await waitFor(() => a.of("wheel_error").length > 0);
    expect(a.of("wheel_error")[0]!.message).toMatch(/take the wheel/i);
    expect((await store.forWorkspace(room.info.workspace).read("plan"))!.content).toBe("");
  });
});

describe("Hub: a page renders what only a browser can", () => {
  it("asks the session's pages; the first answer wins; no page answering is an error after the timeout", async () => {
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT });
    const { room, ws: a } = await started(hub);
    const pending = room.render({ kind: "mermaid", source: "flowchart TD\n A-->B" }, 2000);
    await waitFor(() => a.of("board_render").length > 0);
    const req = a.of("board_render")[0]!;
    expect(req).toMatchObject({ kind: "mermaid", source: "flowchart TD\n A-->B" });
    a.msg({ type: "board_rendered", id: req.id, ok: true, data: '{"elements":[]}' });
    expect(await pending).toEqual({ ok: true, data: '{"elements":[]}' });
    expect(await room.render({ kind: "png", scene: "{}" }, 30)).toEqual({ ok: false, error: expect.stringMatching(/no page/i) });
  });
});

describe("Hub: each prompt lists the boards", () => {
  it("the agent's next prompt carries the workspace's boards (name, type, last change)", async () => {
    const store = new BoardStore(path.join(WS_ROOT, `boards-prompt-${++n}`));
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: WS_ROOT, boards: store });
    const { room, ws: a } = await started(hub);
    await waitFor(() => room.status === "idle");
    expect(f.agents[0]!.prompts[0]).not.toContain("[Boards]");
    await store.forWorkspace(room.info.workspace).create("checkout", "sketch");
    await waitFor(() => a.of("boards").some((m) => m.boards.length === 1));
    a.msg({ type: "utterance", text: "sketch the checkout page" });
    await waitFor(() => f.agents[0]!.prompts.length > 1);
    expect(f.agents[0]!.prompts[1]).toContain("[Boards] checkout (sketch, changed just now). Address one as board:<name>.");
  });
});

describe("Hub: the wheel on a board", () => {
  it("a board saved at the wheel goes to the board (not the workspace); handing back tells the agent the sketch's changes by element", async () => {
    const store = new BoardStore(path.join(WS_ROOT, `boards-wheel-${++n}`));
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: WS_ROOT, boards: store });
    const { room } = await started(hub);
    await waitFor(() => room.status === "idle");
    const boards = store.forWorkspace(room.info.workspace);
    await boards.create("login", "sketch");
    const before = (await boards.read("login"))!.content;
    const { shapeElement, boundText, serializeScene, parseScene } = await import("../src/shared/sketch");
    const box = shapeElement("rectangle", "search", 0, 0, 200, 40, { boundElements: [{ id: "search-label", type: "text" }] });
    const after = serializeScene({ ...parseScene(before), elements: [box, boundText(box, "search-label", "Search")] });
    expect((await room.wheelApi({ action: "take" })).status).toBe(200);
    await waitFor(() => room.wheel.shownState === "navigator");
    expect(await room.wheelApi({ action: "save", path: "board:login", content: after, expected: before })).toEqual({ status: 200, body: { ok: true } });
    expect((await boards.read("login"))!.content).toBe(after);
    await expect(fs.access(path.join(room.info.workspace, "board:login"))).rejects.toThrow();
    expect((await room.wheelApi({ action: "handback", note: "add search" })).status).toBe(200);
    await waitFor(() => f.agents[0]!.prompts.length > 1);
    const prompt = f.agents[0]!.prompts[1]!;
    expect(prompt).toContain("The navigator drove and changed");
    expect(prompt).toContain('added rectangle "Search" (search)');
    expect(prompt).toContain("Note: add search.");
  });
});

describe("review r1 f7: my board saves name the board they were made on", () => {
  it("a save (mine, or at the wheel) for a board replaced meanwhile is refused; the new board is untouched", async () => {
    const store = new BoardStore(path.join(WS_ROOT, `boards-id-${++n}`));
    const hub = new Hub({ factory: factory(), workspaceRoot: WS_ROOT, boards: store });
    const { room, ws: a } = await started(hub);
    await waitFor(() => room.status === "idle");
    const boards = store.forWorkspace(room.info.workspace);
    const old = await boards.create("plan", "notes");
    await boards.delete("plan");
    await boards.create("plan", "notes");
    a.msg({ type: "board_save", path: "board:plan", content: "x", expected: "", rev: 1, boardId: old.id });
    await waitFor(() => a.of("wheel_error").length > 0);
    expect(a.of("wheel_error")[0]!.message).toMatch(/replaced/);
    expect((await boards.read("plan"))!.content).toBe("");
    expect((await room.wheelApi({ action: "take" })).status).toBe(200);
    await waitFor(() => room.wheel.shownState === "navigator");
    expect((await room.wheelApi({ action: "save", path: "board:plan", content: "y", expected: "", boardId: old.id })).status).toBe(400);
    expect((await boards.read("plan"))!.content).toBe("");
  });
});

describe("review r1 f6: a merged wheel save reports what was committed", () => {
  it("the ack and every tab get the merged scene; the hand back summarises it", async () => {
    const store = new BoardStore(path.join(WS_ROOT, `boards-merge-${++n}`));
    const f = factory();
    const hub = new Hub({ factory: f, workspaceRoot: WS_ROOT, boards: store });
    const { room, ws: a } = await started(hub);
    await waitFor(() => room.status === "idle");
    const boards = store.forWorkspace(room.info.workspace);
    await boards.create("s", "sketch");
    const base = (await boards.read("s"))!.content;
    const { shapeElement, serializeScene, parseScene } = await import("../src/shared/sketch");
    const scene = (id: string) => serializeScene({ ...parseScene(base), elements: [shapeElement("rectangle", id, 0, 0, 10, 10)] });
    await boards.write("s", scene("theirs"), base);
    expect((await room.wheelApi({ action: "take" })).status).toBe(200);
    await waitFor(() => room.wheel.shownState === "navigator");
    await room.wheelApi({ action: "save", path: "board:s", content: scene("mine"), expected: base });
    const saved = a.of("wheel_saved").at(-1)!;
    expect(parseScene(saved.content).elements.map((e) => e.id).sort()).toEqual(["mine", "theirs"]);
    await room.wheelApi({ action: "handback" });
    await waitFor(() => f.agents[0]!.prompts.length > 1);
    expect(f.agents[0]!.prompts[1]).toContain("added rectangle mine");
    expect(f.agents[0]!.prompts[1]).not.toContain("removed");
  });
});

describe("review r2 f5: a board save refused because the agent works says so", () => {
  it("is marked busy (tried again once the agent is idle)", async () => {
    const store = new BoardStore(path.join(WS_ROOT, `boards-busy-${++n}`));
    const hub = new Hub({ factory: factory([{ id: "a", name: "A" }], { busy: true }), workspaceRoot: WS_ROOT, boards: store });
    const { room, ws: a } = await started(hub);
    await store.forWorkspace(room.info.workspace).create("plan", "notes");
    a.msg({ type: "board_save", path: "board:plan", content: "x", expected: "", rev: 1 });
    await waitFor(() => a.of("wheel_error").length > 0);
    expect(a.of("wheel_error")[0]!.busy).toBe(true);
  });
});
