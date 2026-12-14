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
  /** Too big to diff further: applied in one step (never left half-erased). */
  atomic?: true;
}

/** A changed block of lines: [aStart, aEnd) in the old lines became [bStart, bEnd) in the new. */
export interface DiffBlock {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
  /** Beyond the LCS budget with no anchors left: not refined further. */
  big?: true;
}

/** Above this many cells, a region is first split at unique unchanged lines (patience-style anchors). */
const ANCHOR_CELLS = 40_000;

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

/**
 * The changed blocks between two line lists: common prefix and suffix trimmed; a large
 * region split at lines that occur once on each side, in order (patience anchors);
 * what's left diffed by longest common subsequence, or — past `maxCells` with no
 * anchors — kept as one `big` block.
 */
export function diffLines(a: readonly string[], b: readonly string[], maxCells = MAX_DIFF_CELLS): DiffBlock[] {
  const out: DiffBlock[] = [];
  diffRange(a, 0, a.length, b, 0, b.length, maxCells, out);
  return out;
}

function diffRange(a: readonly string[], a0: number, a1: number, b: readonly string[], b0: number, b1: number, maxCells: number, out: DiffBlock[]): void {
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) {
    a0++;
    b0++;
  }
  while (a1 > a0 && b1 > b0 && a[a1 - 1] === b[b1 - 1]) {
    a1--;
    b1--;
  }
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0 && m === 0) return;
  if (n === 0 || m === 0) {
    out.push({ aStart: a0, aEnd: a1, bStart: b0, bEnd: b1 });
    return;
  }
  if (n * m > Math.min(ANCHOR_CELLS, maxCells)) {
    const anchors = uniqueAnchors(a, a0, a1, b, b0, b1);
    if (anchors.length > 0) {
      let pa = a0;
      let pb = b0;
      for (const [i, j] of anchors) {
        diffRange(a, pa, i, b, pb, j, maxCells, out);
        pa = i + 1;
        pb = j + 1;
      }
      diffRange(a, pa, a1, b, pb, b1, maxCells, out);
      return;
    }
    if (n * m > maxCells) {
      out.push({ aStart: a0, aEnd: a1, bStart: b0, bEnd: b1, big: true });
      return;
    }
  }
  lcsBlocks(a, a0, a1, b, b0, b1, out);
}

/** Lines that occur exactly once in each range, as the longest chain in order on both sides. */
function uniqueAnchors(a: readonly string[], a0: number, a1: number, b: readonly string[], b0: number, b1: number): Array<[number, number]> {
  const seen = new Map<string, { ca: number; ia: number; cb: number; ib: number }>();
  for (let i = a0; i < a1; i++) {
    const e = seen.get(a[i]!);
    if (e) e.ca++;
    else seen.set(a[i]!, { ca: 1, ia: i, cb: 0, ib: -1 });
  }
  for (let j = b0; j < b1; j++) {
    const e = seen.get(b[j]!);
    if (!e) continue;
    e.cb++;
    e.ib = j;
  }
  const pairs: Array<[number, number]> = [];
  for (const e of seen.values()) if (e.ca === 1 && e.cb === 1) pairs.push([e.ia, e.ib]);
  if (pairs.length === 0) return [];
  pairs.sort((x, y) => x[0] - y[0]);
  // Longest increasing subsequence on the b side (patience sorting).
  const tails: number[] = [];
  const prev: number[] = new Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    const v = pairs[k]![1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![1] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1]!;
    tails[lo] = k;
  }
  const chain: Array<[number, number]> = [];
  for (let k = tails[tails.length - 1]!; k >= 0; k = prev[k]!) chain.push(pairs[k]!);
  return chain.reverse();
}

function lcsBlocks(a: readonly string[], a0: number, a1: number, b: readonly string[], b0: number, b1: number, out: DiffBlock[]): void {
  const n = a1 - a0;
  const m = b1 - b0;
  // lcs[i][j]: the LCS length of a[a0+i..a1) and b[b0+j..b1).
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[a0 + i] === b[b0 + j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  let open: DiffBlock | null = null;
  while (i < n || j < m) {
    if (i < n && j < m && a[a0 + i] === b[b0 + j]) {
      if (open) out.push(open);
      open = null;
      i++;
      j++;
      continue;
    }
    open ??= { aStart: a0 + i, aEnd: a0 + i, bStart: b0 + j, bEnd: b0 + j };
    if (j < m && (i >= n || lcs[i * w + j + 1]! >= lcs[(i + 1) * w + j]!)) {
      j++;
      open.bEnd = b0 + j;
    } else {
      i++;
      open.aEnd = a0 + i;
    }
  }
  if (open) out.push(open);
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
export function editScript(from: string, to: string, maxCells = MAX_DIFF_CELLS): Hunk[] {
  if (from === to) return [];
  const a = splitLinesKeep(from);
  const b = splitLinesKeep(to);
  const starts = [0];
  for (const line of a) starts.push(starts[starts.length - 1]! + line.length);
  const hunks: Hunk[] = [];
  for (const block of diffLines(a, b, maxCells)) {
    const n = block.aEnd - block.aStart;
    if (block.big) {
      const h = refine(a.slice(block.aStart, block.aEnd).join(""), b.slice(block.bStart, block.bEnd).join(""), starts[block.aStart]!);
      if (h) hunks.push({ ...h, atomic: true });
    } else if (n > 0 && n === block.bEnd - block.bStart) {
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

/** The span the hunks touch in the old text: offsets and 1-based lines (null: no hunks). One pass over the hunks. */
export function lineRange(text: string, hunks: readonly Hunk[]): { fromLine: number; toLine: number; from: number; to: number } | null {
  if (hunks.length === 0) return null;
  let from = Infinity;
  let to = -Infinity;
  // A pure insertion touches the line it lands on; a deletion, its last erased character's line.
  let touched = -Infinity;
  for (const h of hunks) {
    from = Math.min(from, h.at);
    to = Math.max(to, h.at + h.del);
    touched = Math.max(touched, h.del > 0 ? h.at + h.del - 1 : h.at);
  }
  const fromLine = lineOf(text, from);
  return { fromLine, toLine: fromLine + lineOf(text.slice(from, touched + 1), touched - from) - 1, from, to };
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
