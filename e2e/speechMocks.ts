/**
 * Browser-side fakes for the Web Speech API, injected with page.addInitScript.
 * - SpeechRecognition: driven from tests via window.__speech.say(text)
 * - speechSynthesis: "speaks" each utterance for a short time, then fires end
 */
export function installSpeechMocks(opts: { msPerChar?: number; removeRecognition?: boolean; voices?: Array<{ name: string; lang: string; voiceURI?: string; localService?: boolean }> } = {}): void {
  type Res = { isFinal: boolean; 0: { transcript: string }; length: number };
  type Utt = { text: string; rate: number; voice: unknown; lang: string; onstart?: (e: unknown) => void; onend?: (e: unknown) => void; onerror?: (e: unknown) => void };
  const msPerChar = opts.msPerChar ?? 8;

  class FakeRecognition {
    continuous = false;
    interimResults = false;
    lang = "en-US";
    onresult: ((e: { resultIndex: number; results: Res[] }) => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((e: { error: string }) => void) | null = null;
    _results: Res[] = [];
    start() {
      speech.active = this;
      speech.starts++;
    }
    stop() {
      setTimeout(() => this._end(), 30);
    }
    abort() {
      this._end();
    }
    _end() {
      if (speech.active === this) speech.active = null;
      this.onend?.();
    }
  }

  const speech = {
    active: null as FakeRecognition | null,
    starts: 0,
    spoken: [] as string[],
    /** Every utterance with its voice and rate. */
    utterances: [] as Array<{ text: string; voice: string | null; rate: number }>,
    cancels: 0,
    /** Simulate the navigator saying `text` (interim, then final). */
    say(text: string, final = true) {
      const r = speech.active;
      if (!r) throw new Error("no active recognition");
      const idx = r._results.length;
      r._results.push({ isFinal: false, 0: { transcript: text }, length: 1 });
      r.onresult?.({ resultIndex: idx, results: r._results.slice() });
      if (final) {
        r._results[idx] = { isFinal: true, 0: { transcript: text }, length: 1 };
        r.onresult?.({ resultIndex: idx, results: r._results.slice() });
      }
    },
    get speaking() {
      return synth.speaking;
    },
  };

  const synth = {
    speaking: false,
    paused: false,
    pending: false,
    _q: [] as Utt[],
    _cur: null as Utt | null,
    _timer: 0 as unknown as ReturnType<typeof setTimeout>,
    getVoices: () =>
      (opts.voices ?? [
        { name: "Samantha", lang: "en-US", localService: true, voiceURI: "Samantha" },
        { name: "Daniel", lang: "en-GB", localService: true, voiceURI: "Daniel" },
      ]).map((v, i) => ({ default: i === 0, localService: true, voiceURI: v.name, ...v })),
    speak(u: Utt) {
      synth._q.push(u);
      if (!synth._cur) synth._next();
    },
    _next() {
      const u = synth._q.shift();
      if (!u) {
        synth.speaking = false;
        synth._cur = null;
        return;
      }
      synth.speaking = true;
      synth._cur = u;
      speech.spoken.push(u.text);
      speech.utterances.push({ text: u.text, voice: (u.voice as { name?: string } | null)?.name ?? null, rate: u.rate });
      setTimeout(() => u.onstart?.({}), 5);
      const finish = () => {
        if (synth._cur !== u) return;
        if (synth.paused) {
          synth._timer = setTimeout(finish, 100);
          return;
        }
        synth._cur = null;
        u.onend?.({});
        synth._next();
      };
      synth._timer = setTimeout(finish, 80 + u.text.length * msPerChar);
    },
    cancel() {
      clearTimeout(synth._timer);
      const cur = synth._cur;
      synth._q = [];
      synth._cur = null;
      synth.speaking = false;
      speech.cancels++;
      if (cur) cur.onerror?.({ error: "canceled" });
    },
    pause() {
      synth.paused = true;
    },
    resume() {
      synth.paused = false;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  class FakeUtterance {
    rate = 1;
    voice: unknown = null;
    lang = "en-US";
    constructor(public text: string) {}
  }

  const w = window as unknown as Record<string, unknown>;
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  w.SpeechSynthesisUtterance = FakeUtterance;
  if (opts.removeRecognition) {
    delete w.SpeechRecognition;
    delete w.webkitSpeechRecognition;
    Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined, configurable: true });
    Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true });
  } else {
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
  }
  w.__speech = speech;
}
