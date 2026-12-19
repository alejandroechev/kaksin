/**
 * The player: a DVR on the driver's live stream. It records every frame the
 * server sends into a {@link Timeline}, keeps the playhead ({@link Playback}),
 * and decides when the driver must hold — while I'm paused or behind live — by
 * telling the server (`hold`). Going behind live is a handshake: the server
 * holds its gate at once and answers `rewind_ready` only when no save or command
 * is in flight, so disk never changes while I look at the past. DOM-free.
 */
import { Playback, Timeline, applyEditorEvent, nextChapter, restartTarget, stepSpeed, type Chapter, type CommandState, type ToolStepState, type FileVersion, type EditorInput, type Overlay, type Subtitle, type TimelineDoc, type TimelineMarker } from "../shared/timeline";
import { chipLabel, lineCount, withContext, type SelectionChip, type ViewingContext } from "../shared/context";
import { voiceAt, type AgentStatus, type ServerMessage } from "../shared/protocol";
import type { WheelState } from "../shared/wheel";

export const PLAYBACK_TICK_MS = 50;

export interface PlayerClock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export interface PlayerDeps {
  clock: PlayerClock;
  /** Hold the driver (paused, behind, or a rewind pending) or let it run; `rewind` asks to go behind. */
  hold(hold: boolean, rewind?: number): void;
  /** Send my words; `message` is what the driver receives, `label` what the transcript shows. */
  utter(text: string, message: string, label: string): void;
  /** The live voice parks while the driver is held (its sentence replays on release). */
  liveVoice: { park(): void; unpark(): void };
  /** Past sentences, spoken again while replaying at 1×. */
  replay: { speak(text: string): void; cancel(): void };
  /** The player's speed changed (the live driver paces by it too). */
  onSpeed?(speed: number): void;
  onChange(): void;
}

export interface LiveDoc {
  path: string;
  content: string;
  caret: number | null;
  highlight: { from: number; to: number } | null;
  /** delete_file removed it. */
  deleted?: boolean;
  /** A Sketch board: the elements being drawn. */
  focus?: string[];
}

export interface PlayerView {
  behind: boolean;
  behindMs: number;
  position: number;
  live: number;
  speed: number;
  paused: boolean;
  /** A rewind waits for a save or a command in flight. */
  pending: "write" | "command" | null;
  markers: TimelineMarker[];
  doc: TimelineDoc | LiveDoc | null;
  subtitle: Subtitle | null;
  command: CommandState | null;
  /** One of the backend's own tool steps (web, MCP, a sub-agent) at the playhead. */
  tool: ToolStepState | null;
  /** show_file's outline at the playhead. */
  show: { path: string; fromLine: number; toLine: number } | null;
  /** show_board's outline at the playhead. */
  point: { path: string; ids?: string[]; region?: { x: number; y: number; width: number; height: number } } | null;
  /** The edits as chapters, and the one at the playhead (-1: before the first). */
  chapters: readonly Chapter[];
  chapter: number;
  /** The file-switch interstitial or the chapter card covering the editor. */
  overlay: Overlay;
  /** Who drives, and whether it's this tab. */
  wheel: { state: WheelState; mine: boolean };
  /** This tab is at the wheel: the player's controls are off, it stays live. */
  driving: boolean;
}

/** "Start of this edit" pressed twice within this long goes to the edit before. */
export const RESTART_WINDOW_MS = 1500;

export interface SubmitContext {
  selections: readonly SelectionChip[];
  /** What the editor shows (sent only while behind): its file, visible lines and content. */
  viewing?: { path: string; content: string; startLine: number; endLine: number; current?: boolean };
}

interface PendingNav {
  id: number;
  kind: "write" | "command" | null;
  actions: Array<() => void>;
}

type EditorFrame = Extract<ServerMessage, { type: "editor_open" | "editor_insert" | "editor_delete" | "editor_highlight" | "editor_saved" | "editor_rollback" | "editor_removed" | "editor_scene" | "editor_label" }>;

