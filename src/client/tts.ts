import { splitSentences } from "../shared/sentences";
import { voiceRate } from "./voices";

/** How long the first sentence waits for the browser's voice list (when a voice is chosen). */
const VOICES_WAIT_MS = 1200;

export interface SpeakerCallbacks {
  onStart(id: string): void;
  onDone(id: string): void;
  onSpeakingChange(speaking: boolean): void;
}

interface Item {
  id: string;
  text: string;
  sentences: string[];
  index: number;
}

/**
 * Speaks the server's `speak` requests (one sentence each) and reports real completion,
 * so the driver's tools resume in sync with the voice. While the driver is held the
 * live voice is *parked*: the sentence is cut and replays from its start on release
 * (Chrome's own pause/resume is unreliable). A second channel speaks past sentences
 * while replaying at 1×; it only runs while the live voice is parked. The voice speaks
 * only at 1×. Every utterance — live, resumed, replayed — gets the chosen voice, looked
 * up in the browser's current voice list each time (Chrome hands out new voice objects
 * when the list changes, and the list may arrive after the first sentence).
 */
export class Speaker {
  readonly supported = typeof window !== "undefined" && "speechSynthesis" in window;
  /** The chosen speech rate (Settings). */
  rate = 1;
  /** The player's speed: the voice speaks only at 1× (at any other, the server sends subtitles only). */
  speed = 1;
  /** The chosen voice's key (its voiceURI, or name). */
  private voiceKey: string | null = null;
  /** Waiting (once) for the voice list before the first sentence; then speaking regardless. */
  private voicesWait: "none" | "waiting" | "done" = "none";
  private queue: Item[] = [];
  private current: Item | undefined;
  private parked = false;
  private watchdog: number | undefined;
  private token = 0;
  private replaying = 0;

  constructor(private readonly cb: SpeakerCallbacks) {}

  get speaking(): boolean {
    return this.current !== undefined && !this.parked;
  }

  /** The voice to speak with (its voiceURI, or name; null: the browser's default). */
  setVoiceKey(key: string | null): void {
    this.voiceKey = key;
  }

  /** The chosen voice, from the browser's current list (undefined: not there, or none chosen). */
  get voice(): SpeechSynthesisVoice | undefined {
    const key = this.voiceKey;
    if (!key) return undefined;
    const list = this.voices();
    return list.find((v) => (v.voiceURI || v.name) === key) ?? list.find((v) => v.name === key);
  }

