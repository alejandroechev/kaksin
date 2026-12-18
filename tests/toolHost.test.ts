import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PauseGate } from "../src/server/core/clock";
import { InterruptRouter } from "../src/server/core/router";
import { SpeechCoordinator } from "../src/server/tools/speech";
import { ToolHost, type UiPort } from "../src/server/tools/toolHost";
import type { AgentStatus, ServerMessage, Settings, TranscriptRole } from "../src/shared/protocol";
import { ManualClock } from "./fakeClock";

const ROOT = path.resolve(".test-workspaces");

class RecordingUi implements UiPort {
  messages: ServerMessage[] = [];
  statuses: AgentStatus[] = [];
  transcriptLog: Array<{ role: TranscriptRole; text: string }> = [];
  broadcast(msg: ServerMessage) {
    this.messages.push(msg);
  }
  setStatus(s: AgentStatus) {
    this.statuses.push(s);
  }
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
let n = 0;

function setup(opts: { muted?: boolean; speed?: number; snapshotLimits?: { totalBytes?: number } } = {}) {
  const clock = new ManualClock();
  const gate = new PauseGate();
  const ui = new RecordingUi();
  const sent: string[] = [];
  const router = new InterruptRouter({ sendPrompt: (t) => sent.push(t) });
  const settings: Settings = { speed: opts.speed ?? 10, muted: opts.muted ?? true };
  const speech = new SpeechCoordinator({ clock, gate, broadcast: (m) => ui.broadcast(m), textOnly: () => settings.muted });
  const host = new ToolHost({ workspace: ws, clock, gate, router, speech, ui, settings: () => settings, rng: () => 0.5, ...(opts.snapshotLimits ? { snapshotLimits: opts.snapshotLimits } : {}) });
  router.turnStarted();
  /** Advance virtual time while letting real fs I/O complete. */
  async function run<T>(p: Promise<T>, stepMs = 50, max = 2000): Promise<T> {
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
  return { clock, gate, ui, router, sent, settings, speech, host, run };
}

beforeEach(async () => {
  ws = path.join(ROOT, `ws-${process.pid}-${++n}`);
  await fs.mkdir(ws, { recursive: true });
});
afterEach(async () => {
  await fs.rm(ws, { recursive: true, force: true });
});

describe("ToolHost.typeCode", () => {
  it("types gradually, then writes the file", async () => {
    const t = setup();
    const result = await t.run(t.host.typeCode({ path: "src/a.js", code: "const a = 1;\n", explanation: "Defining a." }));
    expect(result).toBe("typed 13 chars into src/a.js");
    expect(await fs.readFile(path.join(ws, "src/a.js"), "utf8")).toBe("const a = 1;\n");
    const inserts = t.ui.of("editor_insert");
    expect(inserts.length).toBeGreaterThan(5);
    expect(inserts.map((m) => m.text).join("")).toBe("const a = 1;\n");
    expect(t.ui.of("editor_saved")[0]?.content).toBe("const a = 1;\n");
    expect(t.ui.transcriptLog).toContainEqual({ role: "agent", text: "Defining a." });
  });

  it("append mode adds to the existing content", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "line1\n");
    const t = setup({ speed: 0 });
    await t.run(t.host.typeCode({ path: "a.js", code: "line2\n", explanation: "", mode: "append" }));
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe("line1\nline2\n");
    expect(t.ui.of("editor_insert")[0]).toMatchObject({ at: 6, text: "line2\n" });
  });

  it("interruption mid-typing stops and saves the part typed so far, telling the agent what remains", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "ORIGINAL\n");
    const t = setup();
    const code = "abcdefghij".repeat(20);
    const p = t.host.typeCode({ path: "a.js", code, explanation: "Typing the alphabet." });
    await settle();
    await t.clock.advance(1000);
    await settle();
    expect(t.router.state).toBe("tool");
    expect(t.ui.of("editor_insert").length).toBeGreaterThan(3);
    expect(t.router.onUtterance("why so many letters?")).toBe("interrupted");
    const result = await t.run(p);
    const typed = t.ui.of("editor_insert").map((m) => m.text).join("");
    expect(typed.length).toBeGreaterThan(0);
    expect(typed.length).toBeLessThan(code.length);
    expect(result).toMatch(/^INTERRUPTED by the navigator\. Their words: "why so many letters\?"\. The edit to a\.js was PARTLY applied and saved/);
    expect(result).toContain(`${typed.length} of ${code.length} characters`);
    expect(result).toContain(`<<<REMAINING\n${code.slice(typed.length)}\nREMAINING>>>`);
    expect(result).toContain('mode "append"');
    expect(t.ui.of("editor_rollback")).toEqual([]);
    expect(t.ui.of("editor_saved").at(-1)).toMatchObject({ path: "a.js", content: typed });
    expect(t.ui.of("speech_stop").length).toBeGreaterThan(0);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe(typed);
    expect(t.router.state).toBe("thinking");
  });

  it("finishing an interrupted edit with append yields the full code", async () => {
    const t = setup();
    const code = "line one\nline two\nline three\n".repeat(4);
    const p = t.host.typeCode({ path: "a.js", code, explanation: "" });
    await settle();
    await t.clock.advance(800);
    await settle();
    t.router.onUtterance("hmm");
    const result = await t.run(p);
    const remaining = /<<<REMAINING\n([\s\S]*)\nREMAINING>>>/.exec(result)?.[1] ?? "";
    await t.run(t.host.typeCode({ path: "a.js", code: remaining, explanation: "", mode: "append" }));
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe(code);
  });

  it("an interruption before anything was typed leaves the file untouched", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "ORIGINAL\n");
    const t = setup();
    const p = t.host.typeCode({ path: "a.js", code: "x".repeat(50), explanation: "" });
    await settle();
    t.router.onUtterance("wait");
    expect(await t.run(p)).toMatch(/The edit to a\.js was NOT applied/);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe("ORIGINAL\n");
  });

  it("an utterance queued while thinking cancels the tool before it starts", async () => {
    const t = setup();
    t.router.onUtterance("hold on");
    const result = await t.run(t.host.typeCode({ path: "a.js", code: "abc", explanation: "x" }));
    expect(result).toMatch(/^INTERRUPTED.*"hold on"/);
    expect(t.ui.of("editor_insert")).toEqual([]);
    await expect(fs.stat(path.join(ws, "a.js"))).rejects.toThrow();
  });

  it("rejects paths escaping the workspace", async () => {
    const t = setup();
    expect(await t.host.typeCode({ path: "../evil.js", code: "x", explanation: "" })).toMatch(/^ERROR: .*outside the workspace/);
  });

  it("Stop cancels with an ABORTED result", async () => {
    const t = setup();
    const p = t.host.typeCode({ path: "a.js", code: "y".repeat(100), explanation: "" });
    await settle();
    await t.clock.advance(500);
    t.host.cancelActive();
    expect(await t.run(p)).toMatch(/^ABORTED/);
  });
});

describe("ToolHost work files", () => {
  const work = (t: ReturnType<typeof setup>) => t.ui.of("work_files").map((m) => ({ editing: m.editing, unfinished: m.unfinished }));

  it("announces the file being typed, then clears it when saved", async () => {
    const t = setup({ speed: 40 });
    await t.run(t.host.typeCode({ path: "new.js", code: "abc", explanation: "" }));
    expect(work(t)).toEqual([
      { editing: "new.js", unfinished: [] },
      { editing: null, unfinished: [] },
    ]);
  });

  it("marks an interrupted edit unfinished until a later edit to that file completes", async () => {
    const t = setup();
    const p = t.host.typeCode({ path: "a.js", code: "x".repeat(200), explanation: "" });
    await settle();
    await t.clock.advance(800);
    await settle();
    t.router.onUtterance("wait");
    await t.run(p);
    expect(work(t).at(-1)).toEqual({ editing: null, unfinished: ["a.js"] });
    t.settings.speed = 0;
    await t.run(t.host.typeCode({ path: "b.js", code: "b", explanation: "" }));
    expect(work(t).at(-1)).toEqual({ editing: null, unfinished: ["a.js"] });
    await t.run(t.host.typeCode({ path: "a.js", code: "rest", explanation: "", mode: "append" }));
    expect(work(t).at(-1)).toEqual({ editing: null, unfinished: [] });
  });
});

