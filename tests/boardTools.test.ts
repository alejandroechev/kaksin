import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PauseGate } from "../src/server/core/clock";
import { InterruptRouter } from "../src/server/core/router";
import { SpeechCoordinator } from "../src/server/tools/speech";
import { ToolHost, type UiPort } from "../src/server/tools/toolHost";
import { BoardStore, type WorkspaceBoards } from "../src/server/boards";
import type { AgentStatus, ServerMessage, Settings, TranscriptRole } from "../src/shared/protocol";
import { ManualClock } from "./fakeClock";

const ROOT = path.resolve(".test-workspaces");

class RecordingUi implements UiPort {
  messages: ServerMessage[] = [];
  transcriptLog: Array<{ role: TranscriptRole; text: string }> = [];
  broadcast(msg: ServerMessage) {
    this.messages.push(msg);
  }
  setStatus(_s: AgentStatus) {}
  transcript(role: TranscriptRole, text: string) {
    this.transcriptLog.push({ role, text });
  }
  filesChanged() {}
  of<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.messages.filter((m) => m.type === type) as Extract<ServerMessage, { type: T }>[];
  }
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 2));
};

let ws: string;
let boards: WorkspaceBoards;
let n = 0;

export function setup(opts: { speed?: number; rate?: number; render?: ConstructorParameters<typeof ToolHost>[0]["render"] } = {}) {
  const clock = new ManualClock();
  const gate = new PauseGate();
  const ui = new RecordingUi();
  const router = new InterruptRouter({ sendPrompt: () => {} });
  const settings: Settings = { speed: opts.speed ?? 10, muted: true, ...(opts.rate ? { rate: opts.rate } : {}) };
  const speech = new SpeechCoordinator({ clock, gate, broadcast: (m) => ui.broadcast(m), textOnly: () => settings.muted });
  const host = new ToolHost({ workspace: ws, clock, gate, router, speech, ui, settings: () => settings, rng: () => 0.5, boards, ...(opts.render ? { render: opts.render } : {}) });
  router.turnStarted();
  async function run<T>(p: Promise<T>, stepMs = 50, max = 4000): Promise<T> {
    let done = false;
    let value!: T;
    p.then((v) => {
      done = true;
      value = v;
    });
    for (let i = 0; i < max && !done; i++) {
      await settle();
      await clock.advance(stepMs);
    }
    await settle();
    if (!done) throw new Error("tool did not finish");
    return value;
  }
  return { clock, gate, ui, router, settings, host, run };
}

async function wsListing(): Promise<string[]> {
  return (await fs.readdir(ws)).sort();
}

beforeEach(async () => {
  ws = path.join(ROOT, `bt-${process.pid}-${++n}`);
  await fs.mkdir(ws, { recursive: true });
  boards = new BoardStore(path.join(ROOT, `bt-boards-${process.pid}-${n}`)).forWorkspace(ws);
});
afterEach(async () => {
  await fs.rm(ws, { recursive: true, force: true });
  await fs.rm(path.join(ROOT, `bt-boards-${process.pid}-${n}`), { recursive: true, force: true });
});

describe("text tools on board:<name> (Notes boards)", () => {
  it("type_code types into a Notes board (paced, a chapter) and saves it in the board store, never in the workspace", async () => {
    await boards.create("plan", "notes");
    const t = setup();
    const result = await t.run(t.host.typeCode({ path: "board:plan", code: "# Plan\n- Login\n", explanation: "Writing the plan.", title: "The plan" }));
    expect(result).toBe("typed 15 chars into board:plan");
    expect((await boards.read("plan"))!.content).toBe("# Plan\n- Login\n");
    expect(t.ui.of("editor_insert").length).toBeGreaterThan(3);
    expect(t.ui.of("edit_card")[0]!.card).toMatchObject({ path: "board:plan", title: "The plan" });
    expect(t.ui.of("editor_saved").at(-1)).toEqual({ type: "editor_saved", path: "board:plan", content: "# Plan\n- Login\n" });
    expect(await wsListing()).toEqual([]);
  });

  it("type_code on a board that doesn't exist creates a Notes board", async () => {
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.typeCode({ path: "board:ideas", code: "x", explanation: "" }))).toBe("typed 1 chars into board:ideas");
    expect(await boards.read("ideas")).toMatchObject({ type: "notes", content: "x" });
    expect(t.ui.of("edit_card")[0]!.card.op).toBe("create");
  });

  it("replace_code edits a Notes board", async () => {
    await boards.create("plan", "notes");
    await boards.write("plan", "- a\n- b\n", "");
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.replaceCode({ path: "board:plan", find: "- b", replace: "- B", explanation: "" }))).toMatch(/^replaced/);
    expect((await boards.read("plan"))!.content).toBe("- a\n- B\n");
  });

  it("refuses the text tools on a Sketch board, and a bad name", async () => {
    await boards.create("login", "sketch");
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.typeCode({ path: "board:login", code: "x", explanation: "" }))).toMatch(/^ERROR: board:login is a Sketch board/);
    expect(await t.run(t.host.typeCode({ path: "board:a/b", code: "x", explanation: "" }))).toMatch(/^ERROR: .*can't contain/);
  });

  it("a Notes board changed meanwhile is a conflict, not overwritten", async () => {
    await boards.create("plan", "notes");
    const t = setup();
    const p = t.host.typeCode({ path: "board:plan", code: "abcdefghij", explanation: "" });
    await settle();
    await t.clock.advance(300);
    await settle();
    await boards.write("plan", "theirs", "");
    expect(await t.run(p)).toMatch(/^ERROR: .*changed/);
    expect((await boards.read("plan"))!.content).toBe("theirs");
  });

  it("show_file shows a Notes board's lines", async () => {
    await boards.create("plan", "notes");
    await boards.write("plan", "a\nb\nc\n", "");
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.showFile({ path: "board:plan", start_line: 2 }))).toBe("showing board:plan lines 2–2");
    expect(t.ui.of("editor_show")[0]).toEqual({ type: "editor_show", path: "board:plan", fromLine: 2, toLine: 2 });
    expect(await t.run(t.host.showFile({ path: "board:none" }))).toMatch(/^ERROR: .*no board/i);
  });

  it("delete_file never deletes a board", async () => {
    await boards.create("plan", "notes");
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.deleteFile({ path: "board:plan" }))).toMatch(/^ERROR: .*only the navigator/);
    expect(await boards.read("plan")).not.toBeNull();
  });
});
