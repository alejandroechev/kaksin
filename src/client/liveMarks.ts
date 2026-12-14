/**
 * The change marks' computation while the driver types: against the live in-memory
 * document, at most every {@link MARKS_THROTTLE_MS} (a trailing recompute is scheduled
 * so the final state is always shown); exact at once otherwise (a save, another file,
 * another baseline, a replay). DOM-free.
 */
import { changeHunks, type ChangeHunk } from "../shared/changes";

export const MARKS_THROTTLE_MS = 200;

export interface LiveMarksInput {
  path: string;
  /** null: the file did not exist. */
  baseline: string | null;
  current: string;
  /** The driver is typing into this file: throttle. */
  typing: boolean;
}

export class LiveMarks {
  /** Called when a throttled recompute is due (render again). */
  onStale: () => void = () => {};
  private last: { path: string; baseline: string | null; current: string; hunks: ChangeHunk[]; at: number } | null = null;
  private pending = false;

  constructor(private readonly deps: { now(): number; schedule(fn: () => void, ms: number): void }) {}

  compute(input: LiveMarksInput): ChangeHunk[] {
    const last = this.last;
    if (last && last.path === input.path && last.baseline === input.baseline && last.current === input.current) return last.hunks;
    const now = this.deps.now();
    if (input.typing && last && last.path === input.path && last.baseline === input.baseline && now - last.at < MARKS_THROTTLE_MS) {
      if (!this.pending) {
        this.pending = true;
        this.deps.schedule(() => {
          this.pending = false;
          this.onStale();
        }, MARKS_THROTTLE_MS - (now - last.at));
      }
      return last.hunks;
    }
    const hunks = changeHunks(input.baseline, input.current);
    this.last = { path: input.path, baseline: input.baseline, current: input.current, hunks, at: now };
    return hunks;
  }
}
