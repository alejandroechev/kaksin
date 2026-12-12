import { describe, expect, it } from "vitest";
import { Player, type PlayerDeps } from "../src/client/player";
import type { ServerMessage } from "../src/shared/protocol";
import { ManualClock } from "./fakeClock";

function setup() {
  const clock = new ManualClock();
  const holds: Array<{ hold: boolean; rewind?: number }> = [];
  const utterances: Array<{ text: string; message: string; label: string }> = [];
  const order: string[] = [];
  const voice = { parked: false };
  const replayed: string[] = [];
  let replayCancels = 0;
  const deps: PlayerDeps = {
    clock,
    hold: (hold, rewind) => {
      holds.push(rewind === undefined ? { hold } : { hold, rewind });
      order.push(`hold:${hold}`);
    },
    utter: (text, message, label) => {
      utterances.push({ text, message, label });
      order.push("utter");
    },
    liveVoice: { park: () => (voice.parked = true), unpark: () => (voice.parked = false) },
    replay: { speak: (t) => replayed.push(t), cancel: () => replayCancels++ },
    onChange: () => {},
  };
  const p = new Player(deps);
  const feed = (...msgs: ServerMessage[]) => msgs.forEach((m) => p.receive(m));
  const at = (ms: number) => clock.advance(ms);
  const lastHold = () => holds.at(-1);
  return { clock, p, feed, at, holds, lastHold, utterances, order, voice, replayed, replayCancels: () => replayCancels };
}

/** A short pairing: a sentence, an edit typed in two chunks, a command. */
async function scripted() {
  const s = setup();
  s.feed({ type: "status", status: "thinking" });
  await s.at(100);
  s.feed({ type: "sentence_start", text: "Hi! I'll drive." });
  await s.at(1000);
  s.feed({ type: "sentence_end" });
  await s.at(500);
  s.feed({ type: "editor_open", path: "a.js", content: "", original: null });
  s.feed({ type: "sentence_start", text: "Writing a." });
  await s.at(500);
  s.feed({ type: "editor_insert", path: "a.js", at: 0, text: "const a" });
  await s.at(500);
  s.feed({ type: "editor_insert", path: "a.js", at: 7, text: " = 1;\n" });
  s.feed({ type: "sentence_end" });
  await s.at(200);
  s.feed({ type: "editor_saved", path: "a.js", content: "const a = 1;\n" });
  await s.at(500);
  s.feed({ type: "term_start", id: "t1", command: "node a.js" });
  s.feed({ type: "term_data", id: "t1", data: "ok\n" });
  await s.at(300);
  s.feed({ type: "term_exit", id: "t1", code: 0, timedOut: false, killed: false, changed: [] });
  await s.at(200);
  return s;
}

describe("Player: live", () => {
  it("shows the live document, the spoken sentence and the latest command", async () => {
    const s = await scripted();
    const v = s.p.view();
    expect(v.behind).toBe(false);
    expect(v.doc).toMatchObject({ path: "a.js", content: "const a = 1;\n" });
    expect(v.subtitle).toBeNull();
    expect(v.command).toMatchObject({ command: "node a.js", code: 0, done: true });
    expect(v.markers.map((m) => m.kind)).toEqual(["edit", "command"]);
    s.feed({ type: "sentence_start", text: "Now the tests." });
    expect(s.p.view().subtitle).toEqual({ role: "agent", text: "Now the tests." });
  });

  it("the live edge stands still while held or idle", async () => {
    const s = await scripted();
    const live = s.p.view().live;
    s.p.pause();
    await s.at(1000);
    expect(s.p.view().live).toBe(live);
    s.p.playPause();
    await s.at(1000);
    expect(s.p.view().live).toBe(live + 1000);
    s.feed({ type: "status", status: "idle" });
    await s.at(1000);
    expect(s.p.view().live).toBe(live + 1000);
  });
});

