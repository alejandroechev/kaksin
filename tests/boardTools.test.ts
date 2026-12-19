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

describe("draw_on_board", () => {
  const els = (content: string) => JSON.parse(content).elements as Array<{ id: string; type: string; text?: string; isDeleted?: boolean }>;

  it("narrates first, then draws element by element (labels typed), a chapter; the board is saved at the end", async () => {
    await boards.create("flow", "sketch");
    const t = setup();
    t.settings.narrateFirst = true;
    const result = await t.run(
      t.host.drawOnBoard({ board: "flow", explanation: "The login flow.", title: "Draw the login flow", elements: [{ type: "rectangle", id: "login", label: "Login" }, { type: "rectangle", id: "home", label: "Home" }, { type: "arrow", from: "login", to: "home", label: "ok" }] }),
    );
    expect(result).toMatch(/^drew 3 elements on board:flow/);
    expect(result).toContain("login (rectangle \"Login\")");
    const order = t.ui.messages.map((m) => m.type);
    expect(order.indexOf("sentence_start")).toBeLessThan(order.indexOf("editor_scene"));
    expect(t.ui.of("edit_card")[0]!.card).toMatchObject({ path: "board:flow", op: "draw", title: "Draw the login flow", added: 3 });
    const scenes = t.ui.of("editor_scene");
    expect(scenes.length).toBeGreaterThanOrEqual(3);
    const counts = scenes.map((s) => els(s.content).length);
    expect(counts.every((n, i) => i === 0 || n >= counts[i - 1]!)).toBe(true);
    expect(t.ui.of("editor_label").map((l) => l.text)).toContain("Login");
    expect(scenes.at(-1)!.focus).toEqual([expect.stringContaining("login-to-home")]);
    const saved = (await boards.read("flow"))!.content;
    expect(els(saved).filter((e) => e.type === "text").map((e) => e.text).sort()).toEqual(["Home", "Login", "ok"]);
    expect(t.ui.of("editor_saved").at(-1)!.content).toBe(saved);
    expect(await wsListing()).toEqual([]);
  });

  it("nothing new appears while held; it carries on when released", async () => {
    await boards.create("s", "sketch");
    const t = setup();
    const p = t.host.drawOnBoard({ board: "s", explanation: "", elements: Array.from({ length: 6 }, (_, i) => ({ type: "rectangle" as const, label: `Box ${i}` })) });
    for (let i = 0; i < 30 && t.ui.of("editor_scene").length < 2; i++) {
      await settle();
      await t.clock.advance(50);
    }
    t.gate.pause();
    await settle();
    const frames = t.ui.of("editor_scene").length + t.ui.of("editor_label").length;
    for (let i = 0; i < 40; i++) {
      await settle();
      await t.clock.advance(50);
    }
    expect(t.ui.of("editor_scene").length + t.ui.of("editor_label").length).toBe(frames);
    t.gate.resume();
    expect(await t.run(p)).toMatch(/^drew 6 elements/);
  });

  it("draws faster at 2× than at 1×", async () => {
    const time = async (rate: number) => {
      await boards.create(`r${rate}`, "sketch");
      const t = setup({ rate });
      const start = t.clock.now();
      await t.run(t.host.drawOnBoard({ board: `r${rate}`, explanation: "", elements: Array.from({ length: 6 }, (_, i) => ({ type: "rectangle" as const, label: `Box ${i}` })) }), 10);
      return t.clock.now() - start;
    };
    const one = await time(1);
    const two = await time(2);
    expect(two).toBeLessThanOrEqual(one * 0.7);
  });

  it("draws Mermaid converted by a page; no page is an ERROR", async () => {
    await boards.create("m", "sketch");
    const { shapeElement } = await import("../src/shared/sketch");
    const a = shapeElement("rectangle", "ma", 0, 0, 100, 40);
    const b = shapeElement("rectangle", "mb", 0, 100, 100, 40);
    const t = setup({ speed: 0, render: async (req) => (req.kind === "mermaid" ? { ok: true, data: JSON.stringify({ elements: [a, b] }) } : { ok: false, error: "no" }) });
    expect(await t.run(t.host.drawOnBoard({ board: "m", explanation: "", mermaid: "flowchart TD\n A-->B" }))).toMatch(/^drew 2 elements/);
    expect(els((await boards.read("m"))!.content).map((e) => e.id)).toEqual(["ma", "mb"]);
    const t2 = setup({ speed: 0, render: async () => ({ ok: false, error: "no page is open" }) });
    expect(await t2.run(t2.host.drawOnBoard({ board: "m", explanation: "", mermaid: "flowchart TD\n A-->B" }))).toMatch(/^ERROR: couldn't convert the Mermaid diagram: no page is open/);
  });

  it("refuses a Notes board; creates a missing Sketch board", async () => {
    await boards.create("plan", "notes");
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.drawOnBoard({ board: "plan", explanation: "", elements: [{ type: "rectangle" }] }))).toMatch(/^ERROR: board:plan is a Notes board/);
    expect(await t.run(t.host.drawOnBoard({ board: "new one", explanation: "", elements: [{ type: "rectangle" }] }))).toMatch(/^drew 1 element/);
    expect((await boards.read("new one"))!.type).toBe("sketch");
  });

  it("an interruption keeps what was drawn (saved) and says what wasn't", async () => {
    await boards.create("s", "sketch");
    const t = setup();
    const p = t.host.drawOnBoard({ board: "s", explanation: "", elements: Array.from({ length: 8 }, (_, i) => ({ type: "rectangle" as const, id: `b${i}`, label: `Box ${i}` })) });
    for (let i = 0; i < 60 && t.ui.of("editor_scene").length < 3; i++) {
      await settle();
      await t.clock.advance(50);
    }
    t.router.onUtterance("wait");
    const result = await t.run(p);
    expect(result).toMatch(/^INTERRUPTED by the navigator\. Their words: "wait"\. The drawing on board:s was PARTLY done and saved: \d of 8 elements/);
    expect(result).toContain("NOT drawn yet");
    const saved = els((await boards.read("s"))!.content);
    expect(saved.length).toBeGreaterThan(0);
  });
});

