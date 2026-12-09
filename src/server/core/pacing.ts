import type { Clock, PauseGate } from "./clock";
import type { Speed } from "../../shared/protocol";

/** Shortest interval between UI updates; faster typing is batched into chunks. */
export const MIN_TICK_MS = 30;

export type Rng = () => number;

/**
 * Delay (ms) to wait before typing `ch`, given the previously typed char.
 * Adds natural jitter (±25%) plus pauses after newlines and punctuation.
 */
export function charDelay(prev: string | undefined, cps: number, rng: Rng): number {
  const base = 1000 / cps;
  let d = base * (0.75 + rng() * 0.5);
  if (prev === "\n") d += base * 4;
  else if (prev !== undefined && ".,;:)}]".includes(prev)) d += base * 1.5;
  return d;
}

export interface TypeOutOptions {
  /** Read on every chunk so the speed slider takes effect mid-typing. 0 = instant. */
  speed: () => Speed;
  clock: Clock;
  gate: PauseGate;
  signal?: AbortSignal;
  rng?: Rng;
  onChunk: (chunk: string, offset: number) => void;
}

/**
 * Emit `text` progressively at the configured pace. Resolves with the number of
 * characters emitted (less than text.length when aborted).
 */
export async function typeOut(text: string, opts: TypeOutOptions): Promise<number> {
  const rng = opts.rng ?? Math.random;
  let i = 0;
  while (i < text.length) {
    if (opts.signal?.aborted) return i;
    await opts.gate.wait(opts.signal);
    if (opts.signal?.aborted) return i;
    const speed = opts.speed();
    if (speed <= 0) {
      opts.onChunk(text.slice(i), i);
      return text.length;
    }
    let delay = 0;
    let j = i;
    while (j < text.length && (j === i || delay < MIN_TICK_MS)) {
      delay += charDelay(j > 0 ? text[j - 1] : undefined, speed, rng);
      j++;
      if (text[j - 1] === "\n") break;
    }
    await opts.clock.sleep(delay, opts.signal);
    if (opts.signal?.aborted) return i;
    if (opts.gate.paused) continue;
    opts.onChunk(text.slice(i, j), i);
    i = j;
  }
  return i;
}

/** Visibly delete `length` chars (fast backspace), capped at ~maxMs total. */
export async function backspaceOut(
  length: number,
  opts: Omit<TypeOutOptions, "onChunk" | "rng"> & { onDelete: (count: number) => void; maxMs?: number },
): Promise<number> {
  const speed = opts.speed();
  if (speed <= 0 || length === 0) {
    if (length > 0) opts.onDelete(length);
    return length;
  }
  const maxMs = opts.maxMs ?? 1200;
  const stepDelay = Math.max(8, Math.min(MIN_TICK_MS, 1000 / (speed * 4)));
  const steps = Math.max(1, Math.min(length, Math.floor(maxMs / stepDelay)));
  const perStep = Math.ceil(length / steps);
  let deleted = 0;
  while (deleted < length) {
    if (opts.signal?.aborted) return deleted;
    await opts.gate.wait(opts.signal);
    await opts.clock.sleep(stepDelay, opts.signal);
    if (opts.signal?.aborted) return deleted;
    const n = Math.min(perStep, length - deleted);
    opts.onDelete(n);
    deleted += n;
  }
  return deleted;
}
