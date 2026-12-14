/**
 * Minimal edit scripts: what to erase and type to turn one text into another, so a
 * replacement animates only what actually differs (unchanged lines never move). A line
 * diff (longest common subsequence) finds the changed blocks; each is refined to the
 * characters that differ. Hunks come bottom-up, so applying one never shifts the
 * offsets of the next. Pure.
 */

/** Erase `del` characters at `at` (in the original text), then type `ins` there. */
export interface Hunk {
  at: number;
  del: number;
  ins: string;
}

/** A changed block of lines: [aStart, aEnd) in the old lines became [bStart, bEnd) in the new. */
export interface DiffBlock {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/** Above this many cells, the LCS table is skipped and the middle becomes one block. */
export const MAX_DIFF_CELLS = 4_000_000;

/** Lines with their terminators ("\n" or "\r\n"), so joining them gives the text back. */
export function splitLinesKeep(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf("\n", start);
    if (nl < 0) break;
    out.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/** The changed blocks between two line lists (longest common subsequence). */
export function diffLines(a: readonly string[], b: readonly string[], maxCells = MAX_DIFF_CELLS): DiffBlock[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const n = a.length - pre - suf;
  const m = b.length - pre - suf;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0 || n * m > maxCells) return [{ aStart: pre, aEnd: pre + n, bStart: pre, bEnd: pre + m }];
  // lcs[i][j]: the LCS length of a[pre+i..] and b[pre+j..].
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[pre + i] === b[pre + j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  const blocks: DiffBlock[] = [];
  let i = 0;
  let j = 0;
  let open: DiffBlock | null = null;
  const close = () => {
    if (open) blocks.push(open);
    open = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[pre + i] === b[pre + j]) {
      close();
      i++;
      j++;
      continue;
    }
    open ??= { aStart: pre + i, aEnd: pre + i, bStart: pre + j, bEnd: pre + j };
    if (j < m && (i >= n || lcs[i * w + j + 1]! >= lcs[(i + 1) * w + j]!)) {
      j++;
      open.bEnd = pre + j;
    } else {
      i++;
      open.aEnd = pre + i;
    }
  }
  close();
  return blocks;
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** One hunk for `from` → `to` at `offset`: their common prefix and suffix are kept (never splitting a surrogate pair). */
function refine(from: string, to: string, offset: number): Hunk | null {
  if (from === to) return null;
  const max = Math.min(from.length, to.length);
  let p = 0;
  while (p < max && from.charCodeAt(p) === to.charCodeAt(p)) p++;
  if (p > 0 && isHigh(from.charCodeAt(p - 1))) p--;
  let s = 0;
  while (s < max - p && from.charCodeAt(from.length - 1 - s) === to.charCodeAt(to.length - 1 - s)) s++;
  if (s > 0 && isLow(from.charCodeAt(from.length - s))) s--;
  return { at: offset + p, del: from.length - p - s, ins: to.slice(p, to.length - s) };
}

/** The hunks turning `from` into `to`, bottom-up (descending offsets, never overlapping). */
export function editScript(from: string, to: string): Hunk[] {
  if (from === to) return [];
  const a = splitLinesKeep(from);
  const b = splitLinesKeep(to);
  const starts = [0];
  for (const line of a) starts.push(starts[starts.length - 1]! + line.length);
  const hunks: Hunk[] = [];
  for (const block of diffLines(a, b)) {
    const n = block.aEnd - block.aStart;
    if (n > 0 && n === block.bEnd - block.bStart) {
      // As many lines out as in: each line is refined against its counterpart.
      for (let k = 0; k < n; k++) {
        const h = refine(a[block.aStart + k]!, b[block.bStart + k]!, starts[block.aStart + k]!);
        if (h) hunks.push(h);
      }
    } else {
      const h = refine(a.slice(block.aStart, block.aEnd).join(""), b.slice(block.bStart, block.bEnd).join(""), starts[block.aStart]!);
      if (h) hunks.push(h);
    }
  }
  return hunks.reverse();
}

/** Applies hunks (as {@link editScript} orders them) to `from`. */
export function applyHunks(from: string, hunks: readonly Hunk[]): string {
  let text = from;
  for (const h of hunks) text = text.slice(0, h.at) + h.ins + text.slice(h.at + h.del);
  return text;
}

export function hunkStats(hunks: readonly Hunk[]): { typed: number; erased: number } {
  let typed = 0;
  let erased = 0;
  for (const h of hunks) {
    typed += h.ins.length;
    erased += h.del;
  }
  return { typed, erased };
}

/** The 1-based line of offset `at` in `text`. */
export function lineOf(text: string, at: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

/** The span the hunks touch in the old text: offsets and 1-based lines (null: no hunks). */
export function lineRange(text: string, hunks: readonly Hunk[]): { fromLine: number; toLine: number; from: number; to: number } | null {
  if (hunks.length === 0) return null;
  const from = Math.min(...hunks.map((h) => h.at));
  const to = Math.max(...hunks.map((h) => h.at + h.del));
  // A pure insertion touches the line it lands on; a deletion, its last erased character's line.
  const toLine = Math.max(...hunks.map((h) => lineOf(text, h.del > 0 ? h.at + h.del - 1 : h.at)));
  return { fromLine: lineOf(text, from), toLine, from, to };
}

export interface PreviewLine {
  k: "+" | "-";
  text: string;
}

/** A short line diff for previews ("-" removed, "+" added) with git-style counts. */
export function miniDiff(from: string, to: string, max = 8): { added: number; removed: number; lines: PreviewLine[] } {
  const strip = (l: string) => l.replace(/\r?\n$/, "");
  const a = splitLinesKeep(from).map(strip);
  const b = splitLinesKeep(to).map(strip);
  let added = 0;
  let removed = 0;
  const lines: PreviewLine[] = [];
  for (const block of diffLines(a, b)) {
    removed += block.aEnd - block.aStart;
    added += block.bEnd - block.bStart;
    for (let i = block.aStart; i < block.aEnd; i++) lines.push({ k: "-", text: a[i]! });
    for (let i = block.bStart; i < block.bEnd; i++) lines.push({ k: "+", text: b[i]! });
  }
  return { added, removed, lines: lines.slice(0, max) };
}
