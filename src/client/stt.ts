import { isEcho } from "../shared/echo";

/* Minimal typings for the (prefixed) Web Speech recognition API. */
interface RecognitionAlternative {
  transcript: string;
}
interface RecognitionResult {
  isFinal: boolean;
  0: RecognitionAlternative;
  length: number;
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}
export interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onstart?: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => Recognition;

export function recognitionCtor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export interface ListenerCallbacks {
  /** Live (interim + accumulated) text while the navigator speaks; "" clears it. */
  onInterim(text: string): void;
  /** A complete utterance to send. */
  onFinal(text: string): void;
  onListening(listening: boolean): void;
  /** Text the agent is currently speaking (for the echo filter); "" when silent. */
  echoReference(): string;
  onError(message: string): void;
}

/**
 * Push-to-talk (hold the mic button) and hands-free speech recognition. In hands-free
 * mode the driver's own voice is filtered out: while it speaks, speech shows (and so
 * pauses it, like typing) only once at least two words don't match what it is saying.
 */
export class Listener {
  readonly supported = recognitionCtor() !== undefined;
  private rec: Recognition | undefined;
  private mode: "off" | "ptt" | "handsfree" = "off";
  private handsFree = false;
  private finals: string[] = [];
  private interim = "";
  private silenceTimer: number | undefined;
  private bargedIn = false;
  silenceMs = 1100;

  constructor(private readonly cb: ListenerCallbacks) {}

  get listening(): boolean {
    return this.mode !== "off";
  }

  get isHandsFree(): boolean {
    return this.handsFree;
  }

  pttStart(): void {
    if (!this.supported || this.mode === "ptt") return;
    if (this.mode === "handsfree") this.stopRecognition();
    this.finals = [];
    this.interim = "";
    this.mode = "ptt";
    this.startRecognition();
  }

  pttEnd(): void {
    if (this.mode !== "ptt") return;
    // Final results may still arrive; flush on `end`.
    this.rec?.stop();
  }

  setHandsFree(on: boolean): void {
    this.handsFree = on;
    if (on && this.mode === "off") {
      this.mode = "handsfree";
      this.finals = [];
      this.interim = "";
      this.startRecognition();
    } else if (!on && this.mode === "handsfree") {
      this.flush();
      this.stopRecognition();
    }
  }

  private startRecognition(): void {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || "en-US";
    rec.onresult = (e) => this.onResult(e);
    rec.onerror = (e) => {
      if (e.error !== "no-speech" && e.error !== "aborted") this.cb.onError(`Speech recognition error: ${e.error}`);
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.rec = undefined;
      if (this.mode === "ptt") {
        this.flush();
        this.mode = "off";
        this.cb.onListening(false);
        if (this.handsFree) this.setHandsFree(true);
      } else if (this.mode === "handsfree") {
        // Chrome ends continuous recognition periodically; keep listening.
        window.setTimeout(() => {
          if (this.mode === "handsfree" && !this.rec) this.startRecognition();
        }, 150);
      }
    };
    this.rec = rec;
    try {
      rec.start();
      this.cb.onListening(true);
    } catch (e) {
      this.cb.onError(`Could not start the microphone: ${(e as Error).message}`);
    }
  }

  private stopRecognition(): void {
    const rec = this.rec;
    this.rec = undefined;
    this.mode = "off";
    window.clearTimeout(this.silenceTimer);
    rec?.abort();
    this.cb.onListening(false);
    this.cb.onInterim("");
  }

  private onResult(e: RecognitionEvent): void {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      const text = r[0].transcript.trim();
      if (!text) continue;
      if (r.isFinal) {
        if (this.mode === "handsfree" && this.isAgentEcho(text)) continue;
        this.finals.push(text);
      } else interim += `${text} `;
    }
    this.interim = interim.trim();
    const heard = [...this.finals, this.interim].join(" ").trim();
    if (this.mode === "handsfree") {
      window.clearTimeout(this.silenceTimer);
      if (this.finals.length > 0 && !this.interim) {
        this.silenceTimer = window.setTimeout(() => this.flush(), this.silenceMs);
      }
      const ref = this.cb.echoReference();
      if (heard && ref && !this.bargedIn) {
        // The driver is talking: only real speech (not its echo) may cut in.
        if (isEcho(heard, ref) || heard.split(/\s+/).length < 2) return;
        this.bargedIn = true;
      }
    }
    this.cb.onInterim(heard);
  }

  private isAgentEcho(text: string): boolean {
    const ref = this.cb.echoReference();
    return ref !== "" && isEcho(text, ref);
  }

  private flush(): void {
    window.clearTimeout(this.silenceTimer);
    const text = [...this.finals, this.mode === "ptt" ? this.interim : ""].join(" ").replace(/\s+/g, " ").trim();
    this.finals = [];
    this.interim = "";
    this.bargedIn = false;
    this.cb.onInterim("");
    if (text) this.cb.onFinal(text);
  }
}
