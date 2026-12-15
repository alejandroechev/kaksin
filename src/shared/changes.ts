/**
 * The agent's changes to a file, as an editor shows them: added and modified lines
 * (gutter bars, a faint tint) and deletions (a marker between lines, with the removed
 * text). Compared line by line against a baseline (the file before the session, before
 * my last message, or before this edit). Pure.
 */
import { diffLines } from "./editScript";

export type ChangeKind = "add" | "mod" | "del";

export type Author = "agent" | "navigator";

export interface ChangeHunk {
  kind: ChangeKind;
  /** The navigator wrote these lines (at the wheel); absent: the agent. */
  author?: "navigator";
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

/**
 * Who last wrote each line of `current` (split like the change marks: one entry per
 * "\n"-separated line): walking the file's versions in order, an unchanged line keeps
 * its author and a changed one takes the version's. `currentAuthor` owns any unsaved
 * difference between the last version and `current`.
 */
export function lineAuthors(versions: ReadonlyArray<{ content: string | null; author: Author | null }>, current: string, currentAuthor: Author | null): Array<Author | null> {
  let prev = versions[0]?.content === null || versions[0] === undefined ? [] : lines(versions[0].content);
  let authors: Array<Author | null> = prev.map(() => versions[0]?.author ?? null);
  const step = (next: string[], author: Author | null) => {
    const out: Array<Author | null> = new Array(next.length);
    let ai = 0;
    let bi = 0;
    for (const blk of diffLines(prev, next)) {
      for (; bi < blk.bStart; bi++, ai++) out[bi] = authors[ai] ?? null;
      for (; bi < blk.bEnd; bi++) out[bi] = author;
      ai = blk.aEnd;
    }
    for (; bi < next.length; bi++, ai++) out[bi] = authors[ai] ?? null;
    prev = next;
    authors = out;
  };
  for (let i = 1; i < versions.length; i++) {
    const v = versions[i]!;
    step(v.content === null ? [] : lines(v.content), v.author);
  }
  const now = lines(current);
  if (now.join("\n") !== prev.join("\n")) step(now, currentAuthor);
  return authors;
}

/** Splits added and modified hunks into runs by author: the navigator's lines get `author: "navigator"`. */
export function attributeHunks(hunks: readonly ChangeHunk[], authors: ReadonlyArray<Author | null>): ChangeHunk[] {
  const out: ChangeHunk[] = [];
  for (const h of hunks) {
    if (h.kind === "del") {
      out.push(h);
      continue;
    }
    let start = h.start;
    let removed = h.removed;
    const nav = (line: number) => authors[line - 1] === "navigator";
    for (let l = h.start; l <= h.end; l++) {
      if (l === h.end || nav(l + 1) !== nav(l)) {
        // The replaced lines go with the run they line up with.
        const count = l - start + 1;
        const piece: ChangeHunk = { kind: h.kind, start, end: l, removed: h.kind === "mod" ? removed.slice(0, count) : [] };
        if (h.kind === "mod") removed = removed.slice(count);
        if (nav(start)) piece.author = "navigator";
        out.push(piece);
        start = l + 1;
      }
    }
  }
  return out;
}
