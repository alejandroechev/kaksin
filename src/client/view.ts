/** Pure view helpers for the focus layout and the player. */
import { boardNameOf, boardPath, sameBoardName, type BoardMeta, type BoardType } from "../shared/boards";
import { formatClock, formatSpeed, type Chapter, type CommandState, type Subtitle } from "../shared/timeline";
import type { WheelState } from "../shared/wheel";
import { DEFAULT_SPEED, MAX_SPEED, MIN_SPEED, voiceAt, type AgentStatus, type EditCard } from "../shared/protocol";

/** Below this width an open pane overlays the editor instead of narrowing it. */
export const NARROW_WIDTH = 760;

export type FileMarker = "typing" | "unfinished" | null;

/** A file's marker: the driver is typing it, or an interruption left it unfinished. */
export function fileMarker(path: string | null, editing: string | null, unfinished: readonly string[]): FileMarker {
  if (!path) return null;
  return path === editing ? "typing" : unfinished.includes(path) ? "unfinished" : null;
}

/** What the quick switcher can open: workspace files and the driver's (even before they exist on disk), marked. */
export function openableFiles(workspace: readonly string[], touched: readonly string[], editing: string | null, unfinished: readonly string[]): Array<{ path: string; marker: FileMarker }> {
  const all = new Set([...workspace, ...touched]);
  if (editing) all.add(editing);
  for (const f of unfinished) all.add(f);
  return [...all].sort().map((path) => ({ path, marker: fileMarker(path, editing, unfinished) }));
}

/** The quick switcher's filter: substring matches first (earliest first), then fuzzy (in-order letters, tightest first). */
export function quickOpenMatches(files: readonly string[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...files];
  const scored: Array<{ f: string; score: number }> = [];
  for (const f of files) {
    const lower = f.toLowerCase();
    const at = lower.indexOf(q);
    if (at >= 0) {
      scored.push({ f, score: at });
      continue;
    }
    let i = -1;
    let first = -1;
    let ok = true;
    for (const ch of q) {
      i = lower.indexOf(ch, i + 1);
      if (i < 0) {
        ok = false;
        break;
      }
      if (first < 0) first = i;
    }
    if (ok) scored.push({ f, score: 10_000 + (i - first) });
  }
  return scored.sort((a, b) => a.score - b.score || a.f.localeCompare(b.f)).map((x) => x.f);
}

/** The file header: the path, "edit n of m" when the edit at the playhead is in it (else how many edits it had), and that edit's title. */
export function fileHeader(path: string | null, chapters: readonly Chapter[], current: number): { path: string; edit: string; title: string } {
  if (!path) return { path: "", edit: "", title: "" };
  const here = chapters[current];
  if (here && here.card.path === path) return { path, edit: `edit ${here.n} of ${chapters.length}`, title: here.card.title };
  const count = chapters.filter((c) => c.card.path === path).length;
  return { path, edit: count === 0 ? "" : count === 1 ? "1 edit" : `${count} edits`, title: "" };
}

/** A chapter card's heading: "Edit 3 of 7 · fizzbuzz.js · lines 4–5". */
export function cardHeading(card: EditCard, n: number, total: number): string {
  const name = card.path.split("/").pop() ?? card.path;
  const els = (n: number) => `${n} element${n === 1 ? "" : "s"}`;
  const where =
    card.op === "draw"
      ? `draws ${els(card.added)}`
      : card.op === "change"
        ? `changes ${els(card.added)}`
        : card.op === "erase"
          ? `erases ${els(card.removed)}`
          : card.op === "create"
            ? "new file"
            : card.op === "delete"
              ? "deleted"
              : card.fromLine === 0
                ? "no changes"
                : card.fromLine === card.toLine
                  ? `line ${card.fromLine}`
                  : `lines ${card.fromLine}–${card.toLine}`;
  return `Edit ${n} of ${total} · ${name} · ${where}`;
}