/** A server editor frame as a timeline event. */
function editorInput(msg: EditorFrame): EditorInput {
  switch (msg.type) {
    case "editor_open":
      return { kind: "open", path: msg.path, content: msg.content, ...(msg.original !== undefined ? { original: msg.original } : {}), ...(msg.boardType ? { boardType: msg.boardType } : {}) };
    case "editor_insert":
      return { kind: "insert", path: msg.path, at: msg.at, text: msg.text };
    case "editor_delete":
      return { kind: "delete", path: msg.path, from: msg.from, to: msg.to };
    case "editor_highlight":
      return { kind: "highlight", path: msg.path, from: msg.from, to: msg.to };
    case "editor_saved":
      return { kind: "saved", path: msg.path, content: msg.content };
    case "editor_rollback":
      return { kind: "rollback", path: msg.path, content: msg.content };
    case "editor_removed":
      return { kind: "removed", path: msg.path };
    case "editor_scene":
      return msg.focus?.length ? { kind: "scene", path: msg.path, content: msg.content, focus: msg.focus } : { kind: "scene", path: msg.path, content: msg.content };
    case "editor_label":
      return { kind: "label", path: msg.path, id: msg.id, text: msg.text };
  }
}

export class Player {
  private timeline: Timeline;
  private readonly playback = new Playback();
  private status: AgentStatus = "idle";
  private userPaused = false;
  /** The ask box's first keystroke paused it. */
  private askHeld = false;
  private pendingNav: PendingNav | null = null;
  private navSeq = 0;
  private held = false;
  private ticker: AbortController | null = null;
  private replayInclusive = true;
  private replaying = false;
  private liveDoc: LiveDoc | null = null;
  private chipSeq = 0;
  private markersCache: { length: number; markers: TimelineMarker[] } = { length: -1, markers: [] };
  private lastRestart: { at: number; index: number } | null = null;
  private wheel: { state: WheelState; mine: boolean } = { state: "agent", mine: false };
  /** The voice lab holds the driver while a sample plays (not a pause of mine). */
  private labHeld = false;

  constructor(private readonly deps: PlayerDeps) {
    this.timeline = new Timeline(deps.clock);
    this.timeline.freeze();
  }

  /** A new session: an empty timeline, at live. */
  reset(): void {
    this.ticker?.abort();
    this.ticker = null;
    this.cancelReplay();
    this.pendingNav = null;
    this.timeline = new Timeline(this.deps.clock);
    this.playback.live();
    this.userPaused = false;
    this.askHeld = false;
    this.liveDoc = null;
    this.markersCache = { length: -1, markers: [] };
    this.lastRestart = null;
    this.applyGate();
    this.deps.onChange();
  }

  /** After a reconnect: the server dropped this client's hold with the old socket; send it again. */
  resync(): void {
    this.deps.hold(this.held);
  }

  /** Files' contents before their first edit this session (after a reload, from the server). */
  seedBaselines(baselines: Record<string, string | null> | undefined): void {
    for (const [path, content] of Object.entries(baselines ?? {})) this.timeline.seedBaseline(path, content);
  }

  /** The live document after a reload (the timeline starts empty). */
  restoreLiveDoc(doc: { path: string; content: string } | null): void {
    this.liveDoc = doc ? { path: doc.path, content: doc.content, caret: doc.content.length, highlight: null } : null;
    this.deps.onChange();
  }

