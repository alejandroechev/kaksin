import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Speaker } from "../src/client/tts";

/** A minimal window with a fake speechSynthesis (utterances end only when the test says so). */
function fakeWindow() {
  const spoken: Array<{ text: string; rate: number; onend?: () => void; onerror?: (e: unknown) => void }> = [];
  let cancels = 0;
  const synth = {
    speak: (u: { text: string; rate: number }) => spoken.push(u as never),
    cancel: () => cancels++,
    getVoices: () => [],
  };
  class Utterance {
    rate = 1;
    voice: unknown = null;
    lang = "en-US";
    onend?: () => void;
    onerror?: (e: unknown) => void;
    constructor(public text: string) {}
  }
  const w = globalThis as unknown as Record<string, unknown>;
  w.window = { speechSynthesis: synth, setTimeout: () => 0, clearTimeout: () => {} };
  w.SpeechSynthesisUtterance = Utterance;
  return { spoken, cancels: () => cancels };
}

let env: ReturnType<typeof fakeWindow>;
beforeEach(() => (env = fakeWindow()));
afterEach(() => {
  const w = globalThis as unknown as Record<string, unknown>;
  delete w.window;
  delete w.SpeechSynthesisUtterance;
});

describe("Speaker above 1.5×", () => {
  const make = () => {
    const done: string[] = [];
    const speaker = new Speaker({ onStart: () => {}, onDone: (id) => done.push(id), onSpeakingChange: () => {} });
    return { speaker, done };
  };

  it("crossing above 1.5× silences the sentence playing and those queued, and reports them done", () => {
    const { speaker, done } = make();
    speaker.speak("s1", "First sentence here. Second sentence here.");
    speaker.speak("s2", "Queued sentence.");
    expect(env.spoken.map((u) => u.text)).toEqual(["First sentence here."]);
    const before = env.cancels();
    speaker.setSpeed(2);
    expect(env.cancels()).toBeGreaterThan(before);
    expect(done).toEqual(["s1", "s2"]);
    expect(speaker.speaking).toBe(false);
  });

  it("a parked sentence doesn't come back on resume above 1.5×; one that arrives then is done at once", () => {
    const { speaker, done } = make();
    speaker.speak("s1", "A parked sentence.");
    speaker.park();
    speaker.setSpeed(3);
    speaker.unpark();
    expect(env.spoken.map((u) => u.text)).toEqual(["A parked sentence."]);
    expect(done).toEqual(["s1"]);
    speaker.speak("s2", "Arrives at 3x.");
    expect(done).toEqual(["s1", "s2"]);
    expect(env.spoken).toHaveLength(1);
  });

  it("at 1.5× it keeps speaking, faster", () => {
    const { speaker } = make();
    speaker.setSpeed(1.5);
    speaker.speak("s1", "Spoken faster.");
    expect(env.spoken[0]).toMatchObject({ text: "Spoken faster.", rate: 1.5 });
  });
});