describe("Player: rewinding holds the driver", () => {
  it("a step back asks the server first; the playhead moves only once it's ready", async () => {
    const s = await scripted();
    s.p.step(-1);
    expect(s.lastHold()).toMatchObject({ hold: true, rewind: expect.any(Number) });
    const id = s.lastHold()!.rewind!;
    expect(s.p.view().behind).toBe(false);
    expect(s.voice.parked).toBe(true);
    s.feed({ type: "rewind_pending", id, kind: "write" });
    expect(s.p.view().pending).toBe("write");
    s.feed({ type: "rewind_ready", id });
    const v = s.p.view();
    expect(v.pending).toBeNull();
    expect(v.behind).toBe(true);
    expect(v.paused).toBe(true);
    expect(v.position).toBe(3600);
    expect(v.doc).toMatchObject({ path: "a.js", content: "const a = 1;\n" });
  });

  it("once behind, more steps are immediate and the hold stays on", async () => {
    const s = await scripted();
    s.p.step(-1);
    s.feed({ type: "rewind_ready", id: s.lastHold()!.rewind! });
    const n = s.holds.length;
    s.p.step(-1);
    s.p.step(-1);
    expect(s.holds.length).toBe(n);
    expect(s.p.view().doc?.content ?? "").toBe("");
    s.p.step(1);
    expect(s.p.view().behind).toBe(true);
  });

  it("going live cancels a pending rewind; a late ready is ignored", async () => {
    const s = await scripted();
    s.p.step(-1);
    const id = s.lastHold()!.rewind!;
    s.p.goLive();
    expect(s.lastHold()).toEqual({ hold: false });
    s.feed({ type: "rewind_ready", id });
    expect(s.p.view().behind).toBe(false);
  });

  it("Enter cancels a pending rewind: it never happens later", async () => {
    const s = await scripted();
    s.feed({ type: "status", status: "running" });
    s.p.step(-1);
    const id = s.lastHold()!.rewind!;
    s.feed({ type: "rewind_pending", id, kind: "command" });
    expect(s.p.view().pending).toBe("command");
    s.p.submit("stop that", { selections: [] });
    expect(s.order.slice(-2)).toEqual(["utter", "hold:false"]);
    s.feed({ type: "rewind_ready", id });
    expect(s.p.view()).toMatchObject({ behind: false, pending: null, paused: false });
  });

  it("playing at 1x from the past replays its sentences, catches up and releases the driver at live", async () => {
    const s = await scripted();
    s.p.seek(0);
    s.feed({ type: "rewind_ready", id: s.lastHold()!.rewind! });
    expect(s.p.view().position).toBe(0);
    s.p.playPause();
    await s.at(400);
    expect(s.p.view().behind).toBe(true);
    expect(s.replayed).toEqual(["Hi! I'll drive."]);
    await s.at(10_000);
    expect(s.p.view().behind).toBe(false);
    expect(s.lastHold()).toEqual({ hold: false });
    expect(s.voice.parked).toBe(false);
    expect(s.replayed).toEqual(["Hi! I'll drive.", "Writing a."]);
  });

  it("fast speeds and reverse show subtitles only; forward clamps at live and drops to 1x", async () => {
    const s = await scripted();
    s.p.cycleSpeed(1);
    expect(s.p.view().behind).toBe(false);
    s.p.cycleSpeed(-1);
    s.feed({ type: "rewind_ready", id: s.lastHold()!.rewind! });
    expect(s.p.view()).toMatchObject({ speed: 2, direction: -1, paused: false });
    await s.at(600);
    expect(s.p.view().behindMs).toBeGreaterThan(1000);
    s.p.cycleSpeed(1);
    expect(s.p.view()).toMatchObject({ speed: 2, direction: 1 });
    s.p.cycleSpeed(1);
    expect(s.p.view().speed).toBe(4);
    await s.at(5000);
    expect(s.p.view()).toMatchObject({ behind: false, speed: 1, direction: 1 });
    expect(s.replayed).toEqual([]);
  });
});

