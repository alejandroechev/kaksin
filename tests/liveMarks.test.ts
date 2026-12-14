import { describe, expect, it } from "vitest";
import { LiveMarks, MARKS_THROTTLE_MS } from "../src/client/liveMarks";
import { Player } from "../src/client/player";
import { ManualClock } from "./fakeClock";

function setup() {
  let now = 0;
  const timers: Array<{ at: number; fn: () => void }> = [];
  const marks = new LiveMarks({ now: () => now, schedule: (fn, ms) => timers.push({ at: now + ms, fn }) });
  const advance = (ms: number) => {
    now += ms;
    for (const t of timers.splice(0).filter((x) => (x.at <= now ? (x.fn(), false) : true))) timers.push(t);
  };
  return { marks, advance, timers, at: () => now };
}

describe("change marks while the driver types", () => {
  it("appear mid-edit for added and modified lines, against the live document", () => {
    const clock = new ManualClock();
    const p = new Player({ clock, hold: () => {}, utter: () => {}, liveVoice: { park() {}, unpark() {} }, replay: { speak() {}, cancel() {} }, onChange: () => {} });
    p.receive({ type: "status", status: "typing" });
    p.receive({ type: "editor_open", path: "a.js", content: "one\ntwo\nthree\n", original: "one\ntwo\nthree\n" });
    p.receive({ type: "editor_insert", path: "a.js", at: 7, text: "!" });
    p.receive({ type: "editor_insert", path: "a.js", at: 14, text: "\nfour" });
    const doc = p.view().doc!;
    expect(doc.content).toBe("one\ntwo!\nthree\nfour\n");
    const { marks } = setup();
    const r = marks.compute({ path: "a.js", baseline: p.history.baseline("a.js")!, current: doc.content, typing: true });
    expect(r.map((h) => [h.kind, h.start, h.end])).toEqual([
      ["mod", 2, 2],
      ["add", 4, 4],
    ]);
  });

  it("is throttled while typing (~200 ms), with a trailing recompute so the final state is always shown", () => {
    const s = setup();
    const changed: number[] = [];
    s.marks.onStale = () => changed.push(s.at());
    expect(s.marks.compute({ path: "a.js", baseline: "a\n", current: "a\nb", typing: true })).toHaveLength(1);
    s.advance(50);
    // Within the window: the previous marks stand, and a trailing recompute is scheduled.
    expect(s.marks.compute({ path: "a.js", baseline: "a\n", current: "a\nbc\nd", typing: true })).toHaveLength(1);
    expect(s.timers).toHaveLength(1);
    s.advance(MARKS_THROTTLE_MS);
    expect(changed).toHaveLength(1);
    expect(s.marks.compute({ path: "a.js", baseline: "a\n", current: "a\nbc\nd", typing: true }).map((h) => [h.kind, h.start])).toEqual([
      ["mod", 2],
      ["add", 3],
    ]);
  });

  it("is exact at once when not typing (a save), on another file or another baseline", () => {
    const s = setup();
    s.marks.compute({ path: "a.js", baseline: "a\n", current: "a\nb", typing: true });
    s.advance(10);
    expect(s.marks.compute({ path: "a.js", baseline: "a\n", current: "a\nb\nc\n", typing: false })[0]).toMatchObject({ start: 2, end: 3 });
    s.advance(10);
    expect(s.marks.compute({ path: "b.js", baseline: null, current: "x\n", typing: true })).toEqual([{ kind: "add", start: 1, end: 1, removed: [] }]);
    s.advance(10);
    expect(s.marks.compute({ path: "b.js", baseline: "x\n", current: "x\n", typing: true })).toEqual([]);
  });

  it("stays within budget: a 3,000-line file typed into, chunk by chunk", () => {
    const s = setup();
    const base = Array.from({ length: 3000 }, (_, i) => (i % 7 === 0 ? "}" : `const v${i} = ${i};`)).join("\n");
    let cur = base;
    const t0 = performance.now();
    let computed = 0;
    for (let i = 0; i < 200; i++) {
      cur = cur.slice(0, 40_000) + "x" + cur.slice(40_000);
      s.marks.onStale = () => computed++;
      s.marks.compute({ path: "a.js", baseline: base, current: cur, typing: true });
      s.advance(30);
    }
    s.advance(MARKS_THROTTLE_MS);
    const final = s.marks.compute({ path: "a.js", baseline: base, current: cur, typing: false });
    expect(final.length).toBe(1);
    // ~200 chunks at 30 ms: about 30 diffs, not 200; and well within a frame each on average.
    expect(performance.now() - t0).toBeLessThan(400);
  });
});

describe("change marks at 16×", () => {
  it("a 3,000-line file typed at 1,280 chars/s (a chunk every 30 ms) stays within budget", () => {
    let now = 0;
    const marks = new LiveMarks({ now: () => now, schedule: () => {} });
    const base = Array.from({ length: 3000 }, (_, i) => (i % 7 === 0 ? "}" : `const v${i} = ${i};`)).join("\n");
    let cur = base;
    const t0 = performance.now();
    for (let i = 0; i < 300; i++) {
      cur = `${cur.slice(0, 40_000)}${"const fast = 1;\n".repeat(2)}${cur.slice(40_000)}`;
      marks.compute({ path: "a.js", baseline: base, current: cur, typing: true });
      now += 30;
    }
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