describe("update_board_elements / delete_board_elements", () => {
  const els = (content: string) => (JSON.parse(content).elements as Array<{ id: string; type: string; width: number; text?: string; isDeleted?: boolean; containerId?: string }>).filter((e) => !e.isDeleted);
  async function seed() {
    await boards.create("s", "sketch");
    const t = setup({ speed: 0 });
    await t.run(t.host.drawOnBoard({ board: "s", explanation: "", elements: [{ type: "rectangle", id: "sidebar", label: "Sidebar", x: 0, y: 0, width: 300, height: 400 }, { type: "rectangle", id: "btn", label: "Old", x: 400, y: 0, width: 120, height: 40 }, { type: "rectangle", id: "third", x: 400, y: 100, width: 50, height: 50 }] }));
  }

  it("resizes and relabels by id, paced and narrated, a chapter; deletes by id", async () => {
    await seed();
    const t = setup();
    const r1 = await t.run(t.host.updateBoardElements({ board: "s", explanation: "Making the sidebar narrower and renaming the button.", title: "Narrower sidebar", changes: [{ id: "sidebar", width: 200 }, { id: "btn", label: "Save" }] }));
    expect(r1).toBe('changed 2 elements on board:s: sidebar (resized 300×400 → 200×400), btn (label "Old" → "Save")');
    expect(t.ui.of("sentence_start")[0]!.text).toBe("Making the sidebar narrower and renaming the button.");
    expect(t.ui.of("edit_card")[0]!.card).toMatchObject({ op: "change", title: "Narrower sidebar" });
    expect(t.ui.of("editor_scene").length).toBeGreaterThanOrEqual(4);
    expect(t.ui.of("editor_label").map((l) => l.text)).toContain("Sa");
    const r2 = await t.run(t.host.deleteBoardElements({ board: "s", explanation: "Removing the extra box.", ids: ["third"] }));
    expect(r2).toBe("erased 1 element from board:s: third (rectangle)");
    expect(t.ui.of("edit_card")[1]!.card).toMatchObject({ op: "erase", removed: 1 });
    const now = els((await boards.read("s"))!.content);
    expect(now.find((e) => e.id === "sidebar")!.width).toBe(200);
    expect(now.find((e) => e.containerId === "btn")!.text).toBe("Save");
    expect(now.some((e) => e.id === "third")).toBe(false);
  });

  it("an unknown id is an ERROR and changes nothing", async () => {
    await seed();
    const before = (await boards.read("s"))!.content;
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.updateBoardElements({ board: "s", explanation: "", changes: [{ id: "btn", label: "X" }, { id: "nope", width: 1 }] }))).toMatch(/^ERROR: no element with id "nope"/);
    expect(await t.run(t.host.deleteBoardElements({ board: "s", explanation: "", ids: ["ghost"] }))).toMatch(/^ERROR: no element with id "ghost"/);
    expect((await boards.read("s"))!.content).toBe(before);
    expect(t.ui.of("edit_card")).toEqual([]);
  });
});

