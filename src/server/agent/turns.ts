/**
 * Turn bookkeeping for backends that run one turn at a time (Claude Agent SDK,
 * OpenAI Agents SDK). It makes Stop and the next prompt line up: an aborted turn
 * reports its end before the next prompt starts, and when a prompt is already
 * waiting on that end, the aborted turn's end is swallowed (the session is still
 * busy with the new turn) instead of flipping the session to idle.
 */
export class TurnTracker {
  private running = false;
  private settle: { promise: Promise<void>; resolve: () => void } | undefined;
  private waiters = 0;

  constructor(
    private readonly onTurnEnd: () => void,
    /** How long a Stop (or a prompt behind it) waits for the aborted turn to end. */
    private readonly settleMs = 10_000,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  /** Wait for an aborted turn to end, then mark the new turn as running. */
  async beforeSend(): Promise<void> {
    if (this.settle) {
      this.waiters++;
      try {
        await this.waitSettled();
      } finally {
        this.waiters--;
      }
    }
    this.running = true;
  }

  /** The SDK reported the turn's end (result, completion, error or abort). */
  ended(): void {
    this.running = false;
    const s = this.settle;
    this.settle = undefined;
    s?.resolve();
    if (this.waiters === 0) this.onTurnEnd();
  }

  /** Interrupt the running turn and wait (bounded) for it to report its end. */
  async abort(interrupt: () => unknown): Promise<void> {
    if (!this.running) return;
    if (!this.settle) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      this.settle = { promise, resolve };
    }
    try {
      await interrupt();
    } catch {
      /* the turn may have ended meanwhile */
    }
    await this.waitSettled();
  }

  private async waitSettled(): Promise<void> {
    const s = this.settle;
    if (!s) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([s.promise, new Promise<void>((r) => (timer = setTimeout(r, this.settleMs)))]);
    clearTimeout(timer);
    if (this.settle === s) this.settle = undefined;
  }
}

/** An async iterable fed by `push` (the Claude Agent SDK's streaming input). */
export class InputQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private wake: (() => void) | undefined;
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    this.items.push(item);
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      while (this.items.length) yield this.items.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = undefined;
    }
  }
}
