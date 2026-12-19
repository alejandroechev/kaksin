/**
 * "Take the wheel": the navigator becomes the driver, edits code directly, then hands
 * back. The handover is an agreement, never a mid-edit cut: a busy agent finishes its
 * step first ("pending"); then the navigator drives and the agent is held. Pure: the
 * state machine, and the hand-back summary the agent receives. Shared by the server
 * (which holds the agent) and the browser (which shows the state).
 */
import { isBoardPath } from "./boards";
import { parseScene } from "./sketch";
import { sceneChanges, type SceneChanges } from "./sketchDraw";
import { diffLines, splitLinesKeep } from "./editScript";

export type WheelState = "agent" | "pending" | "navigator";

/** What a "Take it now" interruption returns to the agent (its step's progress follows). */
export const WHEEL_INTERRUPT = "INTERRUPTED: the navigator took the wheel";

/** The other calls planned before the navigator's changes (a parallel batch): not run either. */
export const WHEEL_SKIPPED = "NOT RUN: the navigator took the wheel and changed files (see the first NOT RUN result). Re-read files before editing; then continue.";

/** The text a hand back answers when the navigator gave no note and the connection dropped. */
export const DISCONNECTED_NOTE = "(navigator disconnected)";

export class Wheel {
  state: WheelState = "agent";
  /** Who holds (or is taking) the wheel: a browser tab's id, or "api". */
  owner: string | null = null;
  /** The agent was waiting on its question when the navigator took over: the hand back answers it. */
  answering = false;

  /** The agent is held: only while the navigator drives. */
  get holds(): boolean {
    return this.state === "navigator";
  }

  /**
   * The navigator asks for the wheel. An idle agent (or one waiting on its question) hands
   * over at once; a busy one finishes its step first. Null: someone already has it.
   */
  take(owner: string, agent: { busy: boolean; asking: boolean }): WheelState | null {
    if (this.state !== "agent") return null;
    this.owner = owner;
    this.answering = agent.asking;
    this.state = agent.busy && !agent.asking ? "pending" : "navigator";
    return this.state;
  }

  /** "Take it now": end the current step early (the caller interrupts it). Only the owner, only while pending. */
  takeNow(owner: string): boolean {
    return this.state === "pending" && this.owner === owner;
  }

  /** The agent's step ended (its result was handed back). True: the navigator drives from now on. */
  stepEnded(): boolean {
    if (this.state !== "pending") return false;
    this.state = "navigator";
    return true;
  }

  /** The agent's question now waits for an answer: a pending handover happens, and the hand back answers it. */
  questionWaiting(): boolean {
    if (this.state !== "pending") return false;
    this.answering = true;
    this.state = "navigator";
    return true;
  }

  /** The owner hands back (or cancels a pending handover). */
  handBack(owner: string): boolean {
    if (this.state === "agent" || this.owner !== owner) return false;
    this.state = "agent";
    this.owner = null;
    this.answering = false;
    return true;
  }
}

export interface DrivenFile {
  path: string;
  /** Before the navigator's first save (null: they created it). */
  before: string | null;
  after: string;
}

export interface FileSummary {
  path: string;
  /** "eol": only line endings (or the final newline) changed; "unchanged": byte for byte. */
  change: "edited" | "created" | "unchanged" | "eol";
  added: number;
  removed: number;
}

export interface Handback {
  files: FileSummary[];
  note: string;
  /** The files, their diffs (capped) and the note, as the agent reads them. */
  text: string;
}

const strip = (l: string) => l.replace(/\r?\n$/, "").replace(/\r$/, "");

/** A unified diff (with `context` lines around each change) and its counts. */
export function unifiedDiff(before: string, after: string, context = 3): { added: number; removed: number; lines: string[] } {
  const a = splitLinesKeep(before).map(strip);
  const b = splitLinesKeep(after).map(strip);
  const blocks = diffLines(a, b);
  let added = 0;
  let removed = 0;
  const lines: string[] = [];
  let i = 0;
  while (i < blocks.length) {
    // Blocks whose context overlaps go into one hunk.
    let j = i;
    while (j + 1 < blocks.length && blocks[j + 1]!.aStart - blocks[j]!.aEnd <= context * 2) j++;
    const aFrom = Math.max(0, blocks[i]!.aStart - context);
    const aTo = Math.min(a.length, blocks[j]!.aEnd + context);
    const bFrom = Math.max(0, blocks[i]!.bStart - context);
    const bTo = Math.min(b.length, blocks[j]!.bEnd + context);
    lines.push(`@@ -${aTo > aFrom ? aFrom + 1 : aFrom},${aTo - aFrom} +${bTo > bFrom ? bFrom + 1 : bFrom},${bTo - bFrom} @@`);
    let ai = aFrom;
    for (let k = i; k <= j; k++) {
      const blk = blocks[k]!;
      for (; ai < blk.aStart; ai++) lines.push(` ${a[ai]}`);
      for (let x = blk.aStart; x < blk.aEnd; x++) lines.push(`-${a[x]}`);
      for (let x = blk.bStart; x < blk.bEnd; x++) lines.push(`+${b[x]}`);
      removed += blk.aEnd - blk.aStart;
      added += blk.bEnd - blk.bStart;
      ai = blk.aEnd;
    }
    for (; ai < aTo; ai++) lines.push(` ${a[ai]}`);
    i = j + 1;
  }
  return { added, removed, lines };
}

