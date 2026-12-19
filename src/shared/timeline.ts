/**
 * The pairing timeline: everything the UI showed, stamped with a timeline clock,
 * so a playhead can replay any moment (a DVR on a live stream). The live edge is
 * the timeline's "now"; the clock stands still while the driver is held (paused,
 * or the navigator is rewound) or idle, so catching up is always possible.
 * In memory for the page's lifetime. Pure and clock-injected.
 */

import { PLAY_SPEEDS, type EditCard } from "./protocol";
import { miniDiff } from "./editScript";
import { changeHunks, type Author } from "./changes";
import { setLabelInScene } from "./sketch";

/** Just a time source. */
export interface Clock {
  now(): number;
}

export type TimelineInput =
  /** An edit starts: `content` is what it types over; `original` the file before it (null: it did not exist), when that differs. */
  | { kind: "open"; path: string; content: string; original?: string | null; boardType?: "notes" | "sketch" }
  | { kind: "saved" | "rollback"; path: string; content: string }
  /** show_file: lines outlined in `path` (not an editor change), until the next editor step, edit, command, tool step or question. */
  | { kind: "show"; path: string; fromLine: number; toLine: number }
  /** show_board: elements (or a region) of a Sketch board pointed at, with the same lifetime as show_file's outline. */
  | { kind: "point"; path: string; ids?: string[]; region?: { x: number; y: number; width: number; height: number } }
  /** The agent deleted the file (delete_file). */
  | { kind: "removed"; path: string }
  | { kind: "insert"; path: string; at: number; text: string }
  /** A Sketch board's scene (a snapshot as drawing goes) and a label being typed in it. */
  | { kind: "scene"; path: string; content: string; focus?: string[] }
  | { kind: "label"; path: string; id: string; text: string }
  | { kind: "delete"; path: string; from: number; to: number }
  | { kind: "highlight"; path: string; from: number; to: number }
  | { kind: "sentence"; text: string }
  | { kind: "sentence_end" }
  | { kind: "command"; id: string; command: string }
  /** One of the backend's own tools (web, MCP, a sub-agent): its arguments, then its result. */
  | { kind: "tool"; id: string; tool: string; label: string; args: string }
  | { kind: "tool_end"; id: string; result: string }
  | { kind: "output"; id: string; data: string }
  /** `changed`: files the command changed. */
  | { kind: "exit"; id: string; code: number | null; timedOut: boolean; killed: boolean; changed?: string[]; shown?: boolean }
  | { kind: "navigator"; text: string }
  | { kind: "question"; text: string }
  /** An edit's beats: the file-switch interstitial, its chapter card, the countdown before typing, and "go". */
  | { kind: "switch"; from: string; to: string; newFile: boolean; why: string }
  | { kind: "card"; card: EditCard }
  | { kind: "countdown"; ms: number }
  | { kind: "go" }
  /** The navigator saved a file at the wheel (`drive` counts their turns at the wheel). */
  | { kind: "nav"; path: string; content: string; original: string | null; created: boolean; drive: number; boardType?: "notes" | "sketch" };

export type TimelineEvent = TimelineInput & { t: number };

type EditorEvent = Exclude<Extract<TimelineEvent, { path: string }>, { kind: "show" | "point" }>;
export type EditorInput = Exclude<Extract<TimelineInput, { path: string }>, { kind: "show" | "point" }>;

export interface TimelineDoc {
  path: string;
  content: string;
  /** The agent's caret, or null when it is not typing. */
  caret: number | null;
  highlight: { from: number; to: number } | null;
  /** The agent deleted it: it's gone at this moment. */
  deleted?: boolean;
  /** A Sketch board: the elements being drawn (the view follows them). */
  focus?: string[];
}

/** A file at a moment: a known version, known not to exist yet, or no history for it (never edited this lifetime). */
export type FileVersion = { state: "known"; content: string } | { state: "absent" } | { state: "unknown" };

export type SubtitleRole = "agent" | "navigator" | "question";
export interface Subtitle {
  role: SubtitleRole;
  text: string;
}

