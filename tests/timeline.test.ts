import { describe, expect, it } from "vitest";
import { Playback, Timeline, applyEditorEvent, formatClock, formatSpeed, nextChapter, restartTarget, stepSpeed } from "../src/shared/timeline";
import type { EditCard } from "../src/shared/protocol";
import { ManualClock } from "./fakeClock";
import { lineAuthors } from "../src/shared/changes";

function setup() {
  const clock = new ManualClock();
  const tl = new Timeline(clock);
  const at = async (ms: number) => clock.advance(ms - clock.now());
  return { clock, tl, at };
}

/** A short pairing: a sentence, an edit typed in two chunks with its explanation, a command. */
async function scripted() {
  const s = setup();
  const { tl, at } = s;
  await at(100);
  tl.record({ kind: "sentence", text: "Hi! I'll drive." });
  await at(900);
  tl.record({ kind: "sentence_end" });
  await at(1000);
  tl.record({ kind: "open", path: "a.js", content: "" });
  tl.record({ kind: "sentence", text: "Writing a." });
  await at(1200);
  tl.record({ kind: "insert", path: "a.js", at: 0, text: "const a" });
  await at(1400);
  tl.record({ kind: "insert", path: "a.js", at: 7, text: " = 1;\n" });
  await at(1500);
  tl.record({ kind: "sentence_end" });
  tl.record({ kind: "saved", path: "a.js", content: "const a = 1;\n" });
  await at(2000);
  tl.record({ kind: "navigator", text: "why one?" });
  await at(2500);
  tl.record({ kind: "sentence", text: "Because." });
  await at(2600);
  tl.record({ kind: "sentence_end" });
  await at(3000);
  tl.record({ kind: "command", id: "t1", command: "node a.js" });
  await at(3100);
  tl.record({ kind: "output", id: "t1", data: "ok\n" });
  await at(3200);
  tl.record({ kind: "exit", id: "t1", code: 0, timedOut: false, killed: false });
  await at(4000);
  return s;
}

describe("Timeline clock", () => {
  it("advances with the clock, and not while frozen", async () => {
    const { tl, at } = setup();
    await at(1000);
    expect(tl.now()).toBe(1000);
    tl.freeze();
    tl.freeze();
    await at(3000);
    expect(tl.now()).toBe(1000);
    tl.unfreeze();
    await at(3500);
    expect(tl.now()).toBe(1500);
    tl.unfreeze();
    expect(tl.now()).toBe(1500);
  });

  it("stamps each event with the timeline time", async () => {
    const { tl, at } = setup();
    await at(250);
    tl.freeze();
    await at(5000);
    expect(tl.record({ kind: "navigator", text: "hi" })).toBe(250);
    expect(tl.events).toEqual([{ t: 250, kind: "navigator", text: "hi" }]);
  });
});

describe("Timeline markers", () => {
  it("markers mark commands and the navigator's messages (edits are chapters)", async () => {
    const { tl } = await scripted();
    expect(tl.markers()).toEqual([
      { t: 2000, kind: "question", label: "why one?" },
      { t: 3200, kind: "command", label: "node a.js → exit 0" },
    ]);
  });
});

describe("Timeline files", () => {
  it("rebuilds the agent's file at any time from the edit snapshots", async () => {
    const { tl } = await scripted();
    expect(tl.docAt(50)).toBeNull();
    expect(tl.docAt(1000)).toEqual({ path: "a.js", content: "", caret: null, highlight: null });
    expect(tl.docAt(1300)).toEqual({ path: "a.js", content: "const a", caret: 7, highlight: null });
    expect(tl.docAt(1450)?.content).toBe("const a = 1;\n");
    expect(tl.docAt(1500)).toEqual({ path: "a.js", content: "const a = 1;\n", caret: null, highlight: null });
    expect(tl.docAt(3900)?.path).toBe("a.js");
  });

  it("rebuilds a named file, and follows deletes and highlights", async () => {
    const { tl, at } = setup();
    tl.record({ kind: "open", path: "b.js", content: "abcdef" });
    await at(10);
    tl.record({ kind: "highlight", path: "b.js", from: 1, to: 3 });
    await at(20);
    tl.record({ kind: "delete", path: "b.js", from: 2, to: 3 });
    await at(30);
    tl.record({ kind: "open", path: "c.js", content: "c" });
    await at(40);
    tl.record({ kind: "rollback", path: "b.js", content: "abcdef" });
    expect(tl.docAt(10)).toEqual({ path: "b.js", content: "abcdef", caret: null, highlight: { from: 1, to: 3 } });
    expect(tl.docAt(20)).toEqual({ path: "b.js", content: "abdef", caret: 2, highlight: null });
    expect(tl.docAt(30)?.path).toBe("c.js");
    expect(tl.fileAt("b.js", 30)).toBe("abdef");
    expect(tl.fileAt("b.js", 40)).toBe("abcdef");
    expect(tl.fileAt("b.js", 0)).toBe("abcdef");
    expect(tl.fileAt("zzz.js", 40)).toBeNull();
    expect(tl.hasFile("c.js")).toBe(true);
    expect(tl.hasFile("zzz.js")).toBe(false);
    expect(tl.paths()).toEqual(["b.js", "c.js"]);
  });
});