describe("read_board", () => {
  it("a Notes board reads as its Markdown; the board comes forward (Follow file)", async () => {
    await boards.create("plan", "notes");
    await boards.write("plan", "# Plan\n- a\n", "");
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.readBoard({ board: "plan" }))).toBe("# Plan\n- a\n");
    expect(t.ui.of("editor_open").at(-1)).toMatchObject({ path: "board:plan", content: "# Plan\n- a\n" });
    expect(t.ui.of("tool_step")[0]).toMatchObject({ phase: "start", tool: "read_board", label: "Read `board:plan`" });
  });

  it("a Sketch board reads as text; with a picture when asked for (rendered by a page), else a note", async () => {
    await boards.create("s", "sketch");
    const t0 = setup({ speed: 0 });
    await t0.run(t0.host.drawOnBoard({ board: "s", explanation: "", elements: [{ type: "rectangle", id: "a", label: "A", x: 0, y: 0, width: 100, height: 50 }, { type: "rectangle", id: "b", label: "B", x: 300, y: 0, width: 100, height: 50 }, { type: "arrow", id: "a1", from: "a", to: "b", label: "go" }] }));
    const asked: string[] = [];
    const t = setup({ speed: 0, render: async (req) => (asked.push(req.kind), req.kind === "png" ? { ok: true, data: "iVBORw0KGgo=" } : { ok: false, error: "no" }) });
    const text = await t.run(t.host.readBoard({ board: "s" }));
    expect(text).toContain('- a: rectangle "A" at (0, 0) size 100×50');
    expect(text).toContain("- a1: A → B (go) — from a to b");
    expect(asked).toEqual([]);
    const rich = await t.run(t.host.readBoardRich({ board: "s" }));
    expect(rich.image).toEqual({ data: "iVBORw0KGgo=", mimeType: "image/png" });
    expect(rich.text).toContain("A snapshot of the board is attached");
    const t2 = setup({ speed: 0, render: async () => ({ ok: false, error: "no page is open to render it" }) });
    const none = await t2.run(t2.host.readBoardRich({ board: "s" }));
    expect(none.image).toBeUndefined();
    expect(none.text).toContain("(Snapshot unavailable: no page is open to render it.)");
    expect(await t2.run(t2.host.readBoard({ board: "missing" }))).toMatch(/^ERROR: there's no board named "missing"/);
  });
});

describe("create_board / list_boards", () => {
  it("creates a board (it opens: Follow file), refuses a duplicate or a bad type; lists every board with its last change", async () => {
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.createBoard({ name: "checkout", type: "sketch", explanation: "Let me sketch that." }))).toBe("created the Sketch board board:checkout (draw on it with draw_on_board).");
    expect(t.ui.of("editor_open").at(-1)).toMatchObject({ path: "board:checkout" });
    expect(t.ui.of("sentence_start")[0]!.text).toBe("Let me sketch that.");
    expect(await t.run(t.host.createBoard({ name: "Checkout", type: "notes" }))).toMatch(/^ERROR: A board named "Checkout" already exists/);
    expect(await t.run(t.host.createBoard({ name: "x", type: "canvas" as never }))).toMatch(/^ERROR: type is notes or sketch/);
    await t.run(t.host.createBoard({ name: "plan", type: "notes" }));
    const list = await t.run(t.host.listBoards());
    expect(list).toMatch(/^2 boards:\n- checkout \(sketch, changed just now, \d{4}-\d{2}-\d{2}T[\d:.]+Z\)\n- plan \(notes, changed just now, /);
    const empty = setup({ speed: 0 });
    await boards.delete("checkout");
    await boards.delete("plan");
    expect(await empty.run(empty.host.listBoards())).toBe("No boards yet (create_board makes one).");
  });
});

