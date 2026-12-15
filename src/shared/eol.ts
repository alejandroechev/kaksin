/**
 * One newline form for the editor: CodeMirror's document is kept in LF, so
 * a file with CRLF (or CR) newlines is shown normalized, offsets from the raw
 * text (the agent's caret, a highlight) are translated in, and a selection is
 * cut from the raw text, newlines as they were.
 */

import { diffLines } from "./editScript";

export function toLf(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** A raw offset in the LF text (an offset between \r and \n lands on the newline). */
export function lfOffset(raw: string, offset: number): number {
  let removed = 0;
  for (let i = 0; i < offset && i < raw.length; i++) if (raw[i] === "\r" && raw[i + 1] === "\n") removed++;
  return offset - removed;
}

/** An LF-text offset in the raw text. */
export function rawOffset(raw: string, lf: number): number {
  let i = 0;
  for (let l = 0; l < lf && i < raw.length; l++) i += raw[i] === "\r" && raw[i + 1] === "\n" ? 2 : 1;
  return i;
}

/** The raw text between two LF-text offsets. */
export function rawSlice(raw: string, from: number, to: number): string {
  return raw.slice(rawOffset(raw, from), rawOffset(raw, to));
}

interface RawLine {
  text: string;
  /** "\r\n", "\n", "\r", or "" (the last line, without a newline). */
  eol: string;
}

function rawLines(raw: string): RawLine[] {
  const out: RawLine[] = [];
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== "\n" && c !== "\r") continue;
    const eol = c === "\r" && raw[i + 1] === "\n" ? "\r\n" : c;
    out.push({ text: raw.slice(start, i), eol });
    i += eol.length - 1;
    start = i + 1;
  }
  if (start < raw.length) out.push({ text: raw.slice(start), eol: "" });
  return out;
}

/** The file's most common newline (LF on a tie, or with none). */
function dominantEol(lines: readonly RawLine[]): string {
  const n = { "\r\n": 0, "\n": 0, "\r": 0 } as Record<string, number>;
  for (const l of lines) if (l.eol) n[l.eol]!++;
  return n["\r\n"]! > n["\n"]! && n["\r\n"]! >= n["\r"]! ? "\r\n" : n["\r"]! > n["\n"]! ? "\r" : "\n";
}

/**
 * The navigator's edit (CodeMirror's LF text) back in the file's own newlines: a line they
 * didn't touch keeps its terminator, an edited line takes the one of the line it replaces,
 * a new line the one before it. Undoing back to the file gives it byte for byte. Pure.
 */
export function restoreEol(raw: string, edited: string): string {
  const a = rawLines(raw);
  const parts = edited.split("\n");
  // b[i] has a newline unless it's the last piece.
  const b = parts.slice(0, parts[parts.length - 1] === "" ? -1 : undefined);
  const last = b.length - 1;
  const bHasEol = (i: number) => i < last || edited.endsWith("\n");
  const fallback = dominantEol(a);
  let out = "";
  let prev = "";
  const emit = (text: string, i: number, eol: string) => {
    const e = bHasEol(i) ? eol || prev || fallback : "";
    out += text + e;
    if (e) prev = e;
  };
  let ai = 0;
  let bi = 0;
  const same = () => {
    emit(b[bi]!, bi, a[ai]!.eol);
    ai++;
    bi++;
  };
  for (const blk of diffLines(
    a.map((l) => l.text),
    b,
  )) {
    while (bi < blk.bStart) same();
    for (let k = 0; bi < blk.bEnd; k++, bi++) emit(b[bi]!, bi, blk.aStart + k < blk.aEnd ? a[blk.aStart + k]!.eol : "");
    ai = blk.aEnd;
  }
  while (bi < b.length) same();
  return out;
}