describe("ToolHost.replaceCode", () => {
  it("announces the edit's target, then erases and retypes only what differs", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "let a = 1;\nlet b = 2;\n");
    const t = setup({ speed: 40 });
    const r = await t.run(t.host.replaceCode({ path: "a.js", find: "let b = 2;", replace: "const b = 3;", explanation: "Make b const." }));
    expect(r).toMatch(/^replaced 10 chars with 12 chars/);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe("let a = 1;\nconst b = 3;\n");
    expect(t.ui.of("edit_card")[0]?.card).toMatchObject({ path: "a.js", op: "replace", fromLine: 2, toLine: 2, target: { from: 11, to: 20 }, title: "Make b const", titled: false });
    // The common ";" is kept: 9 erased, 11 typed.
    expect(t.ui.of("editor_delete").reduce((s, m) => s + (m.to - m.from), 0)).toBe(9);
    expect(t.ui.of("editor_insert").map((m) => m.text).join("")).toBe("const b = 3");
  });

  it("keeps the lines a replacement doesn't change: only the new line is typed", async () => {
    const before = "function f(n) {\n  if (a) x();\n  else y();\n  return n;\n}\n";
    await fs.writeFile(path.join(ws, "a.js"), before);
    const t = setup({ speed: 40 });
    const find = "  if (a) x();\n  else y();\n  return n;\n";
    const replace = "  if (a) x();\n  else if (b) z();\n  else y();\n  return n;\n";
    await t.run(t.host.replaceCode({ path: "a.js", find, replace, explanation: "Handle b.", title: "Handle b" }));
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe(before.replace(find, replace));
    expect(t.ui.of("editor_delete")).toEqual([]);
    expect(t.ui.of("editor_insert").map((m) => m.text).join("")).toBe("  else if (b) z();\n");
    expect(t.ui.of("edit_card")[0]?.card).toMatchObject({ title: "Handle b", titled: true, added: 1, removed: 0, typeChars: 19, eraseChars: 0, fullChars: find.length + replace.length });
  });

  it("errors when find is missing or ambiguous", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "x\nx\n");
    const t = setup();
    expect(await t.host.replaceCode({ path: "a.js", find: "y", replace: "z", explanation: "" })).toMatch(/^ERROR: .*not found/);
    expect(await t.host.replaceCode({ path: "a.js", find: "x", replace: "z", explanation: "" })).toMatch(/^ERROR: .*2 times/);
    expect(await t.host.replaceCode({ path: "nope.js", find: "x", replace: "z", explanation: "" })).toMatch(/does not exist/);
  });

  it("interruption saves the partly applied replacement and says how to finish it", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "AAAA\nBBBB\nDDDD\n");
    const t = setup({ speed: 10 });
    const replace = "CCCCCCCCCCCCCCCCCCCC";
    const p = t.host.replaceCode({ path: "a.js", find: "BBBB", replace, explanation: "" });
    await settle();
    await t.clock.advance(1200);
    await settle();
    t.router.onUtterance("stop that");
    const result = await t.run(p);
    expect(result).toMatch(/^INTERRUPTED.*PARTLY applied and saved/);
    const region = /<<<PARTIAL\n([\s\S]*)\nPARTIAL>>>/.exec(result)?.[1] ?? "";
    const onDisk = await fs.readFile(path.join(ws, "a.js"), "utf8");
    expect(onDisk).toBe(`AAAA\n${region}\nDDDD\n`);
    expect(onDisk).not.toBe("AAAA\nBBBB\nDDDD\n");
    expect(result).toContain(`<<<REPLACE\n${replace}\nREPLACE>>>`);
    expect(t.ui.of("editor_rollback")).toEqual([]);
    // Following the instructions finishes the edit.
    expect(await t.run(t.host.replaceCode({ path: "a.js", find: region, replace, explanation: "" }))).toMatch(/^replaced/);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe(`AAAA\n${replace}\nDDDD\n`);
  });

  it("Stop still rolls a replacement back", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "AAAA\nBBBB\n");
    const t = setup({ speed: 10 });
    const p = t.host.replaceCode({ path: "a.js", find: "BBBB", replace: "C".repeat(60), explanation: "" });
    await settle();
    await t.clock.advance(2500);
    await settle();
    t.host.cancelActive();
    expect(await t.run(p)).toMatch(/^ABORTED/);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe("AAAA\nBBBB\n");
  });
});

describe("ToolHost serialization of parallel tool calls", () => {
  it("runs parallel calls one at a time in request order", async () => {
    const t = setup({ speed: 40 });
    const a = t.host.typeCode({ path: "a.js", code: "aaaaaaaaaa", explanation: "" });
    const b = t.host.typeCode({ path: "b.js", code: "bbbbbbbbbb", explanation: "" });
    const [ra, rb] = await t.run(Promise.all([a, b]));
    expect(ra).toBe("typed 10 chars into a.js");
    expect(rb).toBe("typed 10 chars into b.js");
    const paths = t.ui.messages.filter((m) => m.type === "editor_insert" || m.type === "editor_saved").map((m) => `${m.type}:${(m as { path: string }).path}`);
    const firstB = paths.findIndex((p) => p.endsWith("b.js"));
    expect(paths.slice(0, firstB).every((p) => p.endsWith("a.js"))).toBe(true);
    expect(paths[firstB - 1]).toBe("editor_saved:a.js");
  });

  it("skips calls that were requested before an interruption", async () => {
    const t = setup({ speed: 10 });
    const a = t.host.typeCode({ path: "a.js", code: "x".repeat(100), explanation: "" });
    const b = t.host.say({ text: "Next I'll write the tests." });
    await settle();
    await t.clock.advance(600);
    await settle();
    t.router.onUtterance("wait");
    const [ra, rb] = await t.run(Promise.all([a, b]));
    expect(ra).toMatch(/^INTERRUPTED/);
    expect(rb).toMatch(/^SKIPPED: .*"wait"/);
    expect(t.ui.of("tool_result").map((m) => m.tool)).toEqual(["type_code", "say"]);
    // A call made after the interruption runs normally.
    expect(await t.run(t.host.say({ text: "Sure." }))).toBe("said");
  });

  it("Stop aborts pending parallel calls too", async () => {
    const t = setup({ speed: 10 });
    const a = t.host.typeCode({ path: "a.js", code: "x".repeat(100), explanation: "" });
    const b = t.host.runCommand({ command: "echo should-not-run", explanation: "" });
    await settle();
    await t.clock.advance(300);
    t.host.cancelActive();
    const [ra, rb] = await t.run(Promise.all([a, b]));
    expect(ra).toMatch(/^ABORTED/);
    expect(rb).toMatch(/^ABORTED/);
    expect(t.ui.of("term_start")).toEqual([]);
  });
});

describe("ToolHost.say / askNavigator / runCommand", () => {
  it("say waits for the browser to report speech done", async () => {
    const t = setup({ muted: false });
    let result: string | undefined;
    void t.host.say({ text: "Hello navigator." }).then((r) => (result = r));
    await settle();
    const speak = t.ui.of("speak")[0]!;
    expect(speak.text).toBe("Hello navigator.");
    await t.clock.advance(1000);
    expect(result).toBeUndefined();
    t.speech.done(speak.id);
    await settle();
    expect(result).toBe("said");
  });

  it("say interrupted by the navigator stops speech and reports their words", async () => {
    const t = setup({ muted: false });
    const p = t.host.say({ text: "A long explanation." });
    await settle();
    t.router.onUtterance("quick question");
    expect(await t.run(p)).toMatch(/^INTERRUPTED by the navigator while you were speaking\. Their words: "quick question"/);
    expect(t.ui.of("speech_stop").length).toBeGreaterThan(0);
  });

  it("text-only say resolves after a reading-time delay", async () => {
    const t = setup({ muted: true });
    expect(await t.run(t.host.say({ text: "one two three" }))).toBe("said");
    expect(t.clock.now()).toBeGreaterThanOrEqual(400);
  });

  it("ask_navigator returns the next utterance as the answer", async () => {
    const t = setup();
    const p = t.host.askNavigator({ question: "Tabs or spaces?" });
    await t.clock.advance(2000);
    await settle();
    expect(t.router.state).toBe("asking");
    expect(t.ui.of("waiting_for_navigator")[0]?.question).toBe("Tabs or spaces?");
    expect(t.router.onUtterance("spaces")).toBe("answered");
    expect(await p).toBe('The navigator answered: "spaces"');
  });

  it("ask_navigator: barging in during the question counts as the answer", async () => {
    const t = setup();
    const p = t.host.askNavigator({ question: "Should I add tests for every edge case now?" });
    await settle();
    t.router.onUtterance("yes");
    expect(await t.run(p)).toBe('The navigator answered: "yes"');
  });

  it("run_command returns exit code and output", async () => {
    const t = setup({ speed: 0 });
    const r = await t.run(t.host.runCommand({ command: "echo hi && exit 3", explanation: "" }), 50, 400);
    expect(r).toMatch(/exit code 3/);
    expect(r).toMatch(/hi/);
    expect(t.ui.of("term_exit")[0]).toMatchObject({ code: 3, killed: false });
  });

  it("run_command interrupted kills the process", async () => {
    const t = setup({ speed: 0 });
    const p = t.host.runCommand({ command: "sleep 30", explanation: "" });
    for (let i = 0; i < 40 && t.ui.of("term_start").length === 0; i++) {
      await settle();
      await t.clock.advance(50);
    }
    await new Promise((r) => setTimeout(r, 100));
    t.router.onUtterance("too slow");
    const r = await t.run(p, 50, 400);
    expect(r).toMatch(/^INTERRUPTED.*"too slow".*was killed/);
    expect(t.ui.of("term_exit")[0]?.killed).toBe(true);
  });
});