/** The chapter timeline's segments: a lead-in before the first edit, then one per edit until the next (the last until live). */
export function chapterSegments(chapters: readonly Chapter[], live: number): Array<{ index: number; start: number; end: number }> {
  const out: Array<{ index: number; start: number; end: number }> = [];
  const first = chapters[0];
  if (!first || first.t > 0) out.push({ index: -1, start: 0, end: first ? first.t : live });
  chapters.forEach((c, i) => out.push({ index: i, start: c.t, end: chapters[i + 1]?.t ?? Math.max(c.t, live) }));
  return out;
}

/** The Changes pane: edits grouped by file (in the order files were first touched), with +/− totals. */
export function changeGroups(chapters: readonly Chapter[]): Array<{ path: string; added: number; removed: number; edits: number[] }> {
  const groups = new Map<string, { path: string; added: number; removed: number; edits: number[] }>();
  chapters.forEach((c, i) => {
    let g = groups.get(c.card.path);
    if (!g) groups.set(c.card.path, (g = { path: c.card.path, added: 0, removed: 0, edits: [] }));
    g.added += c.card.added;
    g.removed += c.card.removed;
    g.edits.push(i);
  });
  return [...groups.values()];
}

/** How long the driver must have been thinking before the card shows (no flash between quick steps). */
export const THINKING_DELAY_MS = 600;
/** After this long, the card suggests typing to steer. */
export const STILL_WORKING_MS = 20_000;

export { readActivity } from "../shared/activity";

/**
 * The thinking card (at live, after a moment): "Thinking…" while the model works out its
 * next step, or what it's waiting on in a tool call with nothing typed or spoken (a command
 * running, a built-in read: `activity`, timed from its own start). Elapsed time, the last
 * action, the reasoning summary if any. Never while it types, speaks or waits for my answer.
 */
export function thinkingCard(p: {
  status: AgentStatus;
  behind: boolean;
  since: number;
  now: number;
  lastAction: string;
  reasoning: string;
  activity: { text: string; since: number; detail?: string } | null;
}): { title: string; detail: string; elapsed: string; after: string; reasoning: string; still: boolean } | null {
  if (p.behind || (p.status !== "thinking" && p.status !== "running")) return null;
  const act = p.activity;
  const split = act ? splitActivity(act.text) : { heading: p.status === "running" ? "Running a command…" : "Thinking…", detail: "" };
  const ms = p.now - (act ? act.since : p.since);
  if (ms < THINKING_DELAY_MS) return null;
  return { title: split.heading, detail: split.detail || (act?.detail ? argsDetail(act.detail) : ""), elapsed: formatClock(ms), after: p.lastAction, reasoning: act ? "" : p.reasoning, still: ms >= STILL_WORKING_MS };
}

/**
 * A wait's label as the card's heading and its detail (the command, the path, the URL, the
 * tool: shown smaller, in monospace): "Running `node --test`…" → "Running…" + "node --test".
 */
export function splitActivity(text: string): { heading: string; detail: string } {
  const verb = /^(Running|Reading|Searching(?: for| the web)?|Looking for|Fetching|Calling)\b\s*(.*?)…?$/.exec(text);
  if (!verb) return { heading: text, detail: "" };
  const [, v, rest] = verb;
  // The Workstreams tile's labels.
  const heading = v === "Running" ? (rest === "a sub-agent" ? "Running a sub-agent…" : "Running a command…") : v === "Reading" ? "Reading a file…" : v === "Fetching" ? "Fetching a page…" : v === "Calling" ? "Calling a tool…" : "Searching…";
  const detail = rest!.replace(/^`(.*)`$/, "$1").trim();
  return { heading, detail: /^(a file|a page|a tool|a command|a sub-agent|files)$/.test(detail) ? "" : detail };
}