  /** Every frame from the server goes through here. */
  receive(msg: ServerMessage): void {
    const tl = this.timeline;
    switch (msg.type) {
      case "status":
        this.status = msg.status;
        this.applyGate();
        break;
      case "editor_open":
      case "editor_insert":
      case "editor_delete":
      case "editor_highlight":
      case "editor_saved":
      case "editor_rollback":
      case "editor_removed":
      case "editor_scene":
      case "editor_label": {
        const input = editorInput(msg);
        tl.record(input);
        // The live document goes through the same reducer as a replay.
        this.liveDoc = applyEditorEvent(this.liveDoc, input);
        break;
      }
      case "sentence_start":
        tl.record({ kind: "sentence", text: msg.text });
        break;
      case "sentence_end":
        tl.record({ kind: "sentence_end" });
        break;
      case "term_start":
        tl.record({ kind: "command", id: msg.id, command: msg.command });
        break;
      case "term_data":
        tl.record({ kind: "output", id: msg.id, data: msg.data });
        break;
      case "term_exit":
        tl.record({ kind: "exit", id: msg.id, code: msg.code, timedOut: msg.timedOut, killed: msg.killed, changed: msg.changed ?? [], ...(msg.shown ? { shown: true } : {}) });
        break;
      case "tool_step":
        if (msg.phase === "start") tl.record({ kind: "tool", id: msg.id, tool: msg.tool, label: msg.label, args: msg.args });
        else tl.record({ kind: "tool_end", id: msg.id, result: msg.result });
        break;
      case "editor_show":
        tl.record({ kind: "show", path: msg.path, fromLine: msg.fromLine, toLine: msg.toLine });
        break;
      case "board_show":
        tl.record({ kind: "point", path: msg.path, ...(msg.ids ? { ids: msg.ids } : {}), ...(msg.region ? { region: msg.region } : {}) });
        break;
      case "waiting_for_navigator":
        tl.record({ kind: "question", text: msg.question });
        break;
      case "file_switch":
        tl.record({ kind: "switch", from: msg.from, to: msg.to, newFile: msg.newFile, why: msg.why });
        break;
      case "edit_card":
        tl.record({ kind: "card", card: msg.card });
        break;
      case "edit_countdown":
        tl.record({ kind: "countdown", ms: msg.ms });
        break;
      case "edit_go":
        tl.record({ kind: "go" });
        break;
      case "wheel_saved":
        tl.record({ kind: "nav", path: msg.path, content: msg.content, original: msg.original, created: msg.created, drive: msg.drive, ...(msg.boardType ? { boardType: msg.boardType } : {}) });
        this.liveDoc = applyEditorEvent(this.liveDoc, { kind: "nav", path: msg.path, content: msg.content, original: msg.original, created: msg.created, drive: msg.drive });
        break;
      case "wheel": {
        this.wheel = { state: msg.state, mine: msg.mine };
        // Taking the wheel happens at live: the player goes there (and plays) for this tab.
        if (msg.mine && msg.state !== "agent") {
          this.pendingNav = null;
          this.playback.live();
          this.cancelReplay();
          this.askHeld = false;
          this.userPaused = false;
        }
        this.applyGate();
        break;
      }
      case "rewind_pending":
        if (this.pendingNav?.id === msg.id) this.pendingNav.kind = msg.kind;
        break;
      case "rewind_ready":
        if (this.pendingNav?.id === msg.id) this.flushNav();
        break;
      default:
        return;
    }
    this.deps.onChange();
  }

  get agentStatus(): AgentStatus {
    return this.status;
  }

  /** Every file the driver showed this lifetime. */
  paths(): string[] {
    return this.timeline.paths();
  }

  view(): PlayerView {
    const live = this.timeline.now();
    const at = this.playback.position(live);
    const events = this.timeline.events.length;
    if (this.markersCache.length !== events) this.markersCache = { length: events, markers: this.timeline.markers() };
    return {
      behind: this.playback.behind,
      behindMs: this.playback.behindMs(live),
      position: at,
      live,
      speed: this.playback.speed,
      paused: this.userPaused,
      pending: this.pendingNav ? (this.pendingNav.kind ?? null) : null,
      markers: this.markersCache.markers,
      doc: this.playback.behind ? this.timeline.docAt(at) : this.liveDoc,
      subtitle: this.timeline.subtitleAt(at),
      command: this.timeline.commandAt(at),
      tool: this.timeline.toolAt(at),
      show: this.timeline.showAt(at),
      point: this.timeline.pointAt(at),
      wheel: this.wheel,
      driving: this.driving,
      chapters: this.timeline.chapters(),
      chapter: this.timeline.chapterAt(at),
      overlay: this.timeline.overlayAt(at),
    };
  }

  /** The timeline (for the editor's change marks: baselines and past versions). */
  get history(): Timeline {
    return this.timeline;
  }

  /**
   * A file as the playhead shows it. While rewound: its version then, that it did not
   * exist yet, or "unknown" (no history: disk is only today's version, never the past).
   * At live: the driver's live document, else "unknown" (read the disk, which is now).
   */
  versionAtPlayhead(path: string): FileVersion {
    if (!this.playback.behind) return this.liveDoc?.path === path ? { state: "known", content: this.liveDoc.content } : { state: "unknown" };
    return this.timeline.versionAt(path, this.playback.position(this.timeline.now()));
  }

  /** A selection chip, taken as the selection is made: its text then, and how far behind live. */
  chip(path: string, startLine: number, endLine: number, text: string, current: boolean): SelectionChip {
    const behindMs = this.playback.behindMs(this.timeline.now());
    return { id: ++this.chipSeq, path, startLine, endLine, text, agoMs: behindMs, ...(current && this.playback.behind ? { current: true } : {}) };
  }

