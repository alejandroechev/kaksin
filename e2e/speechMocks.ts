/**
 * Browser-side fakes for the Web Speech API, injected with page.addInitScript.
 * - SpeechRecognition: a tripwire only — Pairspective has no speech input, so `starts` must stay 0
 * - speechSynthesis: "speaks" each utterance for a short time, then fires end (or is
 *   missing: `removeSynthesis`)
 */
export function installSpeechMocks(opts: { msPerChar?: number; removeSynthesis?: boolean; voicesAfterMs?: number; voices?: Array<{ name: string; lang: string; voiceURI?: string; localService?: boolean }> } = {}): void {
  type Utt = { text: string; rate: number; voice: unknown; lang: string; onstart?: (e: unknown) => void; onend?: (e: unknown) => void; onerror?: (e: unknown) => void };
  const msPerChar = opts.msPerChar ?? 8;

  class FakeRecognition {
    continuous = false;
    interimResults = false;
    lang = "en-US";
    onresult: unknown = null;
    onend: (() => void) | null = null;
    onerror: unknown = null;
    start() {
      speech.starts++;
    }
    stop() {
      setTimeout(() => this.onend?.(), 30);
    }
    abort() {
      this.onend?.();
    }
  }

  const speech = {
    starts: 0,
    spoken: [] as string[],
    /** Every utterance with its voice and rate. */
    utterances: [] as Array<{ text: string; voice: string | null; rate: number }>,
    cancels: 0,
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
    _listeners: [] as Array<() => void>,
    _voicesAt: Date.now() + (opts.voicesAfterMs ?? 0),
    // Like Chrome: none until they've loaded (then "voiceschanged"), and new objects on every call.
    getVoices: () =>
      Date.now() < synth._voicesAt
        ? []
        : (opts.voices ?? [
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
    addEventListener(type: string, fn: () => void) {
      if (type === "voiceschanged") synth._listeners.push(fn);
    },
    removeEventListener() {},
  };

  class FakeUtterance {
    rate = 1;
    voice: unknown = null;
    lang = "en-US";
    constructor(public text: string) {}
  }

  const w = window as unknown as Record<string, unknown>;
  if (opts.voicesAfterMs) setTimeout(() => synth._listeners.forEach((fn) => fn()), opts.voicesAfterMs + 5);
  if (opts.removeSynthesis) {
    delete (window as unknown as Record<string, unknown>).speechSynthesis;
    delete w.SpeechSynthesisUtterance;
  } else {
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    w.SpeechSynthesisUtterance = FakeUtterance;
  }
  w.SpeechRecognition = FakeRecognition;
  w.webkitSpeechRecognition = FakeRecognition;
  w.__speech = speech;
}