/** A tool step's arguments (JSON) as the card's detail: its query, URL, path or command, else the arguments as they are. */
export function argsDetail(args: string): string {
  try {
    const o = JSON.parse(args) as Record<string, unknown>;
    for (const k of ["query", "url", "path", "file_path", "command", "pattern", "prompt", "description"]) if (typeof o?.[k] === "string" && o[k]) return o[k] as string;
  } catch {
    /* not JSON */
  }
  return args;
}

/** What the driver just did, from its latest tool result ("node --test → exit 0"). */
export function lastActionLabel(tool: string, target: string | undefined, result: string): string {
  if (/^(INTERRUPTED|SKIPPED)/.test(result)) return "your interruption";
  if (result.startsWith("ABORTED")) return "stopped";
  if (result.startsWith("ERROR")) return `${tool} failed`;
  switch (tool) {
    case "run_command": {
      if (result.startsWith("REFUSED")) return `${target ?? "command"} → refused`;
      if (/TIMED OUT/.test(result)) return `${target ?? "command"} → timed out`;
      const code = /exit code (\S+?)\./.exec(result)?.[1];
      return `${target ?? "command"} → exit ${code ?? "?"}`;
    }
    case "type_code":
      return `typed ${target ?? "a file"}`;
    case "replace_code":
      return `edited ${target ?? "a file"}`;
    case "ask_navigator":
      return "your answer";
    default:
      return "spoke";
  }
}

/** The ask box's height in lines: it grows with its text from 3 to 8. */
export function askRows(contentLines: number): number {
  return Math.min(8, Math.max(3, Math.ceil(contentLines)));
}

/** A measured width of 0 means "not laid out yet", which is not narrow. */
export function isNarrow(width: number): boolean {
  return width > 0 && width < NARROW_WIDTH;
}

/** The right rail's panes; at most one is open. */
export type PaneId = "changes" | "files" | "boards" | "chat" | "tools" | "settings" | "shortcuts";
const PANES: readonly PaneId[] = ["changes", "files", "boards", "chat", "tools", "settings", "shortcuts"];
/** The pane open until I choose: the Changes navigator. */
export const DEFAULT_PANE: PaneId = "changes";

/** Clicking a rail icon: opens its pane, replacing another, or closes it when already open. */
export function togglePane(open: PaneId | null, clicked: PaneId): PaneId | null {
  return open === clicked ? null : clicked;
}

/** The persisted pane: "none" when I closed it, else a pane (Changes until I choose one). */
export function readPane(value: unknown): PaneId | null {
  if (value === "none") return null;
  return PANES.includes(value as PaneId) ? (value as PaneId) : DEFAULT_PANE;
}

const LABELS: Record<AgentStatus, string> = {
  idle: "Idle",
  thinking: "Thinking",
  speaking: "Speaking",
  typing: "Typing",
  running: "Running",
  waiting: "Waiting for you",
};

/** The player bar's label: a pending rewind, "Paused", or the speed and what is happening ("1× · Speaking"). */
export function playerStatus(p: { paused: boolean; status: AgentStatus; behind: boolean; speed: number; pending: "command" | "write" | null }): string {
  if (p.pending === "command") return "Rewind after command finishes…";
  if (p.pending === "write") return "Rewind after save…";
  if (p.paused) return "Paused";
  const what = p.behind ? "Replaying" : LABELS[p.status];
  // At any speed but 1× the voice gives way to subtitles.
  const silent = !voiceAt(p.speed) && (p.behind || p.status === "speaking" || p.status === "typing");
  return `${formatSpeed(p.speed)} · ${what}${silent ? " · subtitles only" : ""}`;
}

/** The base typing speed (what 1× means), in the slider's range; 0 (instant) is the fastest. */
export function baseSpeed(stored: number | undefined): number {
  if (stored === undefined || !Number.isFinite(stored)) return DEFAULT_SPEED;
  if (stored <= 0) return MAX_SPEED;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, stored));
}

/** A command chip's text: "node f.js → exit 0" (running: "node f.js …"). */
export function commandChipText(c: CommandState): string {
  if (!c.done) return `${c.command} …`;
  return `${c.command} → ${c.timedOut ? "timed out" : `exit ${c.code ?? "?"}`}${c.killed && !c.timedOut ? " (killed)" : ""}`;
}