  /** A sentence's utterance, in the chosen voice at the rate for now. */
  private utterance(text: string): SpeechSynthesisUtterance {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = this.utteranceRate;
    const v = this.voice;
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    }
    return u;
  }

  /**
   * A voice is chosen but the browser hasn't listed its voices yet: wait for them (once,
   * a moment at most) rather than speak in its default voice. True: waiting.
   */
  private awaitVoices(): boolean {
    if (this.voicesWait === "waiting") return true;
    if (!this.voiceKey || this.voicesWait === "done" || this.voices().length > 0) return false;
    this.voicesWait = "waiting";
    const synth = window.speechSynthesis;
    const go = () => {
      if (this.voicesWait !== "waiting") return;
      this.voicesWait = "done";
      synth.removeEventListener?.("voiceschanged", go);
      this.speakSentence();
    };
    synth.addEventListener?.("voiceschanged", go);
    window.setTimeout(go, VOICES_WAIT_MS);
    return true;
  }

  voices(): SpeechSynthesisVoice[] {
    return this.supported ? window.speechSynthesis.getVoices() : [];
  }

  /** Any speed but 1×: subtitles only. */
  private get silenced(): boolean {
    return voiceRate(this.rate, this.speed) === null;
  }

  /**
   * The player's speed. Leaving 1× silences the voice at once: the sentence
   * playing (or parked) and those queued are cut and reported done, so the driver goes on.
   */
  setSpeed(speed: number): void {
    this.speed = speed;
    if (!this.silenced) return;
    this.cancelReplay();
    for (const id of this.cancel()) this.cb.onDone(id);
  }

  speak(id: string, text: string): void {
    const sentences = splitSentences(text);
    if (!this.supported || sentences.length === 0 || this.silenced) {
      this.cb.onDone(id);
      return;
    }
    this.queue.push({ id, text, sentences, index: 0 });
    if (!this.current) this.next();
  }

  /** Stop the live voice at once. Returns ids that were cut off (not reported as done). */
  cancel(): string[] {
    const ids = [...(this.current ? [this.current.id] : []), ...this.queue.map((q) => q.id)];
    this.queue = [];
    if (this.current) this.finishCurrent(false);
    this.token++;
    if (this.supported) window.speechSynthesis.cancel();
    return ids;
  }

  /** The driver is held: cut the sentence; it replays from its start on {@link unpark}. */
  park(): void {
    if (this.parked) return;
    this.parked = true;
    window.clearTimeout(this.watchdog);
    if (this.current && this.supported) {
      this.token++;
      window.speechSynthesis.cancel();
      this.cb.onSpeakingChange(false);
    }
  }

  unpark(): void {
    if (!this.parked) return;
    this.parked = false;
    this.cancelReplay();
    if (this.current) {
      this.cb.onSpeakingChange(true);
      this.speakSentence();
    } else this.next();
  }

  /** The utterance rate now: the chosen rate (the voice only speaks at 1×). */
  private get utteranceRate(): number {
    return voiceRate(this.rate, this.speed) ?? this.rate;
  }

  /** A past sentence, replayed (at 1×) while the live voice is parked: in the chosen voice too. */
  replay(text: string): void {
    if (!this.supported || !this.parked || voiceRate(this.rate, this.speed) === null) return;
    const u = this.utterance(text);
    this.replaying++;
    window.speechSynthesis.speak(u);
  }

  cancelReplay(): void {
    if (this.replaying === 0) return;
    this.replaying = 0;
    if (this.supported) window.speechSynthesis.cancel();
  }

  /**
   * The voice lab: plays `text` in `voice` at `rate`, cutting any other speech (the
   * caller pauses the driver first). Returns false without speech synthesis.
   */
  sample(text: string, voice: SpeechSynthesisVoice | undefined, rate: number, onEnd?: () => void): boolean {
    if (!this.supported || !text.trim()) return false;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = rate;
    u.onend = () => onEnd?.();
    u.onerror = () => onEnd?.();
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    }
    window.speechSynthesis.speak(u);
    return true;
  }

  /** Stops a voice-lab sample (the live voice is parked while one plays). */
  stopSample(): void {
    if (this.supported) window.speechSynthesis.cancel();
  }

  private next(): void {
    if (this.parked) return;
    const item = this.queue.shift();
    if (!item) return;
    this.current = item;
    this.cb.onSpeakingChange(true);
    this.cb.onStart(item.id);
    this.speakSentence();
  }

  private speakSentence(): void {
    const item = this.current;
    if (!item || this.parked) return;
    const sentence = item.sentences[item.index];
    // Away from 1× (set while it was parked, say) nothing more is spoken.
    if (sentence === undefined || this.silenced) {
      this.finishCurrent(true);
      this.next();
      return;
    }
    if (this.awaitVoices()) return;
    const token = ++this.token;
    const u = this.utterance(sentence);
    const advance = () => {
      if (token !== this.token || this.current !== item || this.parked) return;
      window.clearTimeout(this.watchdog);
      item.index++;
      this.speakSentence();
    };
    u.onend = advance;
    u.onerror = (e) => {
      const err = (e as SpeechSynthesisErrorEvent).error;
      if (err === "interrupted" || err === "canceled") return;
      advance();
    };
    window.speechSynthesis.speak(u);
    // Chrome sometimes never fires `end`; don't let the driver hang on it.
    window.clearTimeout(this.watchdog);
    const words = sentence.split(/\s+/).length;
    this.watchdog = window.setTimeout(advance, ((words / 150) * 60_000) / this.utteranceRate + 4000);
  }

  private finishCurrent(report: boolean): void {
    const item = this.current;
    window.clearTimeout(this.watchdog);
    this.current = undefined;
    if (!item) return;
    this.cb.onSpeakingChange(false);
    if (report) this.cb.onDone(item.id);
  }
}