export interface CommandState {
  id: string;
  command: string;
  output: string;
  code: number | null;
  done: boolean;
  timedOut: boolean;
  killed: boolean;
  changed: string[];
  /** The backend's own shell: its changes are steps of their own, not a warning. */
  shown: boolean;
}

export type MarkerKind = "command" | "question" | "tool";

/** One of the backend's own tools at the playhead: what it was called with, and (once back) its result. */
export interface ToolStepState {
  id: string;
  tool: string;
  label: string;
  args: string;
  result: string | null;
}
export interface TimelineMarker {
  t: number;
  kind: MarkerKind;
  label: string;
}

/** One edit as a chapter: from its card to the next one. `n` is 1-based. A navigator chapter is one file they changed at the wheel. */
export interface Chapter {
  n: number;
  t: number;
  card: EditCard;
  author: "agent" | "navigator";
}

/** What covers the editor at a moment: the file-switch interstitial, or an edit's card (and its countdown). */
export type Overlay =
  | { kind: "switch"; from: string; to: string; newFile: boolean; why: string }
  | { kind: "card"; chapter: Chapter; countdown: { elapsed: number; ms: number } | null }
  | null;

/**
 * What ends show_file's outline (as the Workstreams tile's FOCUS_ENDS): the agent's next editor
 * step, an edit (its interstitial, card, countdown, go), a command starting, one of the
 * backend's tool steps starting, or a question. Speech, my messages, a command's output and
 * exit and a tool's end don't.
 */
const SHOW_ENDS = new Set(["open", "saved", "rollback", "insert", "delete", "highlight", "nav", "removed", "scene", "label", "card", "switch", "countdown", "go", "command", "tool", "question"]);

const EDITOR_KINDS = new Set(["open", "saved", "rollback", "insert", "delete", "highlight", "nav", "removed", "scene", "label"]);
const SNAPSHOT_KINDS = new Set(["open", "saved", "rollback", "nav", "removed", "scene"]);

/** A navigator chapter's card: the file they changed this drive, as a diff of their saves. */
export function navigatorCard(path: string, original: string | null, content: string): EditCard {
  const name = path.split("/").pop() ?? path;
  const { added, removed, lines } = miniDiff(original ?? "", content);
  const hunks = changeHunks(original, content).filter((h) => h.kind !== "del" || h.start > 0);
  const first = hunks[0];
  const last = hunks[hunks.length - 1];
  return {
    path,
    title: `You ${original === null ? "created" : "edited"} ${name}`,
    titled: false,
    why: "",
    op: original === null ? "create" : "overwrite",
    fromLine: original === null || !first ? 0 : Math.max(1, first.start),
    toLine: original === null || !last ? 0 : Math.max(1, last.end),
    target: null,
    added,
    removed,
    preview: lines,
    typeChars: 0,
    eraseChars: 0,
    fullChars: 0,
  };
}

function isEditor(e: TimelineEvent): e is EditorEvent {
  return EDITOR_KINDS.has(e.kind);
}

