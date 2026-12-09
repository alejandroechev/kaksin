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

/** Pause/resume gate shared by typing, speech timeouts and reading delays. */
export class PauseGate {
  private _paused = false;
  private waiters: Array<() => void> = [];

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
