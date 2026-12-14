/**
 * The voice lab's samples, and their own hold on the driver: separate from my pause
 * and from replays. A sample is checked before the hold is taken; the hold is released
 * only by the sample that is current — when it ends, fails, is stopped, or a watchdog
 * gives up on an end that never comes. DOM-free.
 */
export interface VoiceLabDeps<V> {
  supported: boolean;
  /** Plays a sample; false when it couldn't start. `onEnd` fires on its end or error. */
  speak(text: string, voice: V | undefined, rate: number, onEnd: () => void): boolean;
  cancel(): void;
  /** Hold (true) or release (false) the driver for the lab. */
  hold(on: boolean): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

/** How long a sample may take before its end is assumed (speech that never reports it). */
export function sampleWatchdogMs(text: string, rate: number): number {
  const words = text.trim().split(/\s+/).length;
  return ((words / 150) * 60_000) / Math.max(0.1, rate) + 4000;
}

export class VoiceLab<V = unknown> {
  private current = 0;
  private held = false;
  private timer: unknown;

  constructor(private readonly deps: VoiceLabDeps<V>) {}

  /** Plays `text` in `voice`, holding the driver until it ends. False: nothing played (and nothing held). */
  play(text: string, voice: V | undefined, rate: number): boolean {
    if (!this.deps.supported || !text.trim()) return false;
    const id = ++this.current;
    this.clearTimer();
    if (!this.held) {
      this.held = true;
      this.deps.hold(true);
    }
    if (!this.deps.speak(text, voice, rate, () => this.end(id))) {
      this.end(id);
      return false;
    }
    if (id === this.current && this.held) this.timer = this.deps.setTimer(() => this.end(id), sampleWatchdogMs(text, rate));
    return true;
  }

  /** Stops the sample playing and releases the hold. */
  stop(): void {
    const id = this.current;
    this.deps.cancel();
    this.end(id);
  }

  private end(id: number): void {
    if (id !== this.current || !this.held) return;
    this.clearTimer();
    this.held = false;
    this.deps.hold(false);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.deps.clearTimer(this.timer);
    this.timer = undefined;
  }
}