describe("Player: the ask box is the control", () => {
  it("the first keystroke pauses a working driver; clearing the box resumes", async () => {
    const s = await scripted();
    s.feed({ type: "status", status: "typing" });
    s.p.askInput("w");
    expect(s.lastHold()).toEqual({ hold: true });
    s.p.askInput("wh");
    expect(s.holds.filter((h) => h.hold).length).toBe(1);
    s.p.askInput("");
    expect(s.lastHold()).toEqual({ hold: false });
  });

  it("after a reconnect the hold is sent again (the server dropped it with the socket)", async () => {
    const s = await scripted();
    s.feed({ type: "status", status: "typing" });
    s.p.askInput("w");
    s.p.goLive();
    const n = s.holds.length;
    s.p.resync();
    expect(s.holds.length).toBe(n + 1);
    expect(s.lastHold()).toEqual({ hold: true });
    s.p.askInput("");
    s.p.resync();
    expect(s.lastHold()).toEqual({ hold: false });
  });

  it("typing doesn't pause an idle driver, or one waiting for my answer", async () => {
    const s = await scripted();
    s.feed({ type: "status", status: "idle" });
    s.p.askInput("hello");
    s.feed({ type: "status", status: "waiting" });
    s.p.askInput("hello there");
    expect(s.holds).toEqual([]);
  });

  it("Enter sends the words, then always resumes", async () => {
    const s = await scripted();
    s.feed({ type: "status", status: "typing" });
    s.p.askInput("why?");
    s.p.submit("why?", { selections: [] });
    expect(s.order.slice(-2)).toEqual(["utter", "hold:false"]);
    expect(s.utterances.at(-1)).toEqual({ text: "why?", message: "why?", label: "why?" });
    expect(s.p.view().subtitle).toEqual({ role: "navigator", text: "why?" });
  });

  it("sent while rewound, the message carries what I was viewing, and playback jumps to live", async () => {
    const s = await scripted();
    s.p.step(-2);
    s.feed({ type: "rewind_ready", id: s.lastHold()!.rewind! });
    const shown = s.p.view().doc!;
    s.p.submit("why this?", { selections: [], viewing: { path: shown.path, content: shown.content, startLine: 1, endLine: 1 } });
    const u = s.utterances.at(-1)!;
    expect(u.text).toBe("why this?");
    expect(u.message).toMatch(/^why this\?\n\n\[Navigator context\]\nThey were looking at a\.js, line 1, as it was 0:0\d ago \(it has changed since\)/);
    expect(u.message).toContain("<<<VIEWING a.js");
    expect(s.p.view().behind).toBe(false);
    expect(s.lastHold()).toEqual({ hold: false });
  });

  it("selections go with the message and are labelled in the transcript", async () => {
    const s = await scripted();
    const chip = s.p.chip("a.js", 1, 1, "const a = 1;", false);
    s.p.submit("rename it", { selections: [chip] });
    const u = s.utterances.at(-1)!;
    expect(u.label).toBe("rename it — with a.js:1");
    expect(u.message).toContain("<<<SELECTION a.js:1\nconst a = 1;\nSELECTION>>>");
  });
});

describe("Player: files at the playhead", () => {
  it("a file before its first edit did not exist; an untouched one has no history", async () => {
    const s = await scripted();
    s.p.seek(50);
    s.feed({ type: "rewind_ready", id: s.lastHold()!.rewind! });
    expect(s.p.versionAtPlayhead("a.js")).toEqual({ state: "absent" });
    expect(s.p.versionAtPlayhead("other.js")).toEqual({ state: "unknown" });
    s.p.goLive();
    expect(s.p.versionAtPlayhead("a.js")).toEqual({ state: "known", content: "const a = 1;\n" });
  });

  it("a chip made while rewound says how long ago", async () => {
    const s = await scripted();
    s.p.step(-1);
    s.feed({ type: "rewind_ready", id: s.lastHold()!.rewind! });
    expect(s.p.chip("a.js", 1, 1, "x", false).agoMs).toBeGreaterThan(0);
    expect(s.p.chip("b.js", 1, 1, "x", true).current).toBe(true);
  });
});