describe("ToolHost: run_command can't change files", () => {
  it("refuses a file-writing command without running it", async () => {
    const t = setup({ speed: 0 });
    const r = await t.run(t.host.runCommand({ command: "touch notes.txt", explanation: "Making a file." }));
    expect(r).toMatch(/^REFUSED: `touch notes.txt` was NOT run because it uses touch/);
    expect(t.ui.of("term_start")).toEqual([]);
    await expect(fs.stat(path.join(ws, "notes.txt"))).rejects.toThrow();
    expect(t.ui.transcriptLog.some((e) => e.role === "warning" && e.text.includes("touch notes.txt"))).toBe(true);
  });

  it("files a command changed are steps (\"Changed by `<cmd>`\"), not a warning; the result names them", async () => {
    await fs.writeFile(path.join(ws, "a.txt"), "old\n");
    await fs.writeFile(path.join(ws, "gone.txt"), "bye\n");
    await fs.writeFile(path.join(ws, "writer.cjs"), "const fs = require('fs'); fs.writeFileSync('out.txt', 'x\\n'); fs.writeFileSync('a.txt', 'new\\n'); fs.unlinkSync('gone.txt');\n");
    const t = setup({ speed: 0 });
    const r = await t.run(t.host.runCommand({ command: "node writer.cjs", explanation: "" }), 50, 400);
    expect(r).not.toMatch(/WARNING/);
    expect(r).toContain("exit code 0.\nFiles it changed (shown to the navigator as steps): a.txt (modified), out.txt (added), gone.txt (deleted).");
    expect(t.ui.of("edit_card").map((c) => [c.card.path, c.card.title])).toEqual([
      ["a.txt", "Changed by `node writer.cjs`"],
      ["out.txt", "Changed by `node writer.cjs`"],
    ]);
    expect(t.ui.of("editor_open").map((o) => [o.path, o.content, o.original])).toEqual([
      ["a.txt", "old\n", "old\n"],
      ["out.txt", "", null],
    ]);
    expect(t.ui.of("editor_saved").map((s) => [s.path, s.content])).toEqual([
      ["a.txt", "new\n"],
      ["out.txt", "x\n"],
    ]);
    expect(t.ui.of("term_exit")[0]).toMatchObject({ changed: ["a.txt", "out.txt", "gone.txt"], shown: true });
    expect(t.ui.transcriptLog.some((e) => e.role === "warning")).toBe(false);
    expect(t.ui.transcriptLog.some((e) => e.role === "tool" && e.text === "Deleted by `node writer.cjs`: gone.txt")).toBe(true);
  });

  it("a file over 256 KB is only named; a file the timeline knows uses that as its before", async () => {
    const t = setup({ speed: 0, snapshotLimits: { totalBytes: 0 } });
    await t.run(t.host.typeCode({ path: "k.txt", code: "known\n", explanation: "" }));
    await fs.writeFile(path.join(ws, "writer.cjs"), "const fs = require('fs'); fs.writeFileSync('k.txt', 'changed\\n'); fs.writeFileSync('big.bin', 'y'.repeat(300 * 1024));\n");
    const r = await t.run(t.host.runCommand({ command: "node writer.cjs", explanation: "" }), 50, 400);
    expect(r).toContain("Files it changed (shown to the navigator as steps): big.bin (added, too big to show), k.txt (modified).");
    const cards = t.ui.of("edit_card").map((c) => [c.card.path, c.card.title]);
    expect(cards.at(-1)).toEqual(["k.txt", "Changed by `node writer.cjs`"]);
    expect(cards.some(([p]) => p === "big.bin")).toBe(false);
    expect(t.ui.of("editor_open").at(-1)).toMatchObject({ path: "k.txt", content: "known\n", original: "known\n" });
    expect(t.ui.of("editor_saved").at(-1)).toMatchObject({ path: "k.txt", content: "changed\n" });
  });

  it("a command that changes nothing has no warning", async () => {
    const t = setup({ speed: 0 });
    const r = await t.run(t.host.runCommand({ command: "echo ok", explanation: "" }), 50, 400);
    expect(r).not.toMatch(/WARNING/);
    expect(t.ui.of("term_exit")[0]?.changed).toEqual([]);
  });
});

describe("ToolHost: speech sentence by sentence", () => {
  it("marks each sentence's start and end and speaks them one at a time", async () => {
    const t = setup({ muted: false });
    let result: string | undefined;
    void t.host.say({ text: "First one. Second one." }).then((r) => (result = r));
    await settle();
    expect(t.ui.of("speak").map((m) => m.text)).toEqual(["First one."]);
    expect(t.ui.of("sentence_start").map((m) => m.text)).toEqual(["First one."]);
    t.speech.done(t.ui.of("speak")[0]!.id);
    await settle();
    expect(t.ui.of("sentence_end")).toHaveLength(1);
    expect(t.ui.of("speak").map((m) => m.text)).toEqual(["First one.", "Second one."]);
    t.speech.done(t.ui.of("speak")[1]!.id);
    await settle();
    expect(result).toBe("said");
    expect(t.ui.of("sentence_end")).toHaveLength(2);
  });

  it("muted, sentences still start and end (subtitles)", async () => {
    const t = setup({ muted: true });
    await t.run(t.host.say({ text: "The first one. The second one." }));
    expect(t.ui.of("sentence_start").map((m) => m.text)).toEqual(["The first one.", "The second one."]);
    expect(t.ui.of("speak")).toEqual([]);
  });
});