describe("Timeline subtitles and chips", () => {
  it("shows the agent's sentence while it is spoken", async () => {
    const { tl } = await scripted();
    expect(tl.subtitleAt(50)).toBeNull();
    expect(tl.subtitleAt(500)).toEqual({ role: "agent", text: "Hi! I'll drive." });
    expect(tl.subtitleAt(950)).toBeNull();
    expect(tl.subtitleAt(1100)).toEqual({ role: "agent", text: "Writing a." });
  });

  it("shows my message until the agent answers", async () => {
    const { tl } = await scripted();
    expect(tl.subtitleAt(2200)).toEqual({ role: "navigator", text: "why one?" });
    expect(tl.subtitleAt(2499)).toEqual({ role: "navigator", text: "why one?" });
    expect(tl.subtitleAt(2550)).toEqual({ role: "agent", text: "Because." });
  });

  it("keeps the agent's question up until I answer", async () => {
    const { tl, at } = setup();
    tl.record({ kind: "sentence", text: "Shall I?" });
    await at(500);
    tl.record({ kind: "sentence_end" });
    tl.record({ kind: "question", text: "Shall I?" });
    await at(9000);
    expect(tl.subtitleAt(8000)).toEqual({ role: "question", text: "Shall I?" });
    tl.record({ kind: "navigator", text: "yes" });
    expect(tl.subtitleAt(9000)).toEqual({ role: "navigator", text: "yes" });
    expect(tl.subtitleAt(8999)).toEqual({ role: "question", text: "Shall I?" });
  });

  it("shows the latest command as a chip, until the agent edits again", async () => {
    const { tl, at } = await scripted();
    expect(tl.commandAt(2999)).toBeNull();
    expect(tl.commandAt(3050)).toEqual({ id: "t1", command: "node a.js", output: "", code: null, done: false, timedOut: false, killed: false, changed: [], shown: false });
    expect(tl.commandAt(3900)).toEqual({ id: "t1", command: "node a.js", output: "ok\n", code: 0, done: true, timedOut: false, killed: false, changed: [], shown: false });
    tl.record({ kind: "open", path: "a.js", content: "x" });
    await at(4100);
    expect(tl.commandAt(4100)).toBeNull();
  });

  it("a command's chip names the files it changed anyway", async () => {
    const { tl, at } = await scripted();
    await at(4000);
    tl.record({ kind: "command", id: "t2", command: "node gen.js" });
    tl.record({ kind: "exit", id: "t2", code: 0, timedOut: false, killed: false, changed: ["out.txt"] });
    expect(tl.commandAt(4000)?.changed).toEqual(["out.txt"]);
  });

  it("lists the sentences that start in a span, for replaying speech", async () => {
    const { tl } = await scripted();
    expect(tl.sentencesIn(0, 1000).map((e) => e.text)).toEqual(["Hi! I'll drive.", "Writing a."]);
    expect(tl.sentencesIn(100, 2500).map((e) => e.text)).toEqual(["Writing a.", "Because."]);
  });
});