  // ---- the player's controls ----

  /** This tab is at the wheel. */
  get driving(): boolean {
    return this.wheel.state === "navigator" && this.wheel.mine;
  }

  /** The voice lab's own hold: the driver waits while a sample plays; my pause is untouched. */
  labHold(on: boolean): void {
    if (this.labHeld === on) return;
    this.labHeld = on;
    this.applyGate();
    this.deps.onChange();
  }

  /** ⏯ and Option+Space. */
  playPause(): void {
    if (this.driving) return;
    if (this.userPaused) this.resume();
    else this.pause();
  }

  pause(): void {
    if (this.userPaused) return;
    this.userPaused = true;
    this.cancelReplay();
    this.applyGate();
    this.deps.onChange();
  }

  /** Plays (from the playhead, when rewound) at the chosen speed. */
  resume(): void {
    this.askHeld = false;
    if (!this.userPaused) return;
    this.userPaused = false;
    this.replayInclusive = true;
    this.applyGate();
    this.deps.onChange();
  }

  /** The speed stepper (−/+ and Option+−/=): replay and the live driver follow it. */
  setSpeed(speed: number, opts: { quiet?: boolean } = {}): void {
    if (this.driving) return;
    if (speed === this.playback.speed) return;
    this.playback.speed = speed;
    // A voice that can't follow stops; subtitles go on.
    if (!voiceAt(speed)) this.cancelReplay();
    if (!opts.quiet) this.deps.onSpeed?.(speed);
    this.deps.onChange();
  }

  slower(): void {
    this.setSpeed(stepSpeed(this.playback.speed, -1));
  }

  faster(): void {
    this.setSpeed(stepSpeed(this.playback.speed, 1));
  }

  get speed(): number {
    return this.playback.speed;
  }

  /** Jumps to a timeline time (the timeline, a chapter, a Changes row); playing or paused as it was. */
  seek(t: number): void {
    if (this.driving) return;
    this.navigate(t < this.timeline.now(), () => {
      this.playback.seek(t, this.timeline.now());
      this.afterSeek();
    });
  }

  /** ↺ and Option+←: back to the start of this edit's chapter; pressed again quickly, the edit before. */
  restartEdit(): void {
    if (this.driving) return;
    const chapters = this.timeline.chapters();
    const live = this.timeline.now();
    const index = restartTarget(chapters, this.playback.position(live), this.lastRestart, this.deps.clock.now(), RESTART_WINDOW_MS);
    this.lastRestart = { at: this.deps.clock.now(), index };
    this.seek(index >= 0 ? chapters[index]!.t : 0);
  }

  /** ⏭ and Option+→: the next edit's chapter, or live when there is none. */
  nextEdit(): void {
    if (this.driving) return;
    this.lastRestart = null;
    const chapters = this.timeline.chapters();
    const i = nextChapter(chapters, this.playback.position(this.timeline.now()));
    if (i < 0) this.goLive();
    else this.seek(chapters[i]!.t);
  }

  /** Back to live: the behind chip and Option+L. Plays, unless the ask box holds the pause. */
  goLive(): void {
    this.pendingNav = null;
    this.playback.live();
    this.cancelReplay();
    if (!this.askHeld) this.userPaused = false;
    this.applyGate();
    this.deps.onChange();
  }

  /** The ask box's value changed: the first keystroke pauses a working driver (or a replay), clearing it resumes. */
  askInput(value: string): void {
    if (this.driving) return;
    const working = this.status !== "idle" && this.status !== "waiting";
    if (value.length > 0 && !this.askHeld && (working || this.playback.behind) && !this.userPaused) {
      this.askHeld = true;
      this.pause();
    } else if (value.length === 0 && this.askHeld) {
      this.askHeld = false;
      this.resume();
    }
  }

  /**
   * Enter: sends my words (answering, interrupting, queuing or starting a turn on the
   * server) and always resumes. Sent while rewound, it carries what I was viewing and
   * jumps to live; selections go with it.
   */
  submit(text: string, ctx: SubmitContext): void {
    const words = text.trim();
    if (!words) return;
    const viewing = this.playback.behind ? this.viewingContext(ctx.viewing) : undefined;
    this.pendingNav = null;
    this.playback.live();
    this.cancelReplay();
    this.timeline.record({ kind: "navigator", text: words });
    const label = ctx.selections.length > 0 ? `${words} — with ${ctx.selections.map(chipLabel).join(", ")}` : words;
    // The words go first, so the server interrupts the running step before the driver is released.
    this.deps.utter(words, withContext(words, { viewing, selections: ctx.selections }), label);
    this.askHeld = false;
    this.userPaused = false;
    this.applyGate();
    this.deps.onChange();
  }

