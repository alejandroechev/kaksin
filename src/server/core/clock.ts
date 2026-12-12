/** Time abstraction so pacing logic can be tested with a fake clock. */
export interface Clock {
  now(): number;
  /** Resolves after `ms`, or early (without throwing) when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted || ms <= 0) return resolve();
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal?.addEventListener("abort", done, { once: true });
    }),
};

/** What an effect token is for: an instant step, or a long one a rewind must wait for (a built-in read runs until its result is handed back). */
export type EffectKind = "step" | "write" | "command" | "read";

/**
 * Pause/resume gate shared by typing, speech and reading delays. It is also the
 * single decision point for "live": an effect — a frame, a sentence starting, a
 * write, a command launch, a tool result handed back — takes a token with
 * {@link tryEnter} in the same synchronous step as it acts (no await between the
 * check and the act). The gate is held while any navigator is paused or behind
 * live; a rewind waits until the long effects in flight ("write", "command") end.
 */
export class PauseGate {
  private _paused = false;
  private waiters: Array<() => void> = [];
  private readonly tokens: EffectKind[] = [];
  private drainWaiters: Array<() => void> = [];

  /** Takes an effect token if the gate is open, else null. Release it when the effect ends (at once, for an instant one). */
  tryEnter(kind: EffectKind): (() => void) | null {
    if (this._paused) return null;
    this.tokens.push(kind);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.tokens.splice(this.tokens.indexOf(kind), 1);
      if (this.tokens.length === 0) for (const w of this.drainWaiters.splice(0)) w();
    };
  }

  /** An effect is in flight. */
  get busy(): boolean {
    return this.tokens.length > 0;
  }

  /** The kinds of the effects in flight. */
  inFlight(): EffectKind[] {
    return [...this.tokens];
  }

  /** Resolves once no effect is in flight. */
  drained(): Promise<void> {
    return this.tokens.length === 0 ? Promise.resolve() : new Promise((r) => this.drainWaiters.push(r));
  }

  get paused(): boolean {
    return this._paused;
  }

  pause(): void {
    this._paused = true;
  }

  resume(): void {
    this._paused = false;
    const w = this.waiters;
    this.waiters = [];
    for (const fn of w) fn();
  }

  /** Resolves immediately when not paused; otherwise when resumed or aborted. */
  wait(signal?: AbortSignal): Promise<void> {
    if (!this._paused || signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        signal?.removeEventListener("abort", done);
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve();
      };
      this.waiters.push(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }
}

/** Runs `effect` only if the gate grants a token now (the check and the act in one step). */
export function act(gate: PauseGate, effect: () => void): boolean {
  const release = gate.tryEnter("step");
  if (!release) return false;
  try {
    effect();
  } finally {
    release();
  }
  return true;
}

/** Sleep `ms` of un-paused time (pausing stretches the wait). */
export async function gatedSleep(clock: Clock, gate: PauseGate, ms: number, signal?: AbortSignal): Promise<void> {
  let remaining = ms;
  while (remaining > 0 && !signal?.aborted) {
    await gate.wait(signal);
    const step = Math.min(remaining, 100);
    await clock.sleep(step, signal);
    if (!gate.paused) remaining -= step;
  }
}