describe("Playback", () => {
  it("seeks, clamping into [0, live]", () => {
    const p = new Playback();
    p.seek(-5, 1000);
    expect(p.position(1000)).toBe(0);
    p.seek(400, 1000);
    expect([p.position(1000), p.behindMs(1000)]).toEqual([400, 600]);
    p.seek(1000, 1000);
    expect(p.behind).toBe(false);
    expect(p.behindMs(1000)).toBe(0);
  });

  it("plays forward at its speed and never passes live; the speed stays", () => {
    const p = new Playback();
    p.seek(1000, 10_000);
    p.speed = 4;
    expect(p.tick(500, 10_000)).toEqual({ from: 1000, to: 3000, reachedLive: false });
    expect(p.tick(5000, 10_000)).toEqual({ from: 3000, to: 10_000, reachedLive: true });
    expect([p.behind, p.speed]).toEqual([false, 4]);
    expect(p.tick(100, 10_000)).toEqual({ from: 10_000, to: 10_000, reachedLive: false });
    p.seek(100, 1000);
    p.speed = 0.5;
    expect(p.tick(400, 1000).to).toBe(300);
  });
});

describe("speeds", () => {
  it("steps through 0.5 · 0.75 · 1 · 1.25 · 1.5 · 2 · 3 · 4 · 6 · 8 · 12 · 16, clamped at the ends", () => {
    expect(stepSpeed(1, 1)).toBe(1.25);
    expect(stepSpeed(1, -1)).toBe(0.75);
    expect(stepSpeed(4, 1)).toBe(6);
    expect(stepSpeed(8, 1)).toBe(12);
    expect(stepSpeed(12, 1)).toBe(16);
    expect(stepSpeed(16, 1)).toBe(16);
    expect(stepSpeed(16, -1)).toBe(12);
    expect(stepSpeed(0.5, -1)).toBe(0.5);
    expect(stepSpeed(1.6, 1)).toBe(2);
    expect(stepSpeed(1.6, -1)).toBe(1.5);
    expect(stepSpeed(9, -1)).toBe(8);
    expect(stepSpeed(99, -1)).toBe(12);
  });

  it("formats them", () => {
    expect([0.5, 0.75, 1, 1.25, 4, 16].map(formatSpeed)).toEqual(["0.5×", "0.75×", "1×", "1.25×", "4×", "16×"]);
  });
});

const card = (path: string, title: string, over: Partial<EditCard> = {}): EditCard => ({
  path,
  title,
  titled: true,
  why: "",
  op: "replace",
  fromLine: 1,
  toLine: 1,
  target: null,
  added: 1,
  removed: 0,
  preview: [],
  typeChars: 1,
  eraseChars: 0,
  fullChars: 1,
  ...over,
});