/** m:ss of a duration. */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The index just past the last event at or before `t` (events are in time order). */
function upTo<T extends { t: number }>(events: readonly T[], t: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid]!.t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class Timeline {
  private readonly origin: number;
  private frozenMs = 0;
  private frozenSince: number | null = null;
  private readonly all: TimelineEvent[] = [];
  private readonly editor: EditorEvent[] = [];
  private readonly byPath = new Map<string, EditorEvent[]>();
  /** Each file as it was before the agent first touched it (null: it did not exist). */
  private readonly baselines = new Map<string, string | null>();
  private readonly chapterList: Chapter[] = [];
  /** Navigator chapters by drive and file (updated as they save). */
  private readonly navChapters = new Map<string, Chapter>();
  /** Each board path's type, from its frames (a board renamed or deleted since replays as what it was). */
  private readonly boardTypes = new Map<string, "notes" | "sketch">();

  constructor(private readonly clock: Clock) {
    this.origin = clock.now();
  }

  /** The live edge: timeline time, which stands still while frozen. */
  now(): number {
    const frozen = this.frozenMs + (this.frozenSince === null ? 0 : this.clock.now() - this.frozenSince);
    return this.clock.now() - this.origin - frozen;
  }

  freeze(): void {
    if (this.frozenSince === null) this.frozenSince = this.clock.now();
  }

  unfreeze(): void {
    if (this.frozenSince === null) return;
    this.frozenMs += this.clock.now() - this.frozenSince;
    this.frozenSince = null;
  }

  get events(): readonly TimelineEvent[] {
    return this.all;
  }

  /** Records an event at the live edge; returns its time. */
  record(input: TimelineInput): number {
    const e = { ...input, t: this.now() } as TimelineEvent;
    this.all.push(e);
    if (isEditor(e)) {
      if ((e.kind === "open" || e.kind === "nav") && e.boardType) this.boardTypes.set(e.path, e.boardType);
      else if (e.kind === "scene" || e.kind === "label") this.boardTypes.set(e.path, "sketch");
      this.editor.push(e);
      let list = this.byPath.get(e.path);
      if (!list) {
        this.byPath.set(e.path, (list = []));
        // A baseline the server sent after a reload (null too: created this session) wins.
        if (e.kind === "open" && !this.baselines.has(e.path)) this.baselines.set(e.path, e.original !== undefined ? e.original : e.content);
        if (e.kind === "nav" && !this.baselines.has(e.path)) this.baselines.set(e.path, e.original);
      }
      list.push(e);
      if (e.kind === "nav") {
        const key = `${e.drive}\u0000${e.path}`;
        const existing = this.navChapters.get(key);
        if (existing) existing.card = navigatorCard(e.path, e.original, e.content);
        else {
          const chapter: Chapter = { n: this.chapterList.length + 1, t: e.t, card: navigatorCard(e.path, e.original, e.content), author: "navigator" };
          this.navChapters.set(key, chapter);
          this.chapterList.push(chapter);
        }
      }
    } else if (e.kind === "card") this.chapterList.push({ n: this.chapterList.length + 1, t: e.t, card: e.card, author: "agent" });
    return e.t;
  }

  /** A board path's type at `t`: from its latest frame at or before `t` that says (a name reused for another type replays right). */
  boardTypeAt(path: string, t: number): "notes" | "sketch" | undefined {
    const list = this.byPath.get(path) ?? [];
    for (let i = upTo(list, t) - 1; i >= 0; i--) {
      const e = list[i]!;
      if (e.kind === "scene" || e.kind === "label") return "sketch";
      if ((e.kind === "open" || e.kind === "nav") && e.boardType) return e.boardType;
    }
    return undefined;
  }

  /** A board path's type as its frames had it (undefined: none seen). */
  boardType(path: string): "notes" | "sketch" | undefined {
    return this.boardTypes.get(path);
  }

  /** A file's content before this page saw it edited (sent by the server after a reload). */
  seedBaseline(path: string, content: string | null): void {
    if (!this.baselines.has(path)) this.baselines.set(path, content);
  }

  /** `path` before its first edit: its content, null (it did not exist), or undefined (no history). */
  baseline(path: string): string | null | undefined {
    return this.baselines.get(path);
  }

  /** `path`'s versions up to `t`, oldest first: its baseline, then each save (by the agent or the navigator). */
  versions(path: string, t: number): Array<{ content: string | null; author: Author | null }> {
    const out: Array<{ content: string | null; author: Author | null }> = [];
    if (this.baselines.has(path)) out.push({ content: this.baselines.get(path)!, author: null });
    let drive: number | null = null;
    for (const e of this.byPath.get(path) ?? []) {
      if (e.t > t) break;
      if (e.kind === "saved" || e.kind === "rollback") {
        out.push({ content: e.content, author: "agent" });
        drive = null;
      } else if (e.kind === "removed") {
        out.push({ content: null, author: "agent" });
        drive = null;
      } else if (e.kind === "nav") {
        // A drive's first save: the file before it is its provenance boundary. What led there
        // (agent saves this page never saw, e.g. before a reload) isn't the navigator's.
        if (e.drive !== drive && out.length > 0 && out[out.length - 1]!.content !== e.original) out.push({ content: e.original, author: "agent" });
        out.push({ content: e.content, author: "navigator" });
        drive = e.drive;
      }
    }
    return out;
  }

  /** The navigator has saved `path` (its change marks need attributing). */
  hasNavigatorEdits(path: string): boolean {
    return (this.byPath.get(path) ?? []).some((e) => e.kind === "nav");
  }

  /** The edits, in order: the timeline's chapters. */
  chapters(): readonly Chapter[] {
    return this.chapterList;
  }

  /** The index of the chapter playing at `t` (the latest that started), or -1 before the first. */
  chapterAt(t: number): number {
    return upTo(this.chapterList, t) - 1;
  }

  /** What covers the editor at `t`: an interstitial, a card with its countdown, or nothing. */
  overlayAt(t: number): Overlay {
    let countdown: Extract<TimelineEvent, { kind: "countdown" }> | null = null;
    for (let i = upTo(this.all, t) - 1; i >= 0; i--) {
      const e = this.all[i]!;
      switch (e.kind) {
        case "switch":
          return countdown ? null : { kind: "switch", from: e.from, to: e.to, newFile: e.newFile, why: e.why };
        case "countdown":
          countdown ??= e;
          break;
        case "card": {
          const chapter = this.chapterList[this.chapterAt(e.t)];
          if (!chapter) return null;
          return { kind: "card", chapter, countdown: countdown ? { elapsed: Math.max(0, t - countdown.t), ms: countdown.ms } : null };
        }
        case "sentence":
        case "sentence_end":
        case "highlight":
        case "output":
          break;
        case "open":
          // The card follows its editor_open: the interstitial before it still shows.
          break;
        default:
          return null;
      }
    }
    return null;
  }

  /** show_file's outline at `t` (null: none). */
  showAt(t: number): { path: string; fromLine: number; toLine: number } | null {
    for (let i = upTo(this.all, t) - 1; i >= 0; i--) {
      const e = this.all[i]!;
      if (e.kind === "show") return { path: e.path, fromLine: e.fromLine, toLine: e.toLine };
      if (e.kind === "point" || SHOW_ENDS.has(e.kind)) return null;
    }
    return null;
  }

  /** show_board's outline at `t` (null: none). */
  pointAt(t: number): { path: string; ids?: string[]; region?: { x: number; y: number; width: number; height: number } } | null {
    for (let i = upTo(this.all, t) - 1; i >= 0; i--) {
      const e = this.all[i]!;
      if (e.kind === "point") return { path: e.path, ...(e.ids ? { ids: e.ids } : {}), ...(e.region ? { region: e.region } : {}) };
      if (e.kind === "show" || SHOW_ENDS.has(e.kind)) return null;
    }
    return null;
  }

  /** The time of the last navigator message at or before `t` (null: none). */
  lastNavigatorAt(t: number): number | null {
    for (let i = upTo(this.all, t) - 1; i >= 0; i--) if (this.all[i]!.kind === "navigator") return this.all[i]!.t;
    return null;
  }

  markers(): TimelineMarker[] {
    const commands = new Map<string, string>();
    const out: TimelineMarker[] = [];
    for (const e of this.all) {
      if (e.kind === "navigator") out.push({ t: e.t, kind: "question", label: e.text });
      else if (e.kind === "command") commands.set(e.id, e.command);
      else if (e.kind === "exit") out.push({ t: e.t, kind: "command", label: `${commands.get(e.id) ?? ""} → exit ${e.code ?? "?"}` });
      else if (e.kind === "tool") commands.set(e.id, e.tool);
      else if (e.kind === "tool_end") out.push({ t: e.t, kind: "tool", label: `${commands.get(e.id) ?? ""} → ${e.result.split("\n")[0]!.slice(0, 80)}` });
    }
    return out;
  }

  /** Every file the agent showed. */
  paths(): string[] {
    return [...this.byPath.keys()].sort();
  }

  hasFile(path: string): boolean {
    return this.byPath.has(path);
  }

  /** The agent's file at `t` (or `path`'s), rebuilt from the latest snapshot before it. */
  docAt(t: number, path?: string): TimelineDoc | null {
    const events = path === undefined ? this.editor : this.byPath.get(path);
    if (!events) return null;
    const end = upTo(events, t);
    if (end === 0) return null;
    const target = events[end - 1]!.path;
    const list = this.byPath.get(target)!;
    const last = upTo(list, t);
    let start = last - 1;
    while (start > 0 && !SNAPSHOT_KINDS.has(list[start]!.kind)) start--;
    let doc: TimelineDoc = { path: target, content: "", caret: null, highlight: null };
    for (let i = start; i < last; i++) doc = applyEditor(doc, list[i]!);
    return doc;
  }

  /** `path` at `t`: before its first edit, what it was then (or that it did not exist); never touched: unknown. */
  versionAt(path: string, t: number): FileVersion {
    const doc = this.docAt(t, path);
    if (doc?.deleted) return { state: "absent" };
    if (doc) return { state: "known", content: doc.content };
    if (!this.baselines.has(path)) return { state: "unknown" };
    const before = this.baselines.get(path)!;
    return before === null ? { state: "absent" } : { state: "known", content: before };
  }

  fileAt(path: string, t: number): string | null {
    const doc = this.docAt(t, path);
    return doc && !doc.deleted ? doc.content : null;
  }

  subtitleAt(t: number): Subtitle | null {
    const end = upTo(this.all, t);
    let sentence: Extract<TimelineEvent, { kind: "sentence" }> | null = null;
    let sentenceOver = false;
    let navigator: Extract<TimelineEvent, { kind: "navigator" }> | null = null;
    // Scanning back, whichever is met first is the later event (times can tie while the clock stands still).
    let navigatorLater = false;
    for (let i = end - 1; i >= 0; i--) {
      const e = this.all[i]!;
      if (e.kind === "question" && !navigator) return { role: "question", text: e.text };
      if (e.kind === "navigator" && !navigator) {
        navigator = e;
        navigatorLater = !sentence;
      }
      if (e.kind === "sentence_end" && !sentence) sentenceOver = true;
      if (e.kind === "sentence" && !sentence) sentence = e;
      if (navigator && sentence) break;
    }
    if (navigator && navigatorLater) return { role: "navigator", text: navigator.text };
    if (sentence && !sentenceOver) return { role: "agent", text: sentence.text };
    return null;
  }

  /** The latest command at `t`, until the agent starts editing again. */
  commandAt(t: number): CommandState | null {
    const end = upTo(this.all, t);
    let start = -1;
    for (let i = end - 1; i >= 0; i--) {
      const e = this.all[i]!;
      if (e.kind === "open") return null;
      if (e.kind === "command") {
        start = i;
        break;
      }
    }
    if (start < 0) return null;
    const first = this.all[start] as Extract<TimelineEvent, { kind: "command" }>;
    const cmd: CommandState = { id: first.id, command: first.command, output: "", code: null, done: false, timedOut: false, killed: false, changed: [], shown: false };
    for (let i = start + 1; i < end; i++) {
      const e = this.all[i]!;
      if (e.kind === "output" && e.id === cmd.id) cmd.output += e.data;
      else if (e.kind === "exit" && e.id === cmd.id) Object.assign(cmd, { code: e.code, done: true, timedOut: e.timedOut, killed: e.killed, changed: e.changed ?? [], shown: e.shown === true });
    }
    return cmd;
  }

  /** The latest of the backend's own tool steps at `t`, until the agent edits or runs a command again. */
  toolAt(t: number): ToolStepState | null {
    const end = upTo(this.all, t);
    for (let i = end - 1; i >= 0; i--) {
      const e = this.all[i]!;
      if (e.kind === "open" || e.kind === "command") return null;
      if (e.kind !== "tool") continue;
      const step: ToolStepState = { id: e.id, tool: e.tool, label: e.label, args: e.args, result: null };
      for (let j = i + 1; j < end; j++) {
        const f = this.all[j]!;
        if (f.kind === "tool_end" && f.id === e.id) step.result = f.result;
      }
      return step;
    }
    return null;
  }

  /** Sentences that start after `from` and at or before `to`. */
  sentencesIn(from: number, to: number): Array<Extract<TimelineEvent, { kind: "sentence" }>> {
    const out: Array<Extract<TimelineEvent, { kind: "sentence" }>> = [];
    for (let i = upTo(this.all, from); i < this.all.length && this.all[i]!.t <= to; i++) {
      const e = this.all[i]!;
      if (e.kind === "sentence") out.push(e);
    }
    return out;
  }
}

