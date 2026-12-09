import { splitSentences } from "../shared/sentences";

export interface SpeakerCallbacks {
  onCaption(sentence: string | null): void;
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

/** Preferred English voices, best first. */
const PREFERRED = ["Samantha", "Daniel", "Google US English", "Karen", "Alex", "Microsoft Aria", "Microsoft Guy"];

export function pickDefaultVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  for (const name of PREFERRED) {
    const v = voices.find((x) => x.name.includes(name));
    if (v) return v;
  }
  return voices.find((v) => v.lang?.toLowerCase().startsWith("en")) ?? voices[0];
}

/**
 * Speaks server `speak` requests one sentence at a time (Chrome cuts off long
 * utterances) and reports real completion so the agent's `say` resolves in sync.
 */
export class Speaker {
  readonly supported = typeof window !== "undefined" && "speechSynthesis" in window;
  rate = 1.05;
  voice: SpeechSynthesisVoice | undefined;
  private queue: Item[] = [];
  private current: Item | undefined;
  private watchdog: number | undefined;
  private token = 0;
  /** Text spoken recently, used by the echo filter. */
  recentText = "";
  private recentUntil = 0;

  constructor(private readonly cb: SpeakerCallbacks) {}

  get speaking(): boolean {
    return this.current !== undefined;
  }

  /** Text currently (or very recently) being spoken. */
  echoReference(): string {
    if (this.current) return this.current.text;
    return Date.now() < this.recentUntil ? this.recentText : "";
  }

  get currentId(): string | undefined {
    return this.current?.id;
  }

  voices(): SpeechSynthesisVoice[] {
    return this.supported ? window.speechSynthesis.getVoices() : [];
  }

  speak(id: string, text: string): void {
    const sentences = splitSentences(text);
    if (!this.supported || sentences.length === 0) {
      this.cb.onDone(id);
      return;
    }
    this.queue.push({ id, text, sentences, index: 0 });
    if (!this.current) this.next();
  }

  /** Stop immediately. Returns ids that were cut off (not reported as done). */
  cancel(): string[] {
    const ids = [...(this.current ? [this.current.id] : []), ...this.queue.map((q) => q.id)];
    this.queue = [];
    if (this.current) this.finishCurrent(false);
    this.token++;
    if (this.supported) window.speechSynthesis.cancel();
    this.cb.onCaption(null);
    return ids;
  }

  pause(): void {
    if (this.supported) window.speechSynthesis.pause();
    window.clearTimeout(this.watchdog);
  }

  resume(): void {
    if (!this.supported) return;
    window.speechSynthesis.resume();
    if (this.current) this.armWatchdog(this.current.sentences[this.current.index] ?? "");
  }

  private next(): void {
    const item = this.queue.shift();
    if (!item) return;
    this.current = item;
    this.cb.onSpeakingChange(true);
    this.cb.onStart(item.id);
    this.speakSentence();
  }

  private speakSentence(): void {
    const item = this.current;
    if (!item) return;
    const sentence = item.sentences[item.index];
    if (sentence === undefined) {
      this.finishCurrent(true);
      this.next();
      return;
    }
    const token = ++this.token;
    const u = new SpeechSynthesisUtterance(sentence);
    u.rate = this.rate;
    if (this.voice) {
      u.voice = this.voice;
      u.lang = this.voice.lang;
    }
    const advance = () => {
      if (token !== this.token || this.current !== item) return;
      window.clearTimeout(this.watchdog);
      item.index++;
      this.speakSentence();
    };
    u.onend = advance;
    u.onerror = (e) => {
      if ((e as SpeechSynthesisErrorEvent).error === "interrupted" || (e as SpeechSynthesisErrorEvent).error === "canceled") return;
      advance();
    };
    this.cb.onCaption(sentence);
    window.speechSynthesis.speak(u);
    this.armWatchdog(sentence, advance);
  }

  private advanceFn: (() => void) | undefined;

  /** Chrome sometimes never fires `end`; don't let the agent hang on it. */
  private armWatchdog(sentence: string, advance?: () => void): void {
    if (advance) this.advanceFn = advance;
    window.clearTimeout(this.watchdog);
    const words = sentence.split(/\s+/).length;
    const ms = ((words / 150) * 60_000) / this.rate + 4000;
    this.watchdog = window.setTimeout(() => {
      if (window.speechSynthesis.paused) return;
      this.advanceFn?.();
    }, ms);
  }

  private finishCurrent(report: boolean): void {
    const item = this.current;
    window.clearTimeout(this.watchdog);
    this.current = undefined;
    if (!item) return;
    this.recentText = item.text;
    this.recentUntil = Date.now() + 1500;
    this.cb.onCaption(null);
    this.cb.onSpeakingChange(false);
    if (report) this.cb.onDone(item.id);
  }
}
