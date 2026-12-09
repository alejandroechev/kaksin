/**
 * Echo filter: in hands-free mode the microphone can pick up the agent's own TTS.
 * A recognition result is treated as echo when most of its words appear, in order,
 * inside the text currently being spoken.
 */
export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export function isEcho(heard: string, spoken: string, threshold = 0.7): boolean {
  const h = normalizeWords(heard);
  const s = normalizeWords(spoken);
  if (h.length === 0) return true;
  if (s.length === 0) return false;
  const common = lcsLength(mergeSplitWords(h, new Set(s)), s);
  return common / h.length >= threshold;
}

/** Recognisers often split compound words ("fizz buzz"); re-join pairs that match a spoken word. */
function mergeSplitWords(heard: string[], spoken: Set<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < heard.length; i++) {
    const pair = heard[i]! + (heard[i + 1] ?? "");
    if (i + 1 < heard.length && !spoken.has(heard[i]!) && spoken.has(pair)) {
      out.push(pair);
      i++;
    } else out.push(heard[i]!);
  }
  return out;
}

function lcsLength(a: string[], b: string[]): number {
  const prev = new Array<number>(b.length + 1).fill(0);
  const cur = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j]!;
  }
  return prev[b.length]!;
}