  // ---- internals ----

  private viewingContext(shown: SubmitContext["viewing"]): ViewingContext {
    const live = this.timeline.now();
    const at = this.playback.position(live);
    const agoMs = this.playback.behindMs(live);
    const past = this.timeline.docAt(at);
    const doc = shown ?? (past ? { path: past.path, content: past.content, startLine: 1, endLine: lineCount(past.content) } : null);
    if (!doc) return { path: null, startLine: 0, endLine: 0, agoMs, content: "", changed: false };
    const now = this.liveDoc?.path === doc.path ? this.liveDoc.content : this.timeline.fileAt(doc.path, live);
    return { ...doc, agoMs, changed: !doc.current && now !== null && now !== doc.content };
  }

  /**
   * Runs a player move. A move that goes behind live from live first asks the server
   * (the driver is held at once) and runs when it is ready; meanwhile it is pending and
   * more moves queue behind it. Once behind, moves run at once: the hold never lapsed.
   */
  private navigate(back: boolean, action: () => void): void {
    if (this.pendingNav) {
      this.pendingNav.actions.push(action);
      return;
    }
    if (this.playback.behind || !back) {
      action();
      return;
    }
    const nav: PendingNav = { id: ++this.navSeq, kind: null, actions: [action] };
    this.pendingNav = nav;
    this.held = true;
    this.deps.liveVoice.park();
    this.deps.hold(true, nav.id);
    this.applyGate();
    this.deps.onChange();
  }

  private flushNav(): void {
    const nav = this.pendingNav;
    if (!nav) return;
    this.pendingNav = null;
    for (const action of nav.actions) action();
    this.applyGate();
  }

  private afterSeek(): void {
    this.cancelReplay();
    this.replayInclusive = true;
    this.applyGate();
    this.deps.onChange();
  }

  /**
   * The driver runs only while playing at the live edge; otherwise it is held (its
   * typing and speech wait where they are, no tool result returns) and the timeline's
   * clock stands still. A rewound, playing player ticks.
   */
  private applyGate(): void {
    const hold = this.userPaused || this.playback.behind || this.pendingNav !== null || this.labHeld;
    if (hold !== this.held) {
      this.held = hold;
      if (hold) this.deps.liveVoice.park();
      else this.deps.liveVoice.unpark();
      this.deps.hold(hold);
    }
    // At the wheel the navigator's saves are recorded as they come: the timeline runs.
    if ((hold || this.status === "idle") && this.wheel.state !== "navigator") this.timeline.freeze();
    else this.timeline.unfreeze();
    const ticking = this.playback.behind && !this.userPaused;
    if (ticking && !this.ticker) void this.runTicker();
    else if (!ticking && this.ticker) {
      this.ticker.abort();
      this.ticker = null;
    }
  }

  private async runTicker(): Promise<void> {
    const ac = new AbortController();
    this.ticker = ac;
    const clock = this.deps.clock;
    let last = clock.now();
    while (!ac.signal.aborted) {
      await clock.sleep(PLAYBACK_TICK_MS, ac.signal);
      if (ac.signal.aborted) break;
      const now = clock.now();
      const live = this.timeline.now();
      const { from, to, reachedLive } = this.playback.tick(now - last, live);
      last = now;
      if (voiceAt(this.playback.speed) && to > from) this.replaySentences(from, to);
      this.replayInclusive = false;
      if (reachedLive) {
        if (this.ticker === ac) this.ticker = null;
        ac.abort();
        this.cancelReplay();
        this.applyGate();
      }
      this.deps.onChange();
    }
  }

  private replaySentences(from: number, to: number): void {
    for (const e of this.timeline.sentencesIn(this.replayInclusive ? from - 0.5 : from, to)) {
      this.replaying = true;
      this.deps.replay.speak(e.text);
    }
  }

  private cancelReplay(): void {
    if (!this.replaying) return;
    this.replaying = false;
    this.deps.replay.cancel();
  }
}
