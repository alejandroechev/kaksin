import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Speaker } from "../src/client/tts";

/** A minimal window with a fake speechSynthesis (utterances end only when the test says so). */
function fakeWindow() {
  const spoken: Array<{ text: string; rate: number; voice: { name: string } | null; onend?: () => void; onerror?: (e: unknown) => void }> = [];
  let cancels = 0;
  /** Like Chrome: the voice list may arrive late ("voiceschanged"), with new objects on every call. */
  const voices = { names: [] as string[] };
  const listeners: Array<() => void> = [];
  const synth = {
    speak: (u: { text: string; rate: number }) => spoken.push(u as never),
    cancel: () => cancels++,
    getVoices: () => voices.names.map((name) => ({ name, voiceURI: name, lang: "en-US" })),
    addEventListener: (type: string, fn: () => void) => type === "voiceschanged" && listeners.push(fn),
    removeEventListener: (_t: string, fn: () => void) => listeners.splice(listeners.indexOf(fn), 1),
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
  w.window = { speechSynthesis: synth, setTimeout: (fn: () => void, ms: number) => (ms >= 1000 && ms < 1500 ? ((timers.push(fn), timers.length)) : 0), clearTimeout: () => {} };
  w.SpeechSynthesisUtterance = Utterance;
  return {
    spoken,
    cancels: () => cancels,
    loadVoices(names: string[]) {
      voices.names = names;
      for (const fn of [...listeners]) fn();
    },
  };
}

/** The voice-list wait's timeout (the only timer the tests fire by hand). */
let timers: Array<() => void> = [];
let env: ReturnType<typeof fakeWindow>;
beforeEach(() => {
  timers = [];
  env = fakeWindow();
});
afterEach(() => {
  const w = globalThis as unknown as Record<string, unknown>;
  delete w.window;
  delete w.SpeechSynthesisUtterance;
});

describe("Speaker away from 1×", () => {
  const make = () => {
    const done: string[] = [];
    const speaker = new Speaker({ onStart: () => {}, onDone: (id) => done.push(id), onSpeakingChange: () => {} });
    return { speaker, done };
  };

  it("crossing away from 1× silences the sentence playing and those queued, and reports them done", () => {
    const { speaker, done } = make();
    speaker.speak("s1", "First sentence here. Second sentence here.");
    speaker.speak("s2", "Queued sentence.");
    expect(env.spoken.map((u) => u.text)).toEqual(["First sentence here."]);
    const before = env.cancels();
    speaker.setSpeed(1.25);
    expect(env.cancels()).toBeGreaterThan(before);
    expect(done).toEqual(["s1", "s2"]);
    expect(speaker.speaking).toBe(false);
  });

  it("a parked sentence doesn't come back on resume away from 1×; one that arrives then is done at once", () => {
    const { speaker, done } = make();
    speaker.speak("s1", "A parked sentence.");
    speaker.park();
    speaker.setSpeed(0.75);
    speaker.unpark();
    expect(env.spoken.map((u) => u.text)).toEqual(["A parked sentence."]);
    expect(done).toEqual(["s1"]);
    speaker.speak("s2", "Arrives at 3x.");
    expect(done).toEqual(["s1", "s2"]);
    expect(env.spoken).toHaveLength(1);
  });

  it("at 1.5× (or 0.5×) nothing is spoken; at 1× it speaks at the chosen rate", () => {
    const { speaker, done } = make();
    speaker.setSpeed(1.5);
    speaker.speak("s1", "Not spoken.");
    speaker.setSpeed(0.5);
    speaker.speak("s2", "Not spoken either.");
    expect(env.spoken).toEqual([]);
    expect(done).toEqual(["s1", "s2"]);
    speaker.setSpeed(1);
    speaker.rate = 1.2;
    speaker.speak("s3", "Spoken.");
    expect(env.spoken[0]).toMatchObject({ text: "Spoken.", rate: 1.2 });
  });
});

describe("Speaker: every utterance uses the chosen voice", () => {
  const make = () => {
    const done: string[] = [];
    const speaker = new Speaker({ onStart: () => {}, onDone: (id) => done.push(id), onSpeakingChange: () => {} });
    return { speaker, done };
  };

  it("live, parked and resumed, and replayed after a rewind — resolved from the current voice list each time", () => {
    env.loadVoices(["Samantha", "Daniel"]);
    const { speaker } = make();
    speaker.setVoiceKey("Daniel");
    speaker.speak("s1", "Live sentence.");
    speaker.park();
    speaker.replay("A past sentence.");
    // The browser refreshed its voices (new objects): still Daniel, never a stale object.
    env.loadVoices(["Samantha", "Daniel"]);
    speaker.replay("Another past sentence.");
    speaker.unpark();
    expect(env.spoken.map((u) => [u.text, u.voice?.name ?? null])).toEqual([
      ["Live sentence.", "Daniel"],
      ["A past sentence.", "Daniel"],
      ["Another past sentence.", "Daniel"],
      ["Live sentence.", "Daniel"],
    ]);
  });

  it("before the voice list has loaded, the chosen voice is waited for (not the browser's default)", () => {
    const { speaker } = make();
    speaker.setVoiceKey("Daniel");
    speaker.speak("s1", "Early sentence.");
    expect(env.spoken).toEqual([]);
    env.loadVoices(["Samantha", "Daniel"]);
    expect(env.spoken.map((u) => [u.text, u.voice?.name])).toEqual([["Early sentence.", "Daniel"]]);
  });

  it("if the voices never come, it speaks anyway after a moment (the driver never hangs)", () => {
    const { speaker } = make();
    speaker.setVoiceKey("Daniel");
    speaker.speak("s1", "Early sentence.");
    expect(env.spoken).toEqual([]);
    for (const fn of timers) fn();
    expect(env.spoken.map((u) => u.text)).toEqual(["Early sentence."]);
  });

  it("a voice-lab sample in another voice doesn't change the agent's voice", () => {
    env.loadVoices(["Samantha", "Daniel"]);
    const { speaker } = make();
    speaker.setVoiceKey("Daniel");
    speaker.sample("Sample.", { name: "Samantha" } as SpeechSynthesisVoice, 1);
    speaker.speak("s1", "Agent again.");
    expect(env.spoken.map((u) => u.voice?.name)).toEqual(["Samantha", "Daniel"]);
  });
});