/**
 * An editor frame applied to a document: one reducer for the live document and for
 * replays. A frame for another file leaves the document as it is.
 */
export function applyEditorEvent(doc: TimelineDoc | null, e: EditorInput): TimelineDoc | null {
  if (e.kind === "open" || e.kind === "saved" || e.kind === "rollback" || e.kind === "nav" || e.kind === "removed" || e.kind === "scene") return applyEditor({ path: e.path, content: "", caret: null, highlight: null }, e);
  return doc && doc.path === e.path ? applyEditor(doc, e) : doc;
}

function applyEditor(doc: TimelineDoc, e: EditorInput): TimelineDoc {
  const c = doc.content;
  switch (e.kind) {
    case "open":
      // No caret yet: it appears where the typing starts (never at the end of the file, which would scroll there first).
      return { path: e.path, content: e.content, caret: null, highlight: null };
    case "saved":
    case "rollback":
    case "nav":
      return { path: e.path, content: e.content, caret: null, highlight: null };
    case "insert":
      return { ...doc, content: c.slice(0, e.at) + e.text + c.slice(e.at), caret: e.at + e.text.length, highlight: null };
    case "delete":
      // Erasing ends a highlight, as typing does (live and in replays alike).
      return { ...doc, content: c.slice(0, e.from) + c.slice(e.to), caret: e.from, highlight: null };
    case "highlight":
      return { ...doc, highlight: { from: e.from, to: e.to } };
    case "removed":
      return { path: e.path, content: "", caret: null, highlight: null, deleted: true };
    case "scene":
      return { path: e.path, content: e.content, caret: null, highlight: null, ...(e.focus?.length ? { focus: e.focus } : {}) };
    case "label":
      return { ...doc, content: setLabelInScene(c, e.id, e.text) };
  }
}