describe("ToolHost: the gate (the agent waits while the navigator is behind)", () => {
  it("a call requested while held does not start, write or return until released", async () => {
    const t = setup({ speed: 0 });
    t.gate.pause();
    let result: string | undefined;
    void t.host.typeCode({ path: "a.js", code: "abc", explanation: "" }).then((r) => (result = r));
    for (let i = 0; i < 20; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(t.ui.of("editor_open")).toEqual([]);
    expect(t.ui.of("tool_result")).toEqual([]);
    await expect(fs.stat(path.join(ws, "a.js"))).rejects.toThrow();
    expect(result).toBeUndefined();
    t.gate.resume();
    await t.run(new Promise<void>((r) => void (async () => { while (result === undefined) await settle(); r(); })()));
    expect(result).toBe("typed 3 chars into a.js");
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe("abc");
  });

  it("a finished step's result is handed back only at live", async () => {
    const t = setup({ muted: false });
    let result: string | undefined;
    void t.host.say({ text: "Hello." }).then((r) => (result = r));
    await settle();
    t.gate.pause();
    t.speech.done(t.ui.of("speak")[0]!.id);
    for (let i = 0; i < 10; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(result).toBeUndefined();
    expect(t.ui.of("tool_result")).toEqual([]);
    t.gate.resume();
    await settle();
    await t.clock.advance(10);
    await settle();
    expect(result).toBe("said");
    expect(t.ui.of("tool_result")).toHaveLength(1);
  });

  it("typing holds mid-edit while held", async () => {
    const t = setup({ speed: 20 });
    const p = t.host.typeCode({ path: "a.js", code: "x".repeat(100), explanation: "" });
    await settle();
    await t.clock.advance(1000);
    await settle();
    t.gate.pause();
    const held = t.ui.of("editor_insert").length;
    expect(held).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(t.ui.of("editor_insert").length).toBe(held);
    t.gate.resume();
    expect(await t.run(p)).toBe("typed 100 chars into a.js");
  });

  it("a running command holds a command token until it exits", async () => {
    const t = setup({ speed: 0 });
    const p = t.host.runCommand({ command: "sleep 0.3; echo done", explanation: "" });
    for (let i = 0; i < 40 && t.ui.of("term_start").length === 0; i++) {
      await settle();
      await t.clock.advance(50);
    }
    expect(t.gate.inFlight()).toContain("command");
    let drained = false;
    void t.gate.drained().then(() => (drained = true));
    await settle();
    expect(drained).toBe(false);
    expect(await t.run(p, 50, 400)).toMatch(/exit code 0/);
    expect(drained).toBe(true);
  });

  it("built-in reads are approved only at live, and denied after an interruption came while waiting", async () => {
    const t = setup();
    expect(await t.host.readGate()).toBe("approved");
    t.gate.pause();
    let answer: string | undefined;
    void t.host.readGate().then((a) => (answer = a));
    await settle();
    expect(answer).toBeUndefined();
    t.gate.resume();
    await settle();
    expect(answer).toBe("approved");
    t.gate.pause();
    answer = undefined;
    void t.host.readGate().then((a) => (answer = a));
    t.host.cancelActive();
    t.gate.resume();
    await settle();
    expect(answer).toBe("denied");
  });
});

describe("ToolHost: built-in reads finish at live", () => {
  it("an approved read holds a rewind until its result is handed back, and the handoff waits for live", async () => {
    const t = setup();
    expect(await t.host.readStart("r1")).toBe("approved");
    expect(t.gate.inFlight()).toContain("read");
    let drained = false;
    void t.gate.drained().then(() => (drained = true));
    t.gate.pause();
    let handedBack = false;
    void t.host.readEnd("r1").then(() => (handedBack = true));
    await settle();
    expect(drained).toBe(true);
    expect(handedBack).toBe(false);
    t.gate.resume();
    await settle();
    expect(handedBack).toBe(true);
  });

  it("a read asked for while held starts only at live; one an interruption overtook is denied", async () => {
    const t = setup();
    t.gate.pause();
    let answer: string | undefined;
    void t.host.readStart("r2").then((a) => (answer = a));
    await settle();
    expect(answer).toBeUndefined();
    t.gate.resume();
    await settle();
    expect(answer).toBe("approved");
    await t.host.readEnd("r2");
    t.gate.pause();
    answer = undefined;
    void t.host.readStart("r3").then((a) => (answer = a));
    t.host.cancelActive();
    t.gate.resume();
    await settle();
    expect(answer).toBe("denied");
    expect(t.gate.inFlight()).toEqual([]);
  });

  it("a read whose result never comes back can't hold rewinds forever", async () => {
    const t = setup();
    await t.host.readStart("lost");
    t.host.endReads();
    expect(t.gate.inFlight()).toEqual([]);
  });
});

describe("ToolHost: read permission after the pre-tool-use approval", () => {
  it("doesn't wait on the gate again (a pending rewind waits for that read)", async () => {
    const t = setup();
    await t.host.readStart("r1");
    t.gate.pause();
    let answer: string | undefined;
    void t.host.readPermission().then((a) => (answer = a));
    await settle();
    expect(answer).toBe("approved");
    t.host.endReads();
    answer = undefined;
    void t.host.readPermission().then((a) => (answer = a));
    await settle();
    expect(answer).toBeUndefined();
    t.gate.resume();
    await settle();
    expect(answer).toBe("approved");
  });
});

describe("ToolHost: overwriting a file types only the differences", () => {
  it("leaves unchanged lines alone and ends byte-identical", async () => {
    const before = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
    const code = "const a = 1;\nconst b = 20;\nconst c = 3;\nconst d = 4;\n";
    await fs.writeFile(path.join(ws, "a.js"), before);
    const t = setup({ speed: 40 });
    expect(await t.run(t.host.typeCode({ path: "a.js", code, explanation: "" }))).toBe(`typed ${code.length} chars into a.js`);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe(code);
    expect(t.ui.of("editor_open")[0]).toMatchObject({ content: before, original: before });
    expect(t.ui.of("editor_insert").map((m) => m.text).join("")).toBe("const d = 4;\n0");
    expect(t.ui.of("editor_delete")).toEqual([]);
    expect(t.ui.of("edit_card")[0]?.card).toMatchObject({ op: "overwrite", fromLine: 2, toLine: 4, added: 2, removed: 1 });
  });

  it("an interrupted overwrite is saved, and calling it again types only what is left", async () => {
    const before = "one\ntwo\nthree\nfour\n";
    const code = "ONE\ntwo\nthree\nFOUR!!!!!!!!!!!!!!!!!!!!\n";
    await fs.writeFile(path.join(ws, "a.js"), before);
    const t = setup({ speed: 10 });
    const p = t.host.typeCode({ path: "a.js", code, explanation: "" });
    await settle();
    await t.clock.advance(1500);
    await settle();
    t.router.onUtterance("hmm");
    const result = await t.run(p);
    expect(result).toMatch(/PARTLY applied and saved: 0 of 2 changes were made/);
    expect(result).toContain(`<<<FULL\n${code}\nFULL>>>`);
    const partial = await fs.readFile(path.join(ws, "a.js"), "utf8");
    expect(partial.startsWith("one\ntwo\nthree\n")).toBe(true);
    expect(partial).not.toBe(before);
    const t2inserts = t.ui.of("editor_insert").length;
    await t.run(t.host.typeCode({ path: "a.js", code, explanation: "" }));
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe(code);
    expect(t.ui.of("editor_insert").slice(t2inserts).map((m) => m.text).join("").length).toBeLessThan(code.length);
  });
});

describe("ToolHost: edit transitions", () => {
  const kinds = (t: ReturnType<typeof setup>) =>
    t.ui.messages.map((m) => m.type).filter((k) => ["file_switch", "editor_open", "edit_card", "sentence_start", "sentence_end", "edit_countdown", "edit_go", "editor_insert", "editor_saved"].includes(k));
  const dedupe = (xs: string[]) => xs.filter((x, i) => x !== xs[i - 1]);

  it("card, narration in full, countdown, then typing; another file gets the interstitial first", async () => {
    const t = setup({ speed: 40 });
    Object.assign(t.settings, { editPauseMs: 1000, narrateFirst: true });
    await t.run(t.host.typeCode({ path: "a.js", code: "a\n", explanation: "First I write the a constant here. Then I add a few more lines below it.", title: "Write a" }));
    expect(dedupe(kinds(t))).toEqual(["editor_open", "edit_card", "sentence_start", "sentence_end", "sentence_start", "sentence_end", "edit_countdown", "edit_go", "editor_insert", "editor_saved"]);
    expect(t.ui.of("edit_countdown")[0]!.ms).toBe(1000);
    expect(t.ui.of("edit_card")[0]!.card).toMatchObject({ title: "Write a", op: "create", fromLine: 0, why: "First I write the a constant here." });
    t.ui.messages = [];
    await t.run(t.host.typeCode({ path: "b.js", code: "b\n", explanation: "Now a small test so we can prove it works." }));
    expect(dedupe(kinds(t))[0]).toBe("file_switch");
    expect(t.ui.of("file_switch")[0]).toEqual({ type: "file_switch", from: "a.js", to: "b.js", newFile: true, why: "Now a small test so we can prove it works." });
    t.ui.messages = [];
    await t.run(t.host.typeCode({ path: "b.js", code: "bb\n", explanation: "" }));
    expect(t.ui.of("file_switch")).toEqual([]);
  });

  it("narration runs during typing when it doesn't come first, and no pause means no countdown", async () => {
    const t = setup({ speed: 40 });
    await t.run(t.host.typeCode({ path: "a.js", code: "abc", explanation: "Typing abc now." }));
    const k = dedupe(kinds(t));
    expect(k.indexOf("editor_insert")).toBeLessThan(k.indexOf("sentence_end"));
    expect(t.ui.of("edit_countdown")).toEqual([]);
  });

  it("the player's speed shrinks the beats and speeds up typing", async () => {
    const t = setup({ speed: 10 });
    Object.assign(t.settings, { editPauseMs: 1200, rate: 2 });
    await t.run(t.host.typeCode({ path: "a.js", code: "x".repeat(20), explanation: "" }));
    expect(t.ui.of("edit_countdown")[0]!.ms).toBe(600);
  });

  it("while held, no beat shows: the interstitial, the card, the countdown and the typing all wait for live", async () => {
    const t = setup({ speed: 40 });
    Object.assign(t.settings, { editPauseMs: 1000 });
    await t.run(t.host.typeCode({ path: "a.js", code: "a", explanation: "" }));
    t.ui.messages = [];
    let result: string | undefined;
    void t.host.typeCode({ path: "b.js", code: "bbb", explanation: "" }).then((r) => (result = r));
    // Held during the interstitial: no card follows.
    for (let i = 0; i < 4 && !t.ui.of("file_switch").length; i++) {
      await settle();
      await t.clock.advance(10);
    }
    expect(t.ui.of("file_switch")).toHaveLength(1);
    t.gate.pause();
    for (let i = 0; i < 40; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(t.ui.of("edit_card")).toEqual([]);
    t.gate.resume();
    // Held during the countdown: no "go", nothing typed.
    for (let i = 0; i < 40 && !t.ui.of("edit_countdown").length; i++) {
      await settle();
      await t.clock.advance(50);
    }
    expect(t.ui.of("edit_countdown")).toHaveLength(1);
    t.gate.pause();
    for (let i = 0; i < 40; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(t.ui.of("edit_go")).toEqual([]);
    expect(t.ui.of("editor_insert")).toEqual([]);
    await expect(fs.stat(path.join(ws, "b.js"))).rejects.toThrow();
    expect(result).toBeUndefined();
    t.gate.resume();
    await t.run(new Promise<void>((r) => void (async () => { while (result === undefined) await settle(); r(); })()));
    expect(result).toBe("typed 3 chars into b.js");
  });

  it("a later edit lingers on the previous one for half the pause, then shows its card and counts down the other half (the first edit: the whole pause on its card)", async () => {
    const t = setup({ speed: 0 });
    Object.assign(t.settings, { speed: 1000, editPauseMs: 2000 });
    await t.run(t.host.typeCode({ path: "a.js", code: "a\n", explanation: "" }));
    expect(t.ui.of("edit_countdown").map((m) => m.ms)).toEqual([2000]);
    t.ui.messages = [];
    const t0 = t.clock.now();
    const p = t.host.typeCode({ path: "a.js", code: "a\nb\n", explanation: "" });
    // The first half: nothing new shows (it lingers on what it just did).
    for (let i = 0; i < 9; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(t.ui.of("edit_card")).toEqual([]);
    await t.run(p);
    const cardAt = t.ui.messages.findIndex((m) => m.type === "edit_card");
    expect(cardAt).toBeGreaterThanOrEqual(0);
    expect(t.ui.of("edit_countdown").map((m) => m.ms)).toEqual([1000]);
    expect(t.clock.now() - t0).toBeGreaterThanOrEqual(2000);
  });

  it("the half linger is only right after an edit: a say (or a command, a question) in between resets it", async () => {
    const t = setup({ speed: 0 });
    Object.assign(t.settings, { speed: 1000, editPauseMs: 2000 });
    await t.run(t.host.typeCode({ path: "a.js", code: "a\n", explanation: "" }));
    await t.run(t.host.say({ text: "Done with that." }));
    t.ui.messages = [];
    await t.run(t.host.typeCode({ path: "a.js", code: "a\nb\n", explanation: "" }));
    expect(t.ui.of("edit_countdown").map((m) => m.ms)).toEqual([2000]);
  });

  it("another file: the interstitial during the first half, then the card and the other half", async () => {
    const t = setup({ speed: 0 });
    Object.assign(t.settings, { speed: 1000, editPauseMs: 2000 });
    await t.run(t.host.typeCode({ path: "a.js", code: "a\n", explanation: "" }));
    t.ui.messages = [];
    await t.run(t.host.typeCode({ path: "b.js", code: "b\n", explanation: "" }));
    const kinds = t.ui.messages.map((m) => m.type).filter((k) => ["file_switch", "edit_card", "edit_countdown"].includes(k));
    expect(kinds).toEqual(["file_switch", "edit_card", "edit_countdown"]);
    expect(t.ui.of("edit_countdown")[0]!.ms).toBe(1000);
  });

  it("between the changes of one edit: it lingers on a finished change, then moves to the next one and starts it at once", async () => {
    await fs.writeFile(path.join(ws, "m.js"), "one\nkeep\nkeep\nkeep\nkeep\ntwo\n");
    const t = setup({ speed: 0 });
    Object.assign(t.settings, { speed: 1000, editPauseMs: 0, changePauseMs: 1500, rate: 1 });
    const find = "one\nkeep\nkeep\nkeep\nkeep\ntwo\n";
    const t0 = t.clock.now();
    const out = await t.run(t.host.replaceCode({ path: "m.js", find, replace: "ONE\nkeep\nkeep\nkeep\nkeep\nTWO\n", explanation: "" }));
    expect(out).toMatch(/^replaced/);
    expect(await fs.readFile(path.join(ws, "m.js"), "utf8")).toBe("ONE\nkeep\nkeep\nkeep\nkeep\nTWO\n");
    // Two changes: one linger between them (at 1×: 1.5 s), and the editor moved to the second before it started.
    expect(t.clock.now() - t0).toBeGreaterThanOrEqual(1500);
    const seq = t.ui.messages.filter((m) => m.type === "editor_insert" || m.type === "editor_highlight").map((m) => m.type);
    const moved = seq.indexOf("editor_highlight");
    expect(moved).toBeGreaterThan(0);
    expect(seq.slice(moved + 1)).toContain("editor_insert");
    // At 2× the linger halves.
    await fs.writeFile(path.join(ws, "m.js"), find);
    Object.assign(t.settings, { rate: 2 });
    const t1 = t.clock.now();
    await t.run(t.host.replaceCode({ path: "m.js", find, replace: "ONE\nkeep\nkeep\nkeep\nkeep\nTWO\n", explanation: "" }));
    expect(t.clock.now() - t1).toBeLessThan(1500);
    expect(t.clock.now() - t1).toBeGreaterThanOrEqual(750);
  });

  it("an interruption during the narration leaves the file as it was", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "old\n");
    const t = setup({ speed: 40 });
    Object.assign(t.settings, { editPauseMs: 500, narrateFirst: true });
    const p = t.host.typeCode({ path: "a.js", code: "new\n", explanation: "A long explanation that takes a while to read out loud for sure." });
    await settle();
    await t.clock.advance(300);
    await settle();
    expect(t.ui.of("edit_card")).toHaveLength(1);
    t.router.onUtterance("wait");
    expect(await t.run(p)).toMatch(/NOT applied/);
    expect(t.ui.of("editor_insert")).toEqual([]);
    expect(t.ui.of("editor_rollback")).toHaveLength(1);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe("old\n");
  });
});

describe("ToolHost.reasoning", () => {
  it("shows the latest summary at live only", async () => {
    const t = setup();
    t.gate.pause();
    t.host.reasoning("**Planning**\n\nFirst idea");
    t.host.reasoning("Deciding how to cover the edge cases…");
    await settle();
    expect(t.ui.of("reasoning")).toEqual([]);
    t.gate.resume();
    await settle();
    expect(t.ui.of("reasoning")).toEqual([{ type: "reasoning", text: "Deciding how to cover the edge cases…" }]);
  });
});

describe("ToolHost: interruptions never cut a code point or a CRLF", () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  it("a partly typed emoji line is saved whole, and the retry completes it exactly", async () => {
    const t = setup({ speed: 10 });
    const code = "😀\r\n".repeat(30);
    const p = t.host.typeCode({ path: "e.txt", code, explanation: "" });
    await settle();
    await t.clock.advance(900);
    await settle();
    t.router.onUtterance("wait");
    const result = await t.run(p);
    const saved = await fs.readFile(path.join(ws, "e.txt"), "utf8");
    expect(saved).not.toMatch(/\uFFFD/);
    expect(code.startsWith(saved)).toBe(true);
    expect(saved.endsWith("\r")).toBe(false);
    const remaining = /<<<REMAINING\n([\s\S]*)\nREMAINING>>>/.exec(result)![1]!;
    expect(lone.test(remaining)).toBe(false);
    await t.run(t.host.typeCode({ path: "e.txt", code: remaining, explanation: "", mode: "append" }));
    expect(await fs.readFile(path.join(ws, "e.txt"), "utf8")).toBe(code);
  });

  it("a partly erased emoji run is saved whole, and the retry completes it exactly", async () => {
    const find = "😀😁\r\n".repeat(40);
    await fs.writeFile(path.join(ws, "e.txt"), `A\n${find}Z\n`);
    const t = setup({ speed: 10 });
    const p = t.host.replaceCode({ path: "e.txt", find, replace: "x\n", explanation: "" });
    // Interrupt once the erasing is under way (however slow the machine is).
    for (let i = 0; i < 200 && t.ui.of("editor_delete").length < 3; i++) {
      await settle();
      await t.clock.advance(50);
    }
    t.router.onUtterance("wait");
    const result = await t.run(p);
    const saved = await fs.readFile(path.join(ws, "e.txt"), "utf8");
    expect(saved).not.toMatch(/\uFFFD/);
    expect(saved).not.toMatch(/\r(?!\n)/);
    const region = /<<<PARTIAL\n([\s\S]*)\nPARTIAL>>>/.exec(result)![1]!;
    expect(lone.test(region)).toBe(false);
    await t.run(t.host.replaceCode({ path: "e.txt", find: region, replace: "x\n", explanation: "" }));
    expect(await fs.readFile(path.join(ws, "e.txt"), "utf8")).toBe("A\nx\nZ\n");
  });
});

describe("ToolHost: an edit too big to diff is applied in one step", () => {
  it("is never saved half-erased: an interruption leaves the old file or the whole new one", async () => {
    const before = "x\n".repeat(2100);
    const code = "y\n".repeat(2100);
    await fs.writeFile(path.join(ws, "big.txt"), before);
    const t = setup({ speed: 10 });
    const p = t.host.typeCode({ path: "big.txt", code, explanation: "" });
    await settle();
    await t.clock.advance(300);
    await settle();
    t.router.onUtterance("wait");
    await t.run(p);
    expect([before, code]).toContain(await fs.readFile(path.join(ws, "big.txt"), "utf8"));
    expect(t.ui.of("edit_card")[0]!.card).toMatchObject({ fromLine: 1, toLine: 2100 });
  });
});

describe("ToolHost: an edit that fails after its card ends it", () => {
  it("rolls the editor back (a terminal phase), so the card doesn't stay up", async () => {
    const t = setup({ speed: 10 });
    const p = t.host.typeCode({ path: "dir.js", code: "abcdefghij".repeat(5), explanation: "" });
    await settle();
    await t.clock.advance(200);
    // A folder takes its place while it's typed: the write fails after the card.
    await fs.mkdir(path.join(ws, "dir.js"));
    const result = await t.run(p);
    expect(result).toMatch(/^ERROR/);
    const kinds = t.ui.messages.map((m) => m.type);
    expect(kinds.indexOf("edit_card")).toBeGreaterThanOrEqual(0);
    expect(kinds.lastIndexOf("editor_rollback")).toBeGreaterThan(kinds.indexOf("edit_card"));
    expect(t.ui.of("work_files").at(-1)).toMatchObject({ editing: null });
  });
});

describe("ToolHost at 16×", () => {
  it("shrinks the beats to 1/16 and still types the file exactly", async () => {
    const t = setup({ speed: 80 });
    Object.assign(t.settings, { editPauseMs: 3000, rate: 16 });
    const code = "const x = 1;\n".repeat(50);
    expect(await t.run(t.host.typeCode({ path: "a.js", code, explanation: "Fast." }), 20)).toBe(`typed ${code.length} chars into a.js`);
    expect(t.ui.of("edit_countdown")[0]!.ms).toBe(188);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe(code);
  });
});

describe("ToolHost: taking the wheel", () => {
  it("is busy while a call is in flight; its end fires onStepEnd as the result is handed back", async () => {
    const t = setup();
    const ends: string[] = [];
    let host!: ToolHost;
    host = new ToolHost({ workspace: ws, clock: t.clock, gate: t.gate, router: t.router, speech: t.speech, ui: t.ui, settings: () => t.settings, rng: () => 0.5, onStepEnd: () => ends.push(`busy=${host.busy} results=${t.ui.of("tool_result").length}`) });
    const p = host.say({ text: "Hello there." });
    await settle();
    expect(host.busy).toBe(true);
    expect(await t.run(p)).toBe("said");
    expect(ends).toEqual(["busy=false results=1"]);
  });

  it("while the navigator drives (gate held at the step's end) the next call never runs; the hand back answers it NOT RUN", async () => {
    const t = setup({ speed: 0 });
    // A handover is pending for the first step only (as the room's wheel does).
    let pending = true;
    const host = new ToolHost({ workspace: ws, clock: t.clock, gate: t.gate, router: t.router, speech: t.speech, ui: t.ui, settings: () => t.settings, onStepEnd: () => pending && ((pending = false), t.gate.pause()) });
    expect(await t.run(host.say({ text: "First." }))).toBe("said");
    expect(t.gate.paused).toBe(true);
    let result: string | undefined;
    void host.typeCode({ path: "a.js", code: "agent code\n", explanation: "Typing." }).then((r) => (result = r));
    for (let i = 0; i < 20; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(host.waiting).toBe(1);
    expect(t.ui.of("editor_open")).toEqual([]);
    expect(t.ui.of("tool_result")).toHaveLength(1);
    expect(result).toBeUndefined();
    expect(host.handBack({ notRun: "NOT RUN: the navigator took the wheel and changed files. X", prompt: "The navigator drove and changed: X Continue." })).toBe("answered");
    t.gate.resume();
    await t.run(new Promise<void>((r) => void (async () => { while (result === undefined) await settle(); r(); })()));
    expect(result).toBe("NOT RUN: the navigator took the wheel and changed files. X");
    expect(t.ui.of("editor_open")).toEqual([]);
    await expect(fs.stat(path.join(ws, "a.js"))).rejects.toThrow();
    // Only that call: the next one runs.
    expect(await t.run(host.say({ text: "Next." }))).toBe("said");
  });

  it("with no call waiting, the notice waits for the next call (or the turn's end)", async () => {
    const t = setup();
    expect(t.host.handBack({ notRun: "NOT RUN: x", prompt: "The navigator drove and changed: x Continue." })).toBe("queued");
    expect(await t.run(t.host.say({ text: "Hi." }))).toBe("NOT RUN: x");
    expect(t.host.takeNotice()).toBeUndefined();
    t.host.handBack({ notRun: "NOT RUN: y", prompt: "The navigator drove and changed: y Continue." });
    expect(t.host.takeNotice()).toBe("The navigator drove and changed: y Continue.");
    expect(t.host.takeNotice()).toBeUndefined();
  });

  it("an approved built-in read makes the agent busy and isn't settled until its post-tool hook — not when its rewind hold times out (review #4)", async () => {
    const t = setup();
    const host = new ToolHost({ workspace: ws, clock: t.clock, gate: t.gate, router: t.router, speech: t.speech, ui: t.ui, settings: () => t.settings, readHoldMs: 10 });
    expect(await host.readStart("r1")).toBe("approved");
    expect(host.busy).toBe(true);
    let settled = false;
    void host.readsSettled().then(() => (settled = true));
    // The rewind hold times out (a rewind may go on), but the read hasn't reported back.
    await new Promise((r) => setTimeout(r, 40));
    expect(t.gate.busy).toBe(false);
    expect(settled).toBe(false);
    expect(host.busy).toBe(true);
    await host.readEnd("r1");
    await settle();
    expect(settled).toBe(true);
    expect(host.busy).toBe(false);
  });

  it("“Take it now” ends the current step early: the partial edit is saved and the result says the navigator took the wheel", async () => {
    const t = setup({ speed: 10 });
    const code = "abcdefghij".repeat(20);
    const p = t.host.typeCode({ path: "a.js", code, explanation: "" });
    await settle();
    await t.clock.advance(1000);
    await settle();
    expect(t.host.takeWheelNow()).toBe(true);
    const result = await t.run(p);
    expect(result).toMatch(/^INTERRUPTED: the navigator took the wheel\. The edit to a\.js was PARTLY applied and saved/);
    expect(result).not.toContain("Their words");
    const saved = await fs.readFile(path.join(ws, "a.js"), "utf8");
    expect(code.startsWith(saved) && saved.length > 0).toBe(true);
    expect(t.host.takeWheelNow()).toBe(false);
  });
});

describe("the agent's writes can't escape the workspace through a symbolic link", () => {
  async function outsideDir() {
    const dir = `${ws}-outside`;
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }
  afterEach(async () => {
    await fs.rm(`${ws}-outside`, { recursive: true, force: true });
  });

  it("type_code through a symlinked folder is refused with an ERROR; nothing is written outside", async () => {
    const outside = await outsideDir();
    await fs.symlink(outside, path.join(ws, "linked"));
    const t = setup();
    const result = await t.run(t.host.typeCode({ path: "linked/evil.js", code: "pwned\n", explanation: "" }));
    expect(result).toMatch(/^ERROR: .*symbolic link/);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("type_code and replace_code on a symlinked file are refused; its target is untouched", async () => {
    const outside = await outsideDir();
    await fs.writeFile(path.join(outside, "secret.txt"), "keep\n");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(ws, "secret.txt"));
    const t = setup();
    expect(await t.run(t.host.typeCode({ path: "secret.txt", code: "pwned\n", explanation: "" }))).toMatch(/^ERROR: .*symbolic link/);
    expect(await t.run(t.host.replaceCode({ path: "secret.txt", find: "keep", replace: "pwned", explanation: "" }))).toMatch(/^ERROR: .*symbolic link/);
    expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe("keep\n");
  });

  it("a folder swapped for a link while the agent types: the commit is refused", async () => {
    const outside = await outsideDir();
    await fs.mkdir(path.join(ws, "sub"));
    const t = setup({ speed: 10 });
    const p = t.host.typeCode({ path: "sub/x.js", code: "abcdefghij".repeat(5), explanation: "" });
    await settle();
    await t.clock.advance(200);
    await fs.rm(path.join(ws, "sub"), { recursive: true, force: true });
    await fs.symlink(outside, path.join(ws, "sub"));
    expect(await t.run(p)).toMatch(/^ERROR: /);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("a new file never replaces one that appeared while it was typed", async () => {
    const t = setup({ speed: 10 });
    const p = t.host.typeCode({ path: "n.js", code: "abcdefghij".repeat(5), explanation: "" });
    await settle();
    await t.clock.advance(200);
    await fs.writeFile(path.join(ws, "n.js"), "theirs\n");
    expect(await t.run(p)).toMatch(/changed on disk/);
    expect(await fs.readFile(path.join(ws, "n.js"), "utf8")).toBe("theirs\n");
  });
});

describe("ToolHost: what the agent waits on (the thinking card's activity)", () => {
  it("a command shows while it runs; an approved read shows until its post-tool hook", async () => {
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.runCommand({ command: "node -e 0", explanation: "" }))).toMatch(/exit code 0/);
    expect(t.ui.of("activity").map((m) => m.text)).toEqual(["Running `node -e 0`…", null]);
    expect(await t.host.readStart("r1", "Reading a.js…")).toBe("approved");
    expect(t.ui.of("activity").at(-1)).toEqual({ type: "activity", text: "Reading a.js…" });
    await t.host.readEnd("r1");
    expect(t.ui.of("activity").at(-1)).toEqual({ type: "activity", text: null });
    await t.host.readStart("r2");
    expect(t.ui.of("activity").at(-1)).toEqual({ type: "activity", text: "Waiting for a tool…" });
  });
});

describe("ToolHost: the reasoning summary is shown, not narrated", () => {
  it("no subtitles and no voice for it: the whole summary goes to the thinking card", async () => {
    const t = setup({ speed: 0, muted: false });
    const long = "**Plan**\n\nI will check the loop first. Then the edge cases. " + "More detail. ".repeat(40);
    t.host.reasoning(long);
    for (let i = 0; i < 20; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(t.ui.of("sentence_start")).toEqual([]);
    expect(t.ui.of("speak")).toEqual([]);
    const shown = t.ui.of("reasoning").at(-1)!.text;
    expect(shown.startsWith("Plan\nI will check the loop first. Then the edge cases.")).toBe(true);
    expect(shown.length).toBeGreaterThan(400);
  });
});

describe("ToolHost: git mv (run_command)", () => {
  it("is allowed; the move is a step on the timeline, not a warning", async () => {
    const { execSync } = await import("node:child_process");
    execSync("git init -q && git add -A 2>/dev/null; true", { cwd: ws });
    await fs.writeFile(path.join(ws, "old.js"), "x\n");
    execSync("git add old.js && git -c user.email=a@b -c user.name=n commit -qm init", { cwd: ws });
    const t = setup({ speed: 0 });
    const out = await t.run(t.host.runCommand({ command: "git mv old.js new.js", explanation: "" }));
    expect(out).toMatch(/exit code 0/);
    expect(out).not.toMatch(/WARNING/);
    expect(out).toMatch(/^Moved: old\.js → new\.js\.$/m);
    expect(await fs.readFile(path.join(ws, "new.js"), "utf8")).toBe("x\n");
    const steps = t.ui.of("tool_step");
    expect(steps).toEqual([
      expect.objectContaining({ phase: "start", tool: "git mv", label: "Renamed `old.js` → `new.js`" }),
      expect.objectContaining({ phase: "end", result: "Renamed `old.js` → `new.js`" }),
    ]);
    expect(t.ui.of("term_exit").at(-1)!.changed).toEqual([]);
  });
});

describe("ToolHost: several files moved by one command", () => {
  it("one step, \"Moved by `cmd`\", and a Moved: line per file", async () => {
    const { execSync } = await import("node:child_process");
    await fs.writeFile(path.join(ws, "a.js"), "a\n");
    await fs.writeFile(path.join(ws, "b.js"), "b\n");
    execSync("git init -q && git add -A && git -c user.email=a@b -c user.name=n commit -qm init", { cwd: ws });
    await fs.mkdir(path.join(ws, "lib"));
    const t = setup({ speed: 0 });
    const out = await t.run(t.host.runCommand({ command: "git mv a.js lib/a.js && git mv b.js lib/b.js", explanation: "" }));
    expect(out).toMatch(/^Moved: a\.js → lib\/a\.js\.$/m);
    expect(out).toMatch(/^Moved: b\.js → lib\/b\.js\.$/m);
    expect(t.ui.of("tool_step").filter((s) => s.phase === "start")).toEqual([expect.objectContaining({ tool: "git mv", label: "Moved by `git mv a.js lib/a.js && git mv b.js lib/b.js`" })]);
  });
});

describe("ToolHost: delete_file", () => {
  const exists = (p: string) => fs.stat(path.join(ws, p)).then(() => true, () => false);

  it("deletes a file as a step: shown first, a \"Deleted\" card, then removed from the editor", async () => {
    await fs.writeFile(path.join(ws, "old.js"), "gone soon\n");
    const t = setup({ speed: 0 });
    const r = await t.run(t.host.deleteFile({ path: "old.js", explanation: "We don't need it." }));
    expect(r).toBe("deleted old.js");
    expect(await exists("old.js")).toBe(false);
    expect(t.ui.of("editor_open").at(-1)).toMatchObject({ path: "old.js", content: "gone soon\n" });
    expect(t.ui.of("edit_card").at(-1)?.card).toMatchObject({ path: "old.js", op: "delete", title: "Deleted `old.js`", added: 0, removed: 1 });
    expect(t.ui.of("editor_removed")).toEqual([{ type: "editor_removed", path: "old.js" }]);
    expect(t.ui.transcriptLog.some((e) => e.role === "agent" && e.text === "We don't need it.")).toBe(true);
  });

  it("a folder: each file it held is a step", async () => {
    await fs.mkdir(path.join(ws, "lib/deep"), { recursive: true });
    await fs.writeFile(path.join(ws, "lib/a.js"), "a\n");
    await fs.writeFile(path.join(ws, "lib/deep/b.js"), "b\n");
    const t = setup({ speed: 0 });
    const r = await t.run(t.host.deleteFile({ path: "lib", explanation: "" }));
    expect(r).toBe("deleted directory lib (2 files)");
    expect(await exists("lib")).toBe(false);
    expect(t.ui.of("edit_card").map((c) => [c.card.path, c.card.title])).toEqual([
      ["lib/a.js", "Deleted `lib/a.js`"],
      ["lib/deep/b.js", "Deleted `lib/deep/b.js`"],
    ]);
    expect(t.ui.of("editor_removed").map((m) => m.path)).toEqual(["lib/a.js", "lib/deep/b.js"]);
  });

  it("dependency folders are deleted but not listed (the count is the total); a folder with nothing listed is one step", async () => {
    await fs.mkdir(path.join(ws, "app/node_modules/x"), { recursive: true });
    await fs.writeFile(path.join(ws, "app/node_modules/x/index.js"), "x\n");
    await fs.writeFile(path.join(ws, "app/main.js"), "m\n");
    await fs.mkdir(path.join(ws, "deps/node_modules/y"), { recursive: true });
    await fs.writeFile(path.join(ws, "deps/node_modules/y/a.js"), "y\n");
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.deleteFile({ path: "app", explanation: "" }))).toBe("deleted directory app (2 files)");
    expect(t.ui.of("edit_card").map((c) => c.card.path)).toEqual(["app/main.js"]);
    expect(await t.run(t.host.deleteFile({ path: "deps", explanation: "" }))).toBe("deleted directory deps (1 files)");
    expect(t.ui.of("edit_card").at(-1)?.card).toMatchObject({ path: "deps", title: "Deleted `deps`", op: "delete" });
    expect(t.ui.of("editor_removed").map((m) => m.path)).toEqual(["app/main.js", "deps"]);
    expect(await exists("app")).toBe(false);
    expect(await exists("deps")).toBe(false);
  });

  it("refuses what it may not delete: missing, outside, the root, .git, a symbolic link", async () => {
    const outside = `${ws}-outside`;
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, "keep.txt"), "keep\n");
    await fs.symlink(outside, path.join(ws, "linked"));
    await fs.symlink(path.join(outside, "keep.txt"), path.join(ws, "keep.txt"));
    await fs.mkdir(path.join(ws, ".git"));
    const t = setup({ speed: 0 });
    try {
      expect(await t.run(t.host.deleteFile({ path: "nope.js", explanation: "" }))).toBe("ERROR: nope.js does not exist.");
      expect(await t.run(t.host.deleteFile({ path: "../x", explanation: "" }))).toMatch(/^ERROR: .*outside the workspace/);
      expect(await t.run(t.host.deleteFile({ path: ".", explanation: "" }))).toMatch(/^ERROR: /);
      expect(await t.run(t.host.deleteFile({ path: ".git", explanation: "" }))).toMatch(/^ERROR: .*\.git/);
      expect(await t.run(t.host.deleteFile({ path: "linked/keep.txt", explanation: "" }))).toMatch(/^ERROR: .*symbolic link/);
      expect(await t.run(t.host.deleteFile({ path: "keep.txt", explanation: "" }))).toMatch(/^ERROR: .*symbolic link/);
      expect(await fs.readFile(path.join(outside, "keep.txt"), "utf8")).toBe("keep\n");
      expect(await exists(".git")).toBe(true);
      expect(t.ui.of("editor_removed")).toEqual([]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("waits while the navigator is held: nothing is deleted until live", async () => {
    await fs.writeFile(path.join(ws, "old.js"), "x\n");
    const t = setup({ speed: 0 });
    t.gate.pause();
    let result: string | undefined;
    void t.host.deleteFile({ path: "old.js", explanation: "" }).then((r) => (result = r));
    for (let i = 0; i < 20; i++) {
      await settle();
      await t.clock.advance(100);
    }
    expect(await exists("old.js")).toBe(true);
    expect(t.ui.of("editor_removed")).toEqual([]);
    expect(result).toBeUndefined();
    t.gate.resume();
    await t.run(new Promise<void>((r) => void (async () => { while (result === undefined) await settle(); r(); })()));
    expect(result).toBe("deleted old.js");
    expect(await exists("old.js")).toBe(false);
  });
});

describe("ToolHost: run_command's time limit is the navigator's setting", () => {
  it("a command past the limit is killed, and the result says the limit", async () => {
    const t = setup({ speed: 0 });
    t.settings.commandTimeoutSec = 1;
    const r = await t.run(t.host.runCommand({ command: "node -e \"setTimeout(() => {}, 10000)\"", explanation: "" }), 50, 2000);
    expect(r).toMatch(/TIMED OUT after 1 s \(the navigator's command time limit\) and was killed/);
  });
});

describe("ToolHost: show_file points the navigator at code", () => {
  const ten = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

  it("opens the file, outlines the lines (end clamped, start > end swapped), speaks; a step, no chapter, no change", async () => {
    await fs.writeFile(path.join(ws, "a.js"), ten);
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.showFile({ path: "a.js", start_line: 8, end_line: 3, explanation: "Look here." }))).toBe("showing a.js lines 3–8");
    expect(await t.run(t.host.showFile({ path: "a.js", start_line: 9, end_line: 99 }))).toBe("showing a.js lines 9–10");
    expect(await t.run(t.host.showFile({ path: "a.js", start_line: 4 }))).toBe("showing a.js lines 4–4");
    expect(await t.run(t.host.showFile({ path: "a.js" }))).toBe("showing a.js");
    expect(t.ui.of("editor_open")[0]).toMatchObject({ path: "a.js", content: ten });
    expect(t.ui.of("editor_show").map((m) => [m.path, m.fromLine, m.toLine])).toEqual([
      ["a.js", 3, 8],
      ["a.js", 9, 10],
      ["a.js", 4, 4],
      ["a.js", 1, 1],
    ]);
    expect(t.ui.of("edit_card")).toEqual([]);
    expect(t.ui.of("editor_saved")).toEqual([]);
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe(ten);
    expect(t.ui.of("tool_step").filter((s) => s.phase === "start").map((s) => [s.tool, s.label])).toEqual([
      ["show_file", "Showed `a.js` · lines 3–8"],
      ["show_file", "Showed `a.js` · lines 9–10"],
      ["show_file", "Showed `a.js` · line 4"],
      ["show_file", "Showed `a.js`"],
    ]);
    expect(t.ui.transcriptLog.some((e) => e.role === "agent" && e.text === "Look here.")).toBe(true);
  });

  it("a following say doesn't take the outline down (only the next editor step, edit, command, tool step or question does)", async () => {
    await fs.writeFile(path.join(ws, "a.js"), ten);
    const t = setup({ speed: 0 });
    await t.run(t.host.showFile({ path: "a.js", start_line: 2 }));
    await t.run(t.host.say({ text: "That's where they are." }));
    expect(t.ui.messages.filter((m) => (m.type as string) === "editor_unshow")).toEqual([]);
  });

  it("errors: no such file, a folder, outside the workspace — nothing shown", async () => {
    await fs.mkdir(path.join(ws, "dir"));
    const t = setup({ speed: 0 });
    expect(await t.run(t.host.showFile({ path: "nope.js" }))).toBe("ERROR: nope.js does not exist.");
    expect(await t.run(t.host.showFile({ path: "dir" }))).toBe("ERROR: dir is a folder, not a file.");
    expect(await t.run(t.host.showFile({ path: "../x.js" }))).toMatch(/^ERROR: .*outside the workspace/);
    expect(t.ui.of("editor_show")).toEqual([]);
  });

  it("interrupted while it explains: INTERRUPTED, like say", async () => {
    await fs.writeFile(path.join(ws, "a.js"), ten);
    const t = setup({ speed: 10, muted: true });
    const p = t.host.showFile({ path: "a.js", start_line: 2, explanation: "This loop is the interesting part, look at how it counts." });
    await t.clock.advance(50);
    await settle();
    expect(t.router.onUtterance("wait")).toBe("interrupted");
    expect(await t.run(p)).toMatch(/^INTERRUPTED by the navigator/);
  });
});
