import { describe, expect, it } from "vitest";
import { MIN_TICK_MS, backspaceOut, charDelay, typeOut } from "../src/server/core/pacing";
import { PauseGate, gatedSleep } from "../src/server/core/clock";
import { InstantClock, ManualClock, flush } from "./fakeClock";

const fixed = () => 0.5; // jitter factor exactly 1.0

describe("charDelay", () => {
  it("uses 1000/cps with jitter around the base", () => {
    expect(charDelay("a", 20, fixed)).toBeCloseTo(50);
    expect(charDelay("a", 20, () => 0)).toBeCloseTo(37.5);
    expect(charDelay("a", 20, () => 0.999)).toBeCloseTo(62.5, 0);
  });
  it("pauses longer after newlines and punctuation", () => {
    const plain = charDelay("a", 20, fixed);
    expect(charDelay("\n", 20, fixed)).toBeCloseTo(plain + 200);
    expect(charDelay(";", 20, fixed)).toBeCloseTo(plain + 75);
    expect(charDelay("}", 20, fixed)).toBeGreaterThan(plain);
  });
});

describe("typeOut", () => {
  it("emits the whole text progressively, one char per tick at slow speeds", async () => {
    const clock = new InstantClock();
    const chunks: string[] = [];
    const n = await typeOut("abc", { speed: () => 10, clock, gate: new PauseGate(), rng: fixed, onChunk: (c) => chunks.push(c) });
    expect(n).toBe(3);
    expect(chunks).toEqual(["a", "b", "c"]);
    expect(clock.sleeps).toEqual([100, 100, 100]);
  });

  it("total time roughly matches the configured characters per second", async () => {
    const clock = new InstantClock();
    const text = "x".repeat(180);
    await typeOut(text, { speed: () => 18, clock, gate: new PauseGate(), rng: fixed, onChunk: () => {} });
    expect(clock.now()).toBeGreaterThan(9_500);
    expect(clock.now()).toBeLessThan(10_500);
  });

  it("batches fast typing into chunks no shorter than one tick", async () => {
    const clock = new InstantClock();
    const chunks: string[] = [];
    await typeOut("abcdefghijklmnopqrstuvwxyz", { speed: () => 200, clock, gate: new PauseGate(), rng: fixed, onChunk: (c) => chunks.push(c) });
    expect(chunks.join("")).toBe("abcdefghijklmnopqrstuvwxyz");
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.length).toBeLessThan(26);
    for (const d of clock.sleeps.slice(0, -1)) expect(d).toBeGreaterThanOrEqual(MIN_TICK_MS);
  });

  it("adds a punctuation/newline pause and breaks chunks at newlines", async () => {
    const clock = new InstantClock();
    const chunks: string[] = [];
    await typeOut("ab\ncd", { speed: () => 10, clock, gate: new PauseGate(), rng: fixed, onChunk: (c) => chunks.push(c) });
    expect(chunks).toEqual(["a", "b", "\n", "c", "d"]);
    expect(clock.sleeps[3]).toBe(500); // after newline: base + 4*base
  });

  it("instant mode (speed 0) emits everything at once", async () => {
    const clock = new InstantClock();
    const chunks: string[] = [];
    await typeOut("hello\nworld", { speed: () => 0, clock, gate: new PauseGate(), onChunk: (c) => chunks.push(c) });
    expect(chunks).toEqual(["hello\nworld"]);
    expect(clock.sleeps).toEqual([]);
  });

  it("stops when aborted and reports how much was typed", async () => {
    const clock = new ManualClock();
    const ac = new AbortController();
    const chunks: string[] = [];
    const p = typeOut("abcdef", { speed: () => 10, clock, gate: new PauseGate(), rng: fixed, signal: ac.signal, onChunk: (c) => chunks.push(c) });
    await clock.advance(250);
    expect(chunks.join("")).toBe("ab");
    ac.abort();
    expect(await p).toBe(2);
    expect(chunks.join("")).toBe("ab");
  });

  it("pause holds typing and resume continues", async () => {
    const clock = new ManualClock();
    const gate = new PauseGate();
    const chunks: string[] = [];
    const p = typeOut("abcd", { speed: () => 10, clock, gate, rng: fixed, onChunk: (c) => chunks.push(c) });
    await clock.advance(150);
    expect(chunks.join("")).toBe("a");
    gate.pause();
    await clock.advance(1000);
    expect(chunks.join("")).toBe("a"); // the in-flight char is held back while paused
    gate.resume();
    await clock.runAll();
    expect(await p).toBe(4);
    expect(chunks.join("")).toBe("abcd");
  });

  it("re-reads the speed on every chunk", async () => {
    const clock = new InstantClock();
    let speed = 10;
    await typeOut("abcd", {
      speed: () => speed,
      clock,
      gate: new PauseGate(),
      rng: fixed,
      onChunk: (c) => {
        if (c === "b") speed = 20;
      },
    });
    expect(clock.sleeps).toEqual([100, 100, 50, 50]);
  });
});

