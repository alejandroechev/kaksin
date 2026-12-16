import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolHost, type UiPort } from "../src/server/tools/toolHost";
import { PauseGate } from "../src/server/core/clock";
import { InterruptRouter } from "../src/server/core/router";
import { SpeechCoordinator } from "../src/server/tools/speech";
import { externalActivity } from "../src/shared/activity";
import { contentChanges, snapshotContents } from "../src/server/tools/snapshot";
import { Timeline } from "../src/shared/timeline";
import type { AgentStatus, ServerMessage, Settings, TranscriptRole } from "../src/shared/protocol";
import { ManualClock } from "./fakeClock";

class Ui implements UiPort {
  messages: ServerMessage[] = [];
  broadcast(m: ServerMessage) {
    this.messages.push(m);
  }
  setStatus(_s: AgentStatus) {}
  transcript(_r: TranscriptRole, _t: string) {}
  filesChanged() {}
  of<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.messages.filter((m) => m.type === type) as Extract<ServerMessage, { type: T }>[];
  }
}

const ROOT = path.resolve(".test-workspaces", `external-${process.pid}`);
let ws: string;
let n = 0;
beforeEach(async () => {
  ws = path.join(ROOT, `w${++n}`);
  await fs.mkdir(ws, { recursive: true });
});
afterEach(async () => {
  await fs.rm(ROOT, { recursive: true, force: true });
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 2));
};

function setup() {
  const clock = new ManualClock();
  const gate = new PauseGate();
  const ui = new Ui();
  const router = new InterruptRouter({ sendPrompt: () => {} });
  const settings: Settings = { speed: 0, muted: true, editPauseMs: 0 };
  const speech = new SpeechCoordinator({ clock, gate, broadcast: (m) => ui.broadcast(m), textOnly: () => true });
  const host = new ToolHost({ workspace: ws, clock, gate, router, speech, ui, settings: () => settings, rng: () => 0.5 });
  router.turnStarted();
  async function run<T>(p: Promise<T>): Promise<T> {
    let done = false;
    let value!: T;
    void p.then((v) => ((done = true), (value = v)));
    for (let i = 0; i < 400 && !done; i++) {
      await settle();
      await clock.advance(50);
    }
    if (!done) throw new Error("did not finish");
    return value;
  }
  return { clock, gate, ui, host, run };
}

describe("labels for the backend's own tools", () => {
  it("web, MCP and sub-agents", () => {
    expect(externalActivity("web_search", { query: "x" })).toBe("Searching the web…");
    expect(externalActivity("WebSearch", { query: "x" })).toBe("Searching the web…");
    expect(externalActivity("web_fetch", { url: "https://example.com/a" })).toBe("Fetching https://example.com/a…");
    expect(externalActivity("WebFetch", { url: "https://example.com" })).toBe("Fetching https://example.com…");
    expect(externalActivity("task", {})).toBe("Running a sub-agent…");
    expect(externalActivity("Task", {})).toBe("Running a sub-agent…");
    expect(externalActivity("mcp__github__search_issues", {})).toBe("Calling github/search_issues…");
    expect(externalActivity("github-mcp-server-get_me", {})).toBe("Calling github-mcp-server-get_me…");
  });
});

describe("ToolHost: the backend's non-file tools (web, MCP, sub-agents)", () => {
  it("start only at live, show a step (args) and its result (truncated), and the card's label meanwhile", async () => {
    const t = setup();
    t.gate.pause();
    let approved: string | undefined;
    void t.host.toolStart("w1", { tool: "web_search", args: { query: "fizzbuzz history" } }).then((r) => (approved = r));
    await settle();
    expect(approved).toBeUndefined();
    expect(t.ui.of("tool_step")).toEqual([]);
    t.gate.resume();
    await settle();
    expect(approved).toBe("approved");
    expect(t.host.busy).toBe(true);
    expect(t.ui.of("tool_step")).toEqual([{ type: "tool_step", id: "w1", phase: "start", tool: "web_search", label: "Searching the web…", args: '{"query":"fizzbuzz history"}' }]);
    expect(t.ui.of("activity").at(-1)).toEqual({ type: "activity", text: "Searching the web…" });
    await t.host.toolEnd("w1", "x".repeat(5000));
    const end = t.ui.of("tool_step").at(-1)!;
    expect(end).toMatchObject({ id: "w1", phase: "end" });
    expect(end.phase === "end" && end.result.length).toBeLessThanOrEqual(2001);
    expect(t.ui.of("activity").at(-1)).toEqual({ type: "activity", text: null });
    expect(t.host.busy).toBe(false);
  });
});