describe("show_board", () => {
  it("points at elements (the board opens, an outline, the explanation spoken); no chapter, nothing changed", async () => {
    await boards.create("s", "sketch");
    const t0 = setup({ speed: 0 });
    await t0.run(t0.host.drawOnBoard({ board: "s", explanation: "", elements: [{ type: "rectangle", id: "a", x: 0, y: 0, width: 50, height: 50 }, { type: "rectangle", id: "b", x: 3000, y: 2000, width: 50, height: 50 }] }));
    const before = (await boards.read("s"))!.content;
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.showBoard({ board: "s", ids: ["a", "b"], explanation: "These two." }))).toBe("showing 2 elements on board:s");
    expect(t.ui.of("board_show")[0]).toEqual({ type: "board_show", path: "board:s", ids: ["a", "b"] });
    expect(t.ui.of("editor_open").at(-1)).toMatchObject({ path: "board:s" });
    expect(t.ui.of("sentence_start")[0]!.text).toBe("These two.");
    expect(t.ui.of("edit_card")).toEqual([]);
    expect(t.ui.of("tool_step")[0]).toMatchObject({ phase: "start", tool: "show_board", label: "Showed `board:s` · 2 elements" });
    expect((await boards.read("s"))!.content).toBe(before);
    expect(await t.run(t.host.showBoard({ board: "s", region: { x: 0, y: 0, width: 100, height: 100 } }))).toBe("showing a region of board:s");
    expect(await t.run(t.host.showBoard({ board: "s", ids: ["zz"] }))).toMatch(/^ERROR: no element with id "zz"/);
    expect(await t.run(t.host.showBoard({ board: "s" }))).toMatch(/^ERROR: give ids or a region/);
  });
});