describe("chapters", () => {
  async function edits() {
    const s = setup();
    const { tl, at } = s;
    await at(100);
    tl.record({ kind: "sentence", text: "Hi." });
    await at(1000);
    tl.record({ kind: "open", path: "a.js", content: "", original: null });
    tl.record({ kind: "card", card: card("a.js", "Start", { op: "create" }) });
    tl.record({ kind: "sentence", text: "Writing a." });
    await at(1500);
    tl.record({ kind: "sentence_end" });
    tl.record({ kind: "countdown", ms: 1000 });
    await at(2000);
    tl.record({ kind: "go" });
    tl.record({ kind: "insert", path: "a.js", at: 0, text: "a" });
    await at(2500);
    tl.record({ kind: "saved", path: "a.js", content: "a" });
    await at(3000);
    tl.record({ kind: "switch", from: "a.js", to: "b.js", newFile: true, why: "Now b." });
    await at(4000);
    tl.record({ kind: "open", path: "b.js", content: "", original: null });
    tl.record({ kind: "card", card: card("b.js", "Then b", { op: "create" }) });
    await at(4200);
    tl.record({ kind: "go" });
    tl.record({ kind: "insert", path: "b.js", at: 0, text: "b" });
    await at(5000);
    return s;
  }

  it("each card starts a chapter, numbered in order", async () => {
    const { tl } = await edits();
    expect(tl.chapters().map((c) => [c.n, c.t, c.card.title])).toEqual([
      [1, 1000, "Start"],
      [2, 4000, "Then b"],
    ]);
    expect([tl.chapterAt(500), tl.chapterAt(1000), tl.chapterAt(3999), tl.chapterAt(4500)]).toEqual([-1, 0, 0, 1]);
  });

  it("shows the interstitial, then the card with its countdown, until typing starts", async () => {
    const { tl } = await edits();
    expect(tl.overlayAt(900)).toBeNull();
    expect(tl.overlayAt(1200)).toMatchObject({ kind: "card", chapter: { n: 1 }, countdown: null });
    expect(tl.overlayAt(1750)).toMatchObject({ kind: "card", countdown: { elapsed: 250, ms: 1000 } });
    expect(tl.overlayAt(2000)).toBeNull();
    expect(tl.overlayAt(3500)).toEqual({ kind: "switch", from: "a.js", to: "b.js", newFile: true, why: "Now b." });
    expect(tl.overlayAt(4100)).toMatchObject({ kind: "card", chapter: { n: 2 } });
    expect(tl.overlayAt(4500)).toBeNull();
  });

  it("an interruption takes the card away", async () => {
    const { tl, at } = setup();
    tl.record({ kind: "open", path: "a.js", content: "" });
    tl.record({ kind: "card", card: card("a.js", "Start") });
    await at(100);
    tl.record({ kind: "navigator", text: "wait" });
    expect(tl.overlayAt(100)).toBeNull();
  });

  it("finds where “start of this edit” and “next edit” go", () => {
    const chapters = [{ t: 1000 }, { t: 4000 }, { t: 9000 }];
    expect(restartTarget(chapters, 5000, null, 0)).toBe(1);
    expect(restartTarget(chapters, 500, null, 0)).toBe(-1);
    // Pressed again within the window: the edit before; and again: the one before that.
    expect(restartTarget(chapters, 4000, { at: 0, index: 1 }, 1000)).toBe(0);
    expect(restartTarget(chapters, 1000, { at: 1000, index: 0 }, 2000)).toBe(-1);
    expect(restartTarget(chapters, 4000, { at: 0, index: 1 }, 1600)).toBe(1);
    expect(nextChapter(chapters, 1000)).toBe(1);
    expect(nextChapter(chapters, 500)).toBe(0);
    expect(nextChapter(chapters, 9000)).toBe(-1);
  });

  it("knows the last message before a time, and seeded baselines", async () => {
    const { tl } = await scripted();
    expect(tl.lastNavigatorAt(1999)).toBeNull();
    expect(tl.lastNavigatorAt(3000)).toBe(2000);
    tl.seedBaseline("z.js", "Z");
    tl.seedBaseline("a.js", "ignored: already known");
    expect([tl.baseline("z.js"), tl.baseline("a.js"), tl.baseline("q.js")]).toEqual(["Z", "", undefined]);
  });
});

describe("formatClock", () => {
  it("formats minutes and seconds", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(72_400)).toBe("1:12");
    expect(formatClock(3_725_000)).toBe("62:05");
    expect(formatClock(-5)).toBe("0:00");
  });
});

describe("edge cases", () => {
  it("a sentence and a message at the same time: the later event wins", () => {
    const { tl } = setup();
    tl.record({ kind: "navigator", text: "why?" });
    tl.record({ kind: "sentence", text: "Because." });
    expect(tl.subtitleAt(0)).toEqual({ role: "agent", text: "Because." });
    tl.record({ kind: "sentence_end" });
    tl.record({ kind: "navigator", text: "ok" });
    expect(tl.subtitleAt(0)).toEqual({ role: "navigator", text: "ok" });
  });

  it("knows a file's version before its first edit: absent, a known original, or no history", async () => {
    const { tl, at } = setup();
    await at(100);
    tl.record({ kind: "open", path: "new.js", content: "", original: null });
    tl.record({ kind: "open", path: "old.js", content: "", original: "OLD" });
    await at(200);
    tl.record({ kind: "insert", path: "old.js", at: 0, text: "x" });
    expect(tl.versionAt("new.js", 50)).toEqual({ state: "absent" });
    expect(tl.versionAt("old.js", 50)).toEqual({ state: "known", content: "OLD" });
    expect(tl.versionAt("old.js", 200)).toEqual({ state: "known", content: "x" });
    expect(tl.versionAt("new.js", 150)).toEqual({ state: "known", content: "" });
    expect(tl.versionAt("other.js", 150)).toEqual({ state: "unknown" });
    // An open without a recorded original (replace_code opens the file as it is) is its own baseline.
    tl.record({ kind: "open", path: "r.js", content: "R" });
    expect(tl.versionAt("r.js", 0)).toEqual({ state: "known", content: "R" });
  });
});