describe("ToolHost: the backend's own file edits, typed in the shared editor instead", () => {
  it("an edit is typed (card, frames, saved) and the backend is told it's done, not to retry", async () => {
    const t = setup();
    await fs.writeFile(path.join(ws, "a.js"), "const a = 1;\n");
    const out = await t.run(t.host.applyExternalEdit({ path: path.join(ws, "a.js"), before: "const a = 1;\n", after: "const a = 2;\n", explanation: "Bump a." }));
    expect(out.ok).toBe(true);
    expect(out.message).toMatch(/^Applied in the navigator's shared editor \(typed live\)/);
    expect(out.message).toMatch(/do not retry/i);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe("const a = 2;\n");
    expect(t.ui.of("edit_card")).toHaveLength(1);
    expect(t.ui.of("editor_saved").at(-1)).toMatchObject({ path: "a.js", content: "const a = 2;\n" });
  });

  it("a new file is created the same way; a path outside the workspace or through a link is refused", async () => {
    const t = setup();
    const created = await t.run(t.host.applyExternalEdit({ path: "src/new.js", before: null, after: "x\n", explanation: "" }));
    expect(created.ok).toBe(true);
    expect(await fs.readFile(path.join(ws, "src/new.js"), "utf8")).toBe("x\n");
    const outside = await t.run(t.host.applyExternalEdit({ path: "/etc/hosts", before: null, after: "x", explanation: "" }));
    expect(outside).toMatchObject({ ok: false });
    expect(outside.message).toMatch(/outside the workspace/);
    await fs.mkdir(`${ws}-out`, { recursive: true });
    await fs.symlink(`${ws}-out`, path.join(ws, "linked"));
    const linked = await t.run(t.host.applyExternalEdit({ path: "linked/x.js", before: null, after: "x", explanation: "" }));
    expect(linked.ok).toBe(false);
    expect(await fs.readdir(`${ws}-out`)).toEqual([]);
  });

  it("a file that changed since the backend read it isn't overwritten", async () => {
    const t = setup();
    await fs.writeFile(path.join(ws, "b.js"), "now\n");
    const out = await t.run(t.host.applyExternalEdit({ path: "b.js", before: "then\n", after: "mine\n", explanation: "" }));
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(/changed/);
    expect(await fs.readFile(path.join(ws, "b.js"), "utf8")).toBe("now\n");
  });
});

describe("ToolHost: the backend's own shell, mirrored", () => {
  it("starts only at live; its output streams into the terminal; files it changed become steps with marks", async () => {
    const t = setup();
    await fs.writeFile(path.join(ws, "keep.txt"), "same\n");
    await fs.writeFile(path.join(ws, "c.txt"), "old\n");
    t.gate.pause();
    let approved: string | undefined;
    void t.host.shellStart("b1", "echo hi > c.txt").then((r) => (approved = r));
    await settle();
    await settle();
    expect(approved).toBeUndefined();
    t.gate.resume();
    for (let i = 0; i < 20 && approved === undefined; i++) await settle();
    expect(approved).toBe("approved");
    expect(t.ui.of("term_start")).toEqual([{ type: "term_start", id: "b1", command: "echo hi > c.txt" }]);
    expect(t.ui.of("activity").at(-1)).toEqual({ type: "activity", text: "Running `echo hi > c.txt`…" });
    // The backend runs it (here: by hand) and streams its output.
    await fs.writeFile(path.join(ws, "c.txt"), "hi\n");
    await fs.writeFile(path.join(ws, "made.txt"), "new\n");
    t.host.shellOutput("b1", "hi");
    await t.run(t.host.shellEnd("b1", { code: 0 }));
    expect(t.ui.of("term_data")).toEqual([{ type: "term_data", id: "b1", data: "hi" }]);
    expect(t.ui.of("term_exit").at(-1)).toMatchObject({ id: "b1", code: 0, changed: ["c.txt", "made.txt"] });
    const opens = t.ui.of("editor_open");
    expect(opens.map((o) => [o.path, o.original])).toEqual([
      ["c.txt", "old\n"],
      ["made.txt", null],
    ]);
    expect(t.ui.of("editor_saved").map((s) => [s.path, s.content])).toEqual([
      ["c.txt", "hi\n"],
      ["made.txt", "new\n"],
    ]);
    expect(t.ui.of("edit_card").map((c) => c.card.title)).toEqual(["Changed by `echo hi > c.txt`", "Changed by `echo hi > c.txt`"]);
    expect(t.host.busy).toBe(false);
  });

  it("when nothing streamed, the final output is shown; a turn's end releases a shell that never reported back", async () => {
    const t = setup();
    expect(await t.host.shellStart("b2", "ls")).toBe("approved");
    await t.run(t.host.shellEnd("b2", { output: "a.txt\n", code: 0 }));
    expect(t.ui.of("term_data")).toEqual([{ type: "term_data", id: "b2", data: "a.txt\n" }]);
    expect(await t.host.shellStart("b3", "sleep 100")).toBe("approved");
    expect(t.gate.busy).toBe(true);
    t.host.endReads();
    expect(t.gate.busy).toBe(false);
    expect(t.host.busy).toBe(false);
  });
});

describe("a content snapshot (for a backend's shell)", () => {
  it("finds what was added, modified and deleted, with the text before and after", async () => {
    await fs.writeFile(path.join(ws, "a.txt"), "a\n");
    await fs.writeFile(path.join(ws, "b.txt"), "b\n");
    await fs.mkdir(path.join(ws, "node_modules/x"), { recursive: true });
    await fs.writeFile(path.join(ws, "node_modules/x/i.js"), "ignored\n");
    const before = await snapshotContents(ws);
    await fs.writeFile(path.join(ws, "a.txt"), "A\n");
    await fs.rm(path.join(ws, "b.txt"));
    await fs.writeFile(path.join(ws, "c.txt"), "c\n");
    await fs.writeFile(path.join(ws, "node_modules/x/i.js"), "changed\n");
    const after = await snapshotContents(ws);
    expect(contentChanges(before, after)).toEqual([
      { path: "a.txt", before: "a\n", after: "A\n" },
      { path: "b.txt", before: "b\n", after: null },
      { path: "c.txt", before: null, after: "c\n" },
    ]);
  });
});

describe("the timeline keeps the backend's tool steps", () => {
  it("a step's args, then its result, at the playhead (and as a marker)", async () => {
    const clock = new ManualClock();
    const tl = new Timeline(clock);
    tl.record({ kind: "tool", id: "w1", tool: "web_search", label: "Searching the web…", args: '{"query":"q"}' });
    await clock.advance(100);
    tl.record({ kind: "tool_end", id: "w1", result: "Found it." });
    expect(tl.toolAt(50)).toEqual({ id: "w1", tool: "web_search", label: "Searching the web…", args: '{"query":"q"}', result: null });
    expect(tl.toolAt(150)).toEqual({ id: "w1", tool: "web_search", label: "Searching the web…", args: '{"query":"q"}', result: "Found it." });
    expect(tl.markers()).toContainEqual({ t: 100, kind: "tool", label: "web_search → Found it." });
  });
});