const NOT_A_TAB = /(^|\/)(\.[^/]*|node_modules\/.*|package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml)$/;

/** The tabs a resumed session reopens: its workspace files (unfinished first), without manifests or dotfiles. */
export function resumedTabs(files: readonly string[], unfinished: readonly string[], max = 6): string[] {
  const ok = (f: string) => !NOT_A_TAB.test(f) && !f.startsWith("node_modules/");
  return [...new Set([...unfinished.filter(ok), ...files.filter(ok)])].slice(0, max);
}

/**
 * The player's speed shared by a session's tabs: the server broadcasts every change.
 * My own changes come back as echoes, in order; they are skipped (my latest local
 * speed stands, so quick clicks never step from a stale one). Anything else is another
 * tab's change, or the server's latest: applied.
 */
export class RateSync {
  private pending: number[] = [];

  sent(rate: number): void {
    this.pending.push(rate);
  }

  /** The speed to apply from a broadcast, or null (an echo of mine). */
  received(rate: number): number | null {
    if (this.pending[0] === rate) {
      this.pending.shift();
      return null;
    }
    this.pending = [];
    return rate;
  }
}

/** The line the driver is typing on (1-based; it gets the "being typed" mark), or null: no caret, or the card is still up. */
export function typingLine(text: string, caret: number | null, status: AgentStatus, carding: boolean): number | null {
  if (caret === null || carding || (status !== "typing" && status !== "speaking")) return null;
  let line = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < caret; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

/** The editor scrolls by itself only while Follow scroll is on and the player plays (never paused, never mid-rewind). */
export function autoScrolls(p: { followScroll: boolean; paused: boolean; pending: boolean }): boolean {
  return p.followScroll && !p.paused && !p.pending;
}

/**
 * Follow scroll after I scroll the editor by hand: unchanged — only its button turns it off.
 * I scroll freely; while it's on, the driver's next move (an edit, the caret) scrolls back.
 */
export function afterUserScroll(p: { followScroll: boolean; paused: boolean }): boolean {
  return p.followScroll;
}

/** Where a file coming into view scrolls: to the driver when auto-scrolling, else to where I left it (or the top). */
export function scrollOnShow(path: string, saved: ReadonlyMap<string, number>, auto: boolean): "driver" | number {
  return auto ? "driver" : (saved.get(path) ?? 0);
}

/** A persisted on/off view preference: on unless turned off. */
export function readToggle(value: string | null): boolean {
  return value !== "false";
}

export interface WheelUi {
  button: string;
  /** What the header button does: take, hand back, or nothing (disabled). */
  action: "take" | "handback" | null;
  enabled: boolean;
  /** "Take it now" shows: this tab is waiting for the agent's step to end. */
  takeNow: boolean;
  banner: string | null;
  /** This tab drives: controls off, editor editable, the ask box writes the hand-back note. */
  driving: boolean;
  editable: boolean;
}

/** The wheel's button, banner and mode, for its state and whether this tab holds it. */
export function wheelUi(state: WheelState, mine: boolean): WheelUi {
  if (state === "agent") return { button: "Take the wheel", action: "take", enabled: true, takeNow: false, banner: null, driving: false, editable: false };
  if (state === "pending")
    return mine
      ? { button: "Handing over after this step…", action: null, enabled: false, takeNow: true, banner: "Handing over after this step…", driving: false, editable: false }
      : { button: "Take the wheel", action: null, enabled: false, takeNow: false, banner: "The navigator is taking the wheel in another tab…", driving: false, editable: false };
  return mine
    ? { button: "Hand back", action: "handback", enabled: true, takeNow: false, banner: "You're driving — the agent is waiting. Hand back when done.", driving: true, editable: true }
    : { button: "Take the wheel", action: null, enabled: false, takeNow: false, banner: "The navigator is driving in another tab.", driving: false, editable: false };
}

/** The quick switcher's "Create <path>": a relative path inside the workspace that isn't a file yet (the server checks it again). */
export function createCandidate(query: string, files: readonly string[]): string | null {
  const p = query.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  if (!p || p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.endsWith("/")) return null;
  if (p.split("/").some((part) => part === ".." || part === "." || part === "")) return null;
  return files.includes(p) ? null : p;
}

/** The speed control: away from 1× a Back to 1× button and the voice-off note (the voice plays only at 1×). */
export function speedUi(speed: number): { showNormal: boolean; voiceOff: boolean; title: string } {
  const off = !voiceAt(speed);
  return { showNormal: speed !== 1, voiceOff: off, title: "Playback speed — the voice only plays at 1×; at other speeds, subtitles only" };
}

/** A stored preference, or (saved before the renames) the same one under the old "pairspective." or "pairpilot." prefix. */
export function readStored(storage: Pick<Storage, "getItem">, key: string): string | null {
  if (!key.startsWith("kaksin.")) return storage.getItem(key);
  const rest = key.slice("kaksin.".length);
  return storage.getItem(key) ?? storage.getItem(`pairspective.${rest}`) ?? storage.getItem(`pairpilot.${rest}`);
}


/**
 * The one card in the middle of the editor: the agent's question, else its sentence, else my
 * message, else the thinking card. My message while it thinks rides on the thinking card ("You: …").
 */
export function centerCard(p: { question: boolean; subtitle: Subtitle | null; thinking: boolean }): { kind: "question" | "agent" | "navigator" | "thinking" | null; you: string | null } {
  if (p.question) return { kind: "question", you: null };
  if (p.subtitle?.role === "agent") return { kind: "agent", you: null };
  if (p.subtitle?.role === "navigator") return p.thinking ? { kind: "thinking", you: p.subtitle.text } : { kind: "navigator", you: null };
  return { kind: p.thinking ? "thinking" : null, you: null };
}

/**
 * How far to scroll (px, + is down) so the typed line (its top and bottom in the viewport)
 * clears the centred card's band: just above the card (a `margin` gap), or below it when
 * there's no room above; 0 when it's already clear (or neither fits).
 */
export function clearOfBand(line: { top: number; bottom: number }, band: { top: number; bottom: number }, viewport: number, margin = 8): number {
  if (line.bottom <= band.top || line.top >= band.bottom) return 0;
  const options: number[] = [];
  const up = line.bottom - band.top + margin;
  if (line.top - up >= 0) options.push(up);
  const down = line.top - band.bottom - margin;
  if (line.bottom - down <= viewport) options.push(down);
  return options[0] ?? 0;
}

/** The Changes pane's head: "3 edits · 2 files" ("" with none). */
export function changesHead(chapters: readonly Chapter[]): string {
  if (!chapters.length) return "";
  const files = new Set(chapters.map((c) => c.card.path)).size;
  return `${chapters.length} edit${chapters.length === 1 ? "" : "s"} · ${files} file${files === 1 ? "" : "s"}`;
}

/** One row of the file explorer: a group heading, a folder, a file, or (at the wheel) "Create <path>". */
export interface ExplorerRow {
  kind: "group" | "dir" | "file" | "create";
  /** The folder's or file's path ("" for a group heading); the new path for "create". */
  path: string;
  name: string;
  depth: number;
  open?: boolean;
  recent?: boolean;
  /** The file the editor shows. */
  current?: boolean;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);

/**
 * The explorer's rows: with no query, the recent files (that still exist) under "Recent",
 * then "All files" as a tree (folders first, then files, alphabetically; a folder open when
 * expanded or on the way to the shown file). Searching: only the matching files, every
 * folder on their way open; at the wheel, "Create <path>" for a new one.
 */
export function explorerRows(p: { files: readonly string[]; recent: readonly string[]; query: string; expanded: ReadonlySet<string>; current: string | null; create: string | null; collapsed?: ReadonlySet<string> }): ExplorerRow[] {
  const q = p.query.trim();
  const shown = q ? quickOpenMatches(p.files, q) : [...p.files];
  const open = new Set(p.expanded);
  const ancestors = (f: string) => f.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"));
  // The shown file's folders are open (unless closed by hand).
  if (p.current) for (const a of ancestors(p.current)) if (!p.collapsed?.has(a)) open.add(a);
  if (q) for (const f of shown) for (const a of ancestors(f)) open.add(a);
  const out: ExplorerRow[] = [];
  if (!q) {
    const have = new Set(p.files);
    const recent = [...new Set(p.recent)].filter((r) => have.has(r));
    if (recent.length) {
      out.push({ kind: "group", path: "", name: "Recent", depth: 0 });
      for (const r of recent) out.push({ kind: "file", path: r, name: r, depth: 0, recent: true, ...(r === p.current ? { current: true } : {}) });
      out.push({ kind: "group", path: "", name: "All files", depth: 0 });
    }
  }
  // The tree: each folder's subfolders, then its files.
  const dirs = new Map<string, Set<string>>();
  const filesIn = new Map<string, string[]>();
  for (const f of shown) {
    const parts = f.split("/");
    for (let i = 0; i < parts.length - 1; i++) {
      const parent = parts.slice(0, i).join("/");
      const set = dirs.get(parent) ?? new Set<string>();
      set.add(parts.slice(0, i + 1).join("/"));
      dirs.set(parent, set);
    }
    const dir = parts.slice(0, -1).join("/");
    filesIn.set(dir, [...(filesIn.get(dir) ?? []), f]);
  }
  const name = (x: string) => x.slice(x.lastIndexOf("/") + 1);
  const walk = (dir: string, depth: number) => {
    for (const d of [...(dirs.get(dir) ?? [])].sort((a, b) => byName(name(a), name(b)))) {
      const isOpen = open.has(d);
      out.push({ kind: "dir", path: d, name: name(d), depth, open: isOpen });
      if (isOpen) walk(d, depth + 1);
    }
    for (const f of (filesIn.get(dir) ?? []).sort((a, b) => byName(name(a), name(b)))) out.push({ kind: "file", path: f, name: name(f), depth, ...(f === p.current ? { current: true } : {}) });
  };
  walk("", 0);
  if (q && p.create) out.push({ kind: "create", path: p.create, name: `Create ${p.create}`, depth: 0 });
  return out;
}

export interface BoardRow {
  name: string;
  type: BoardType;
  path: string;
  label: string;
  current: boolean;
}

/** The Boards pane: each board, its type, and whether it's the one shown. */
export function boardRows(boards: readonly BoardMeta[], shownPath: string | null): BoardRow[] {
  return boards.map((b) => ({ name: b.name, type: b.type, path: boardPath(b.name), label: b.type === "notes" ? "Notes" : "Sketch", current: shownPath === boardPath(b.name) }));
}

/** The shown board's name and type (null: not a board; type null: no such board any more). */
export function boardHeader(path: string | null, boards: readonly BoardMeta[], historical?: BoardType, behind = false): { name: string; type: BoardType | null; label: string } | null {
  const name = boardNameOf(path);
  if (name === null) return null;
  const b = boards.find((x) => sameBoardName(x.name, name));
  // Rewound: the board as it was at the playhead (its name may since belong to another board).
  if (behind && historical && (!b || b.type !== historical)) return { name, type: historical, label: `${historical === "notes" ? "Notes" : "Sketch"} board (as it was)` };
  if (b) return { name, type: b.type, label: b.type === "notes" ? "Notes board" : "Sketch board" };
  // Not listed any more (renamed or deleted): as its history had it.
  if (historical) return { name, type: historical, label: `${historical === "notes" ? "Notes" : "Sketch"} board (renamed or deleted)` };
  return { name, type: null, label: "Board (deleted)" };
}
