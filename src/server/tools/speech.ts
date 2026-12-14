import { gatedSleep, type Clock, type PauseGate } from "../core/clock";
import { readingTimeMs } from "../../shared/sentences";
import type { ServerMessage } from "../../shared/protocol";

export interface SpeechDeps {
  clock: Clock;
  gate: PauseGate;
  broadcast(msg: ServerMessage): void;
  /** True when TTS is muted, no browser is connected to speak, or the player is faster than voice can follow. */
  textOnly(): boolean;
  /** The player's speed: text-only reading time shrinks with it. */
  rate?(): number;
}

/**
 * Coordinates spoken output. `speak()` resolves when the browser reports the
 * utterance finished, after a reading-time delay in text-only mode, or early
 * when `signal` aborts (in which case the browser is told to stop speaking).
 */
export class SpeechCoordinator {
  private seq = 0;
  private pending = new Map<string, () => void>();

  constructor(private readonly deps: SpeechDeps) {}

  /** Currently outstanding utterance ids (for tests / diagnostics). */
  get outstanding(): string[] {
    return [...this.pending.keys()];
  }

  async speak(text: string, signal: AbortSignal): Promise<void> {
    if (!text.trim() || signal.aborted) return;
    const { clock, gate } = this.deps;
    const reading = readingTimeMs(text);
    if (this.deps.textOnly()) {
      await gatedSleep(clock, gate, reading / Math.max(0.25, this.deps.rate?.() ?? 1), signal);
      return;
    }
    const id = `s${++this.seq}`;
    const inner = new AbortController();
    const onAbort = () => inner.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    const done = new Promise<void>((resolve) => {
      this.pending.set(id, () => {
        inner.abort();
        resolve();
      });
    });
    this.deps.broadcast({ type: "speak", id, text });
    // Safety net: if the browser never reports completion, give up after a generous
    // amount of un-paused time so the agent never hangs forever.
    const safety = gatedSleep(clock, gate, Math.max(8000, reading * 4), inner.signal);
    await Promise.race([done, safety]);
    this.pending.delete(id);
    signal.removeEventListener("abort", onAbort);
    inner.abort();
    if (signal.aborted) this.deps.broadcast({ type: "speech_stop" });
  }

  /** Called when a browser reports it finished speaking utterance `id`. */
  done(id: string): void {
    this.pending.get(id)?.();
  }

  /** Resolve every outstanding utterance (e.g. on Stop or when the client disconnects). */
  releaseAll(): void {
    for (const fn of this.pending.values()) fn();
    this.pending.clear();
  }
}