/** The player's speeds, slowest first. */
export const SPEEDS = PLAY_SPEEDS;

/** One step slower (-1) or faster (+1) along {@link SPEEDS}, clamped at the ends. */
export function stepSpeed(speed: number, dir: 1 | -1): number {
  let i = SPEEDS.findIndex((s) => s >= speed - 1e-9);
  if (i < 0) i = SPEEDS.length - 1;
  else if (SPEEDS[i]! > speed + 1e-9 && dir > 0) i--;
  return SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + dir))]!;
}

/** "1×", "0.75×", "1.25×". */
export function formatSpeed(speed: number): string {
  return `${Number(speed.toFixed(2))}×`;
}

/** Where "start of this edit" goes: this chapter's start, or (pressed again within `windowMs`) the one before. -1: the very start. */
export function restartTarget(chapters: readonly { t: number }[], position: number, last: { at: number; index: number } | null, now: number, windowMs = 1500): number {
  if (last && now - last.at <= windowMs) return Math.max(-1, last.index - 1);
  return upTo(chapters, position) - 1;
}

/** The next chapter after `position` (-1: none, so live). */
export function nextChapter(chapters: readonly { t: number }[], position: number): number {
  const i = upTo(chapters, position);
  return i < chapters.length ? i : -1;
}

/**
 * The playhead: live (following the edge) or at a past time, playing forward at a
 * speed. Positions are timeline times; `live` is the current edge.
 */
export class Playback {
  private at: number | null = null;
  speed = 1;

  get behind(): boolean {
    return this.at !== null;
  }

  position(live: number): number {
    return this.at === null ? live : Math.min(this.at, live);
  }

  behindMs(live: number): number {
    return live - this.position(live);
  }

  seek(t: number, live: number): void {
    if (t >= live) this.live();
    else this.at = Math.max(0, t);
  }

  live(): void {
    this.at = null;
  }

  /** Moves by `realMs` of playing at the current speed; it stops at live. */
  tick(realMs: number, live: number): { from: number; to: number; reachedLive: boolean } {
    if (this.at === null) return { from: live, to: live, reachedLive: false };
    const from = this.position(live);
    const to = from + realMs * this.speed;
    if (to >= live) {
      this.live();
      return { from, to: live, reachedLive: true };
    }
    this.at = to;
    return { from, to, reachedLive: false };
  }
}