/** What the navigator changed while driving, for the agent: each file, its diff (all diffs capped at `maxLines`), and their note. */
export function buildHandback(driven: readonly DrivenFile[], note: string, maxLines = 200): Handback {
  const files: FileSummary[] = [];
  const diffs: string[] = [];
  let budget = maxLines;
  let truncated = false;
  for (const f of driven) {
    // A Sketch board: what changed, element by element (never its JSON).
    const sketch = sketchBoardChange(f);
    if (sketch) {
      files.push({ path: f.path, change: sketch.added + sketch.removed + sketch.changed === 0 ? "unchanged" : "edited", added: sketch.added, removed: sketch.removed });
      if (sketch.lines.length) diffs.push([`Board ${f.path}:`, ...sketch.lines.slice(0, 60).map((l) => `  ${l}`)].join("\n"));
      continue;
    }
    const d = unifiedDiff(f.before ?? "", f.after);
    const change = f.before === null ? "created" : f.before === f.after ? "unchanged" : d.added + d.removed === 0 ? "eol" : "edited";
    files.push({ path: f.path, change, added: d.added, removed: d.removed });
    if (change === "unchanged" || change === "eol") continue;
    const body = d.lines;
    const head = [f.before === null ? "--- /dev/null" : `--- a/${f.path}`, `+++ b/${f.path}`];
    const counted = body.filter((l) => !l.startsWith("@@"));
    if (budget <= 0) {
      truncated = true;
      continue;
    }
    if (counted.length <= budget) {
      diffs.push([...head, ...body].join("\n"));
      budget -= counted.length;
    } else {
      const kept: string[] = [];
      let n = 0;
      for (const l of body) {
        if (!l.startsWith("@@")) {
          if (n >= budget) break;
          n++;
        }
        kept.push(l);
      }
      diffs.push([...head, ...kept].join("\n"));
      budget = 0;
      truncated = true;
    }
  }
  const changed = files.filter((f) => f.change !== "unchanged");
  const label = (f: FileSummary) => (f.change === "created" ? `created, +${f.added}` : f.change === "unchanged" ? "unchanged" : f.change === "eol" ? "line endings only" : `edited, +${f.added} −${f.removed}`);
  const list = files.map((f) => `- ${f.path} (${label(f)})`);
  const cleanNote = note.trim();
  const parts = [changed.length ? `Files:\n${list.join("\n")}` : "They changed no files."];
  if (diffs.length) parts.push(`Diffs:\n${diffs.join("\n")}${truncated ? "\n(truncated)" : ""}`);
  if (cleanNote) parts.push(`Their note: "${cleanNote}"`);
  return { files, note: cleanNote, text: parts.join("\n") };
}

/** The held tool call's answer: it was not run. */
export function notRunResult(h: Handback): string {
  return `NOT RUN: the navigator took the wheel and changed files. ${h.text}\nRe-read files before editing; then continue.`;
}

/** An idle agent's next prompt. */
export function handbackPrompt(h: Handback): string {
  const text = h.note ? h.text.replace(`\nTheir note: "${h.note}"`, "") : h.text;
  return `The navigator drove and changed: ${text}${h.note ? `\nNote: ${h.note.replace(/[.!?…]+$/, "")}.` : ""} Continue.`;
}

/** A driven Sketch board's changes, by element (null: not a sketch). */
function sketchBoardChange(f: DrivenFile): SceneChanges | null {
  if (!isBoardPath(f.path)) return null;
  const isScene = (t: string | null) => t !== null && /^\s*\{/.test(t) && /"type"\s*:\s*"excalidraw"/.test(t);
  if (!isScene(f.after) || (f.before !== null && !isScene(f.before))) return null;
  return sceneChanges(parseScene(f.before ?? ""), parseScene(f.after));
}
