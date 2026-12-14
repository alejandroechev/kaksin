import { describe, expect, it } from "vitest";
import { VoiceLab } from "../src/client/voiceLab";

function setup(opts: { supported?: boolean; starts?: boolean } = {}) {
  const holds: boolean[] = [];
  const ends: Array<() => void> = [];
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  let cancels = 0;
  const lab = new VoiceLab({
    supported: opts.supported ?? true,
    speak: (_text, _voice, _rate, onEnd) => {
      if (opts.starts === false) return false;
      ends.push(onEnd);
      return true;
    },
    cancel: () => cancels++,
    hold: (on) => holds.push(on),
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => ((t as { cleared: boolean }).cleared = true),
  });
  return { lab, holds, ends, timers, cancels: () => cancels };
}

describe("the voice lab's hold on the driver", () => {
  it("never holds for a blank sample, or without speech synthesis", () => {
    const s = setup();
    expect(s.lab.play("   ", undefined, 1)).toBe(false);
    expect(setup({ supported: false }).lab.play("Hi there.", undefined, 1)).toBe(false);
    expect(s.holds).toEqual([]);
  });

  it("releases at once when the sample doesn't start", () => {
    const s = setup({ starts: false });
    expect(s.lab.play("Hi there.", undefined, 1)).toBe(false);
    expect(s.holds).toEqual([true, false]);
  });

  it("holds while a sample plays and releases when it ends", () => {
    const s = setup();
    expect(s.lab.play("Hi there.", undefined, 1)).toBe(true);
    expect(s.holds).toEqual([true]);
    s.ends[0]!();
    expect(s.holds).toEqual([true, false]);
  });

  it("a second sample keeps the hold: the first one's end (cut off) doesn't release it", () => {
    const s = setup();
    s.lab.play("First sample.", undefined, 1);
    s.lab.play("Second sample.", undefined, 1);
    s.ends[0]!();
    expect(s.holds).toEqual([true]);
    s.ends[1]!();
    expect(s.holds).toEqual([true, false]);
  });

  it("Stop releases it; a watchdog releases a sample that never reports its end", () => {
    const s = setup();
    s.lab.play("Hi there.", undefined, 1);
    s.lab.stop();
    expect(s.cancels()).toBe(1);
    expect(s.holds).toEqual([true, false]);
    s.lab.play("A sample whose end never comes.", undefined, 1);
    const t = s.timers.at(-1)!;
    expect(t.ms).toBeGreaterThan(1000);
    t.fn();
    expect(s.holds).toEqual([true, false, true, false]);
    s.ends.at(-1)!();
    expect(s.holds).toEqual([true, false, true, false]);
  });
});
