import { act, type Clock, type PauseGate } from "./clock";
import type { Speed } from "../../shared/protocol";

/** Shortest interval between UI updates; faster typing is batched into chunks. */
export const MIN_TICK_MS = 30;

export type Rng = () => number;

/** `at` falls inside a surrogate pair or a CRLF: text must not be cut there. */
export function splitsUnit(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false;
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) || (before === 13 && after === 10);
}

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
      // The whole text at once, but only in a live moment: checked and done in one step.
      if (!act(opts.gate, () => opts.onChunk(text.slice(i), i))) continue;
      return text.length;
    }
    // A chunk is a tick's worth of characters (at high speeds several lines share one).
    let delay = 0;
    let j = i;
    while (j < text.length && (j === i || delay < MIN_TICK_MS)) {
      delay += charDelay(j > 0 ? text[j - 1] : undefined, speed, rng);
      j++;
      // A chunk never ends inside a code point or a CRLF (an interruption could save half of one).
      if (splitsUnit(text, j)) j++;
    }
    await opts.clock.sleep(delay, opts.signal);
    if (opts.signal?.aborted) return i;
    // Checked right before acting: a pause during the sleep holds this chunk.
    if (!act(opts.gate, () => opts.onChunk(text.slice(i, j), i))) continue;
    i = j;
  }
  return i;
}

/**
 * Visibly delete `length` chars (fast backspace), capped at ~maxMs total. Given the
 * `text` being erased, each step erases whole code points and CRLF pairs.
 */
export async function backspaceOut(
  length: number,
  opts: Omit<TypeOutOptions, "onChunk" | "rng"> & { onDelete: (count: number) => void; maxMs?: number; text?: string },
): Promise<number> {
  if (length === 0) return 0;
  const speed = opts.speed();
  if (speed <= 0) {
    for (;;) {
      await opts.gate.wait(opts.signal);
      if (opts.signal?.aborted) return 0;
      if (act(opts.gate, () => opts.onDelete(length))) return length;
    }
  }
  const maxMs = opts.maxMs ?? 1200;
  // Never faster than a step every half tick, however high the speed.
  const stepDelay = Math.max(MIN_TICK_MS / 2, Math.min(MIN_TICK_MS, 1000 / (speed * 4)));
  const steps = Math.max(1, Math.min(length, Math.floor(maxMs / stepDelay)));
  const perStep = Math.ceil(length / steps);
  let deleted = 0;
  while (deleted < length) {
    if (opts.signal?.aborted) return deleted;
    await opts.gate.wait(opts.signal);
    await opts.clock.sleep(stepDelay, opts.signal);
    if (opts.signal?.aborted) return deleted;
    // Checked right before deleting: a pause during the sleep holds this step.
    let n = Math.min(perStep, length - deleted);
    if (opts.text !== undefined && splitsUnit(opts.text, length - deleted - n)) n++;
    if (!act(opts.gate, () => opts.onDelete(n))) continue;
    deleted += n;
  }
  return deleted;
}