describe("backspaceOut", () => {
  it("deletes everything in several visible steps within the cap", async () => {
    const clock = new InstantClock();
    const deletions: number[] = [];
    const n = await backspaceOut(100, { speed: () => 18, clock, gate: new PauseGate(), onDelete: (k) => deletions.push(k), maxMs: 600 });
    expect(n).toBe(100);
    expect(deletions.reduce((a, b) => a + b, 0)).toBe(100);
    expect(deletions.length).toBeGreaterThan(5);
    expect(clock.now()).toBeLessThanOrEqual(700);
  });
  it("is a single step in instant mode", async () => {
    const deletions: number[] = [];
    await backspaceOut(40, { speed: () => 0, clock: new InstantClock(), gate: new PauseGate(), onDelete: (k) => deletions.push(k) });
    expect(deletions).toEqual([40]);
  });
});

describe("gatedSleep", () => {
  it("does not count paused time", async () => {
    const clock = new ManualClock();
    const gate = new PauseGate();
    let done = false;
    void gatedSleep(clock, gate, 500, undefined).then(() => (done = true));
    await clock.advance(200);
    gate.pause();
    await clock.advance(2000);
    expect(done).toBe(false);
    gate.resume();
    await clock.advance(400);
    await flush();
    expect(done).toBe(true);
  });
});

describe("whole code points and CRLF pairs", () => {
  const isSplit = (text: string, at: number) =>
    at > 0 && at < text.length && ((/[\uD800-\uDBFF]/.test(text[at - 1]!) && /[\uDC00-\uDFFF]/.test(text[at]!)) || (text[at - 1] === "\r" && text[at] === "\n"));

  it("typeOut never ends a chunk inside a surrogate pair or a CRLF", async () => {
    const text = "a😀b\r\nc😁\r\n😀";
    const ends: number[] = [];
    await typeOut(text, { speed: () => 10, clock: new InstantClock(), gate: new PauseGate(), rng: fixed, onChunk: (c, at) => ends.push(at + c.length) });
    expect(ends.at(-1)).toBe(text.length);
    for (const e of ends) expect(isSplit(text, e)).toBe(false);
  });

  it("an aborted typeOut stops on a boundary", async () => {
    const text = "😀".repeat(20);
    const clock = new ManualClock();
    const ac = new AbortController();
    let typed = "";
    const p = typeOut(text, { speed: () => 10, clock, gate: new PauseGate(), rng: fixed, signal: ac.signal, onChunk: (c) => (typed += c) });
    await clock.advance(350);
    ac.abort();
    const n = await p;
    expect(isSplit(text, n)).toBe(false);
    expect(typed).toBe(text.slice(0, n));
  });

  it("backspaceOut erases whole code points and CRLF pairs (given the text it erases)", async () => {
    const text = "x😀\r\ny😁\r\n😀\r\n";
    let remaining = text.length;
    const cuts: number[] = [];
    await backspaceOut(text.length, {
      text,
      speed: () => 10,
      clock: new InstantClock(),
      gate: new PauseGate(),
      maxMs: 100_000,
      onDelete: (n) => {
        remaining -= n;
        cuts.push(remaining);
      },
    });
    expect(remaining).toBe(0);
    for (const c of cuts) expect(isSplit(text, c)).toBe(false);
  });
});

describe("very high speeds (16× of 80 chars/s)", () => {
  it("typeOut batches into chunks of at least one tick, so the UI and server aren't flooded", async () => {
    const clock = new InstantClock();
    let chunks = 0;
    const text = "abcdefghij\n".repeat(200);
    await typeOut(text, { speed: () => 80 * 16, clock, gate: new PauseGate(), rng: fixed, onChunk: () => chunks++ });
    // At most one chunk per tick (~33/s), even at 1,280 chars/s.
    expect(clock.now() / chunks).toBeGreaterThanOrEqual(MIN_TICK_MS * 0.9);
    expect(chunks).toBeLessThan(text.length / 10);
  });

  it("backspaceOut steps no faster than every half tick", async () => {
    const clock = new InstantClock();
    let steps = 0;
    await backspaceOut(5000, { speed: () => 80 * 16, clock, gate: new PauseGate(), onDelete: () => steps++ });
    expect(Math.min(...clock.sleeps)).toBeGreaterThanOrEqual(MIN_TICK_MS / 2);
    expect(steps).toBeLessThanOrEqual(1200 / (MIN_TICK_MS / 2) + 1);
  });
});