describe("export_board", () => {
  it("writes a Notes board as .md and a Sketch board as .excalidraw / .svg / .png into the workspace, each a step", async () => {
    await boards.create("plan", "notes");
    await boards.write("plan", "# Plan\n", "");
    await boards.create("login", "sketch");
    const t0 = setup({ speed: 0 });
    await t0.run(t0.host.drawOnBoard({ board: "login", explanation: "", elements: [{ type: "rectangle", id: "a", label: "Sign in" }] }));
    const t = setup({ speed: 0, render: async (req) => (req.kind === "svg" ? { ok: true, data: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' } : req.kind === "png" ? { ok: true, data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]).toString("base64") } : { ok: false, error: "no" }) });
    expect(await t.run(t.host.exportBoard({ board: "plan", format: "md", explanation: "Putting the plan in the repo." }))).toBe("exported board:plan to design/plan.md");
    expect(await fs.readFile(path.join(ws, "design/plan.md"), "utf8")).toBe("# Plan\n");
    expect(await t.run(t.host.exportBoard({ board: "login", format: "excalidraw" }))).toBe("exported board:login to design/login.excalidraw");
    const file = JSON.parse(await fs.readFile(path.join(ws, "design/login.excalidraw"), "utf8"));
    expect(file.type).toBe("excalidraw");
    expect(file.elements.some((e: { text?: string }) => e.text === "Sign in")).toBe(true);
    expect(await t.run(t.host.exportBoard({ board: "login", format: "svg", folder: "docs" }))).toBe("exported board:login to docs/login.svg");
    expect((await fs.readFile(path.join(ws, "docs/login.svg"), "utf8")).startsWith("<svg")).toBe(true);
    expect(await t.run(t.host.exportBoard({ board: "login", format: "png" }))).toBe("exported board:login to design/login.png");
    expect([...(await fs.readFile(path.join(ws, "design/login.png"))).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    // Each one a step on the timeline (the Changes pane), the export's title.
    expect(t.ui.of("edit_card").map((m) => m.card.title)).toEqual(["Exported board:plan → design/plan.md", "Exported board:login → design/login.excalidraw", "Exported board:login → docs/login.svg", "Exported board:login → design/login.png"]);
    expect(await t.run(t.host.exportBoard({ board: "plan", format: "png" }))).toMatch(/^ERROR: a Notes board exports as md/);
    expect(await t.run(t.host.exportBoard({ board: "plan", format: "md", folder: "../out" }))).toMatch(/^ERROR: .*folder/);
  });

  it("the navigator's export (a page rendered the picture) is a step too, and overwrites an earlier export", async () => {
    await boards.create("login", "sketch");
    const t = setup({ speed: 0 });
    expect(await t.host.exportForNavigator({ board: "login", format: "svg", data: "<svg>1</svg>" })).toEqual({ ok: true, path: "design/login.svg" });
    expect(await t.host.exportForNavigator({ board: "login", format: "svg", data: "<svg>2</svg>" })).toEqual({ ok: true, path: "design/login.svg" });
    expect(await fs.readFile(path.join(ws, "design/login.svg"), "utf8")).toBe("<svg>2</svg>");
    expect(t.ui.of("edit_card").length).toBe(2);
  });
});

describe("review r3 f5: the navigator's export is of the board it was asked for, as it was rendered", () => {
  it("refuses a board that replaced it (another id) and a picture of content that isn't the board's now", async () => {
    const meta = await boards.create("login", "sketch");
    const t = setup({ speed: 0 });
    const content = (await boards.read("login"))!.content;
    expect(await t.host.exportForNavigator({ board: "login", format: "svg", data: "<svg>1</svg>", boardId: "someone-else", content })).toEqual({ ok: false, error: expect.stringMatching(/replaced/) });
    expect(await t.host.exportForNavigator({ board: "login", format: "svg", data: "<svg>1</svg>", boardId: meta.id, content: `${content} ` })).toEqual({ ok: false, error: expect.stringMatching(/changed/) });
    expect(await t.host.exportForNavigator({ board: "login", format: "svg", data: "<svg>1</svg>", boardId: meta.id, content })).toEqual({ ok: true, path: "design/login.svg" });
    await expect(fs.stat(path.join(ws, "design/login.svg"))).resolves.toBeTruthy();
  });
});

describe("review r1 f7: an in-flight edit never lands on a board that replaced it", () => {
  it("type_code on a note deleted and re-made (same name) meanwhile writes nothing to the new board", async () => {
    await boards.create("plan", "notes");
    const t = setup();
    const p = t.host.typeCode({ path: "board:plan", code: "abcdefghijklmnop", explanation: "" });
    for (let i = 0; i < 20 && t.ui.of("editor_insert").length < 2; i++) {
      await settle();
      await t.clock.advance(50);
    }
    await boards.delete("plan");
    await boards.create("plan", "notes");
    expect(await t.run(p)).toMatch(/^ERROR: .*replaced/);
    expect((await boards.read("plan"))!.content).toBe("");
  });

  it("draw_on_board on a sketch replaced by a note meanwhile writes nothing", async () => {
    await boards.create("s", "sketch");
    const t = setup();
    const p = t.host.drawOnBoard({ board: "s", explanation: "", elements: [{ type: "rectangle", label: "A" }, { type: "rectangle", label: "B" }] });
    for (let i = 0; i < 40 && t.ui.of("editor_scene").length < 1; i++) {
      await settle();
      await t.clock.advance(50);
    }
    await boards.delete("s");
    await boards.create("s", "notes");
    expect(await t.run(p)).toMatch(/^ERROR: .*replaced/);
    expect((await boards.read("s"))!.content).toBe("");
  });
});

describe("review r1 f5: Mermaid's files are kept", () => {
  it("the files a page's conversion returns go into the board", async () => {
    await boards.create("m", "sketch");
    const { shapeElement } = await import("../src/shared/sketch");
    const files = { f1: { id: "f1", mimeType: "image/svg+xml", dataURL: "data:image/svg+xml;base64,AAAA", created: 1 } };
    const t = setup({ speed: 0, render: async () => ({ ok: true, data: JSON.stringify({ elements: [{ ...shapeElement("rectangle", "img", 0, 0, 100, 40), type: "image", fileId: "f1" }], files }) }) });
    expect(await t.run(t.host.drawOnBoard({ board: "m", explanation: "", mermaid: "classDiagram\n A <|-- B" }))).toMatch(/^drew 1 element/);
    expect(JSON.parse((await boards.read("m"))!.content).files).toEqual(files);
  });
});