describe("baselines and the shared editor reducer", () => {
  it("a server-provided baseline survives the first local open after a reload (null too)", () => {
    const { tl } = setup();
    tl.seedBaseline("a.js", "BEFORE THE SESSION");
    tl.seedBaseline("new.js", null);
    tl.record({ kind: "open", path: "a.js", content: "edited already", original: "edited already" });
    tl.record({ kind: "open", path: "new.js", content: "x", original: "x" });
    expect(tl.baseline("a.js")).toBe("BEFORE THE SESSION");
    expect(tl.baseline("new.js")).toBeNull();
  });

  it("opening a file for an edit puts no caret at its end: the caret appears where the typing starts", () => {
    let doc = applyEditorEvent(null, { kind: "open", path: "a.js", content: "line 1\nline 2\nline 3\n" });
    expect(doc?.caret).toBeNull();
    doc = applyEditorEvent(doc, { kind: "insert", path: "a.js", at: 7, text: "x" });
    expect(doc?.caret).toBe(8);
  });

  it("live and replayed documents come from the same reducer", () => {
    let doc = applyEditorEvent(null, { kind: "open", path: "a.js", content: "abcdef" });
    doc = applyEditorEvent(doc, { kind: "highlight", path: "a.js", from: 1, to: 4 });
    doc = applyEditorEvent(doc, { kind: "delete", path: "a.js", from: 1, to: 4 });
    expect(doc).toEqual({ path: "a.js", content: "aef", caret: 1, highlight: null });
  });

  it("a rollback ends an edit's card (an interruption during the narration)", () => {
    const { tl } = setup();
    tl.record({ kind: "open", path: "a.js", content: "" });
    tl.record({ kind: "card", card: card("a.js", "Start") });
    tl.record({ kind: "sentence", text: "Narrating." });
    tl.record({ kind: "rollback", path: "a.js", content: "" });
    expect(tl.overlayAt(0)).toBeNull();
  });
});

describe("navigator chapters (the navigator at the wheel)", () => {
  it("one chapter per file per drive, updated as they save; its own author; the file follows the saves", async () => {
    const { tl, at } = setup();
    tl.record({ kind: "open", path: "a.js", content: "", original: null });
    tl.record({ kind: "card", card: card("a.js", "Agent writes a") });
    tl.record({ kind: "saved", path: "a.js", content: "one\ntwo\n" });
    await at(1000);
    tl.record({ kind: "nav", path: "a.js", content: "one\nTWO\n", original: "one\ntwo\n", created: false, drive: 1 });
    await at(1500);
    tl.record({ kind: "nav", path: "a.js", content: "one\nTWO\nthree\n", original: "one\ntwo\n", created: false, drive: 1 });
    tl.record({ kind: "nav", path: "notes.md", content: "hi\n", original: null, created: true, drive: 1 });
    await at(3000);
    tl.record({ kind: "nav", path: "a.js", content: "ONE\nTWO\nthree\n", original: "one\nTWO\nthree\n", created: false, drive: 2 });
    const ch = tl.chapters();
    expect(ch.map((c) => [c.n, c.t, c.author, c.card.path, c.card.title])).toEqual([
      [1, 0, "agent", "a.js", "Agent writes a"],
      [2, 1000, "navigator", "a.js", "You edited a.js"],
      [3, 1500, "navigator", "notes.md", "You created notes.md"],
      [4, 3000, "navigator", "a.js", "You edited a.js"],
    ]);
    expect(ch[1]!.card).toMatchObject({ added: 2, removed: 1, op: "overwrite", fromLine: 2, toLine: 3 });
    expect(ch[2]!.card).toMatchObject({ added: 1, removed: 0, op: "create" });
    expect(tl.docAt(1600, "a.js")?.content).toBe("one\nTWO\nthree\n");
    expect(tl.baseline("notes.md")).toBeNull();
    expect(tl.overlayAt(1600)).toBeNull();
  });

  it("after a reload, the navigator's pre-drive original bounds what's theirs: agent edits missing from history stay the agent's (review #12)", async () => {
    const { tl, at } = setup();
    // The page reloaded after the agent edited a.js: it only knows the session's baseline.
    tl.seedBaseline("a.js", "base\n");
    await at(100);
    tl.record({ kind: "nav", path: "a.js", content: "base\nagent\nyou\n", original: "base\nagent\n", created: false, drive: 1 });
    await at(200);
    tl.record({ kind: "nav", path: "a.js", content: "base\nagent\nyou\nmore\n", original: "base\nagent\n", created: false, drive: 1 });
    expect(tl.versions("a.js", 300)).toEqual([
      { content: "base\n", author: null },
      { content: "base\nagent\n", author: "agent" },
      { content: "base\nagent\nyou\n", author: "navigator" },
      { content: "base\nagent\nyou\nmore\n", author: "navigator" },
    ]);
    expect(lineAuthors(tl.versions("a.js", 300), "base\nagent\nyou\nmore\n", null).slice(0, 4)).toEqual([null, "agent", "navigator", "navigator"]);
  });

  it("knows each version of a file and who wrote it", async () => {
    const { tl, at } = setup();
    tl.record({ kind: "open", path: "a.js", content: "", original: "base\n" });
    tl.record({ kind: "saved", path: "a.js", content: "base\nagent\n" });
    await at(100);
    tl.record({ kind: "nav", path: "a.js", content: "base\nagent\nyou\n", original: "base\nagent\n", created: false, drive: 1 });
    expect(tl.versions("a.js", 100)).toEqual([
      { content: "base\n", author: null },
      { content: "base\nagent\n", author: "agent" },
      { content: "base\nagent\nyou\n", author: "navigator" },
    ]);
    expect(tl.versions("a.js", 50)).toHaveLength(2);
  });
});

