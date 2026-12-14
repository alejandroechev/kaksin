/**
 * The agent's changes to a file, as an editor shows them: added and modified lines
 * (gutter bars, a faint tint) and deletions (a marker between lines, with the removed
 * text). Compared line by line against a baseline (the file before the session, before
 * my last message, or before this edit). Pure.
 */
import { diffLines } from "./editScript";

export type ChangeKind = "add" | "mod" | "del";

export interface ChangeHunk {
  kind: ChangeKind;
  /** 1-based lines in the current text; a deletion sits after line `start` (0: at the top). */
  start: number;
  end: number;
  /** The baseline's lines that were replaced ("mod") or removed ("del"). */
  removed: string[];
}

const lines = (text: string) => text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));

/** How `current` differs from `baseline` (null: the file did not exist). */
export function changeHunks(baseline: string | null, current: string): ChangeHunk[] {
  if (baseline === null) {
    if (current === "") return [];
    // A final newline doesn't start another line worth marking.
    const n = lines(current).length - (current.endsWith("\n") ? 1 : 0);
    return [{ kind: "add", start: 1, end: n, removed: [] }];
  }
  if (baseline === current) return [];
  const a = lines(baseline);
  const b = lines(current);
  const out: ChangeHunk[] = [];
  for (const block of diffLines(a, b)) {
    const n = block.aEnd - block.aStart;
    const m = block.bEnd - block.bStart;
    const mod = Math.min(n, m);
    if (mod > 0) out.push({ kind: "mod", start: block.bStart + 1, end: block.bStart + mod, removed: a.slice(block.aStart, block.aStart + mod) });
    if (m > mod) out.push({ kind: "add", start: block.bStart + mod + 1, end: block.bEnd, removed: [] });
    if (n > mod) out.push({ kind: "del", start: block.bStart + mod, end: block.bStart + mod, removed: a.slice(block.aStart + mod, block.aEnd) });
  }
  return out;
}

/** Lines added, removed and modified (the file header's "+3 −3 ~1"). */
export function changeCounts(hunks: readonly ChangeHunk[]): { added: number; removed: number; modified: number } {
  let added = 0;
  let removed = 0;
  let modified = 0;
  for (const h of hunks) {
    if (h.kind === "add") added += h.end - h.start + 1;
    else if (h.kind === "mod") modified += h.end - h.start + 1;
    else removed += h.removed.length;
  }
  return { added, removed, modified };
}

/** The first change below `line`, wrapping to the first one. */
export function nextChange(hunks: readonly ChangeHunk[], line: number): ChangeHunk | null {
  return hunks.find((h) => h.start > line) ?? hunks[0] ?? null;
}

/** The last change above `line`, wrapping to the last one. */
export function prevChange(hunks: readonly ChangeHunk[], line: number): ChangeHunk | null {
  return [...hunks].reverse().find((h) => h.start < line) ?? hunks[hunks.length - 1] ?? null;
}