describe("Timeline: a deleted file", () => {
  it("is known before its deletion and absent after it", async () => {
    const { tl, at } = setup();
    await at(100);
    tl.record({ kind: "open", path: "a.js", content: "x\n" });
    await at(200);
    tl.record({ kind: "removed", path: "a.js" });
    expect(tl.versionAt("a.js", 150)).toEqual({ state: "known", content: "x\n" });
    expect(tl.versionAt("a.js", 250)).toEqual({ state: "absent" });
    expect(tl.fileAt("a.js", 250)).toBeNull();
    expect(tl.docAt(250)).toMatchObject({ path: "a.js", deleted: true, content: "" });
    expect(tl.versions("a.js", 250).at(-1)).toEqual({ content: null, author: "agent" });
    expect(applyEditorEvent({ path: "a.js", content: "x\n", caret: null, highlight: null }, { kind: "removed", path: "a.js" })).toMatchObject({ deleted: true });
  });
});

describe("Timeline: show_file's outline", () => {
  it("stays through speech, my messages, command output and a tool's end; ends at the next editor step, edit, command, tool step or question", async () => {
    const { tl, at } = setup();
    const shown = { path: "a.js", fromLine: 2, toLine: 4 };
    await at(100);
    tl.record({ kind: "open", path: "a.js", content: "x\n" });
    tl.record({ kind: "show", ...shown });
    await at(200);
    tl.record({ kind: "sentence", text: "Look." });
    tl.record({ kind: "sentence_end" });
    tl.record({ kind: "sentence", text: "That's where they are." });
    tl.record({ kind: "navigator", text: "ok" });
    tl.record({ kind: "output", id: "t0", data: "x" });
    tl.record({ kind: "exit", id: "t0", code: 0, timedOut: false, killed: false });
    tl.record({ kind: "tool_end", id: "w0", result: "done" });
    expect(tl.showAt(50)).toBeNull();
    expect(tl.showAt(150)).toEqual(shown);
    expect(tl.showAt(250)).toEqual(shown);
    const ends: Array<Parameters<typeof tl.record>[0]> = [
      { kind: "insert", path: "a.js", at: 0, text: "y" },
      { kind: "card", card: { path: "a.js" } as never },
      { kind: "command", id: "t1", command: "ls" },
      { kind: "tool", id: "w1", tool: "web_search", label: "Searching…", args: "{}" },
      { kind: "question", text: "Which one?" },
      { kind: "open", path: "b.js", content: "" },
    ];
    let t = 300;
    for (const end of ends) {
      await at(t);
      tl.record({ kind: "show", ...shown });
      await at(t + 50);
      tl.record(end);
      expect(tl.showAt(t + 25)).toEqual(shown);
      expect(tl.showAt(t + 75)).toBeNull();
      t += 100;
    }
    expect(tl.chapters().filter((c) => c.author === "agent")).toHaveLength(1);
  });
});

describe("Timeline: Sketch boards", () => {
  it("rebuilds a sketch at any moment from its scenes and the labels typed since, with what the view follows", async () => {
    const { emptyScene, serializeScene, shapeElement, boundText, parseScene } = await import("../src/shared/sketch");
    const clock = new ManualClock();
    const tl = new Timeline(clock);
    const box = shapeElement("rectangle", "a", 0, 0, 100, 50, { boundElements: [{ id: "a-label", type: "text" }] });
    const empty = serializeScene(emptyScene());
    tl.record({ kind: "open", path: "board:s", content: empty });
    await clock.advance(100);
    const s1 = serializeScene({ ...emptyScene(), elements: [box, { ...boundText(box, "a-label", ""), text: "" }] });
    tl.record({ kind: "scene", path: "board:s", content: s1, focus: ["a"] });
    await clock.advance(100);
    tl.record({ kind: "label", path: "board:s", id: "a-label", text: "Lo" });
    await clock.advance(100);
    tl.record({ kind: "label", path: "board:s", id: "a-label", text: "Login" });
    const at = (t: number) => tl.docAt(t, "board:s")!;
    expect(parseScene(at(50).content).elements).toEqual([]);
    expect(at(150).focus).toEqual(["a"]);
    expect(parseScene(at(250).content).elements.find((e) => e.id === "a-label")!.text).toBe("Lo");
    expect(parseScene(at(350).content).elements.find((e) => e.id === "a-label")!.text).toBe("Login");
    expect(at(350).focus).toEqual(["a"]);
  });
});

describe("Timeline: show_board's outline", () => {
  it("lasts through speech and ends at the agent's next editor step, like show_file's", async () => {
    const clock = new ManualClock();
    const tl = new Timeline(clock);
    tl.record({ kind: "point", path: "board:s", ids: ["a", "b"] });
    await clock.advance(10);
    tl.record({ kind: "sentence", text: "Here." });
    await clock.advance(10);
    expect(tl.pointAt(tl.now())).toEqual({ path: "board:s", ids: ["a", "b"] });
    tl.record({ kind: "scene", path: "board:s", content: "{}" });
    await clock.advance(10);
    expect(tl.pointAt(tl.now())).toBeNull();
    expect(tl.pointAt(15)).toEqual({ path: "board:s", ids: ["a", "b"] });
  });
});

describe("review r1 f10: a board's type is part of its history", () => {
  it("remembers each board path's type from its frames (a renamed or deleted board replays as what it was)", () => {
    const clock = new ManualClock();
    const tl = new Timeline(clock);
    tl.record({ kind: "open", path: "board:old", content: "{}", boardType: "sketch" });
    tl.record({ kind: "open", path: "board:plan", content: "", boardType: "notes" });
    tl.record({ kind: "scene", path: "board:s", content: "{}" });
    expect(tl.boardType("board:old")).toBe("sketch");
    expect(tl.boardType("board:plan")).toBe("notes");
    expect(tl.boardType("board:s")).toBe("sketch");
    expect(tl.boardType("board:never")).toBeUndefined();
  });
});

describe("review r2 f6: a board's type at the playhead", () => {
  it("a name reused for another type replays as what it was at each moment", async () => {
    const clock = new ManualClock();
    const tl = new Timeline(clock);
    tl.record({ kind: "scene", path: "board:x", content: "{}" });
    await clock.advance(100);
    tl.record({ kind: "open", path: "board:x", content: "# note", boardType: "notes" });
    expect(tl.boardTypeAt("board:x", 50)).toBe("sketch");
    expect(tl.boardTypeAt("board:x", 150)).toBe("notes");
    expect(tl.boardTypeAt("board:never", 150)).toBeUndefined();
  });
});
