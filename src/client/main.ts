import "./styles.css";
import { CodeEditor, type EditorSelection } from "./editor";
import { Speaker } from "./tts";
import { Player } from "./player";
import { VoiceLab } from "./voiceLab";
import { LiveMarks } from "./liveMarks";
import { icon } from "./icons";
import { AgentSetup } from "./agentSetup";
import { SessionsHome } from "./sessionsHome";
import { audibleNow, firstScreen, tabTitle } from "./sessionsView";
import { LIST_STATUS_LABELS, listStatus, sessionIdFromPath, type SessionSummary } from "../shared/sessions";
import type { WheelState } from "../shared/wheel";
import { Drafts } from "./drafts";
import { ACTIONS, actionSpec, comboFromEvent, comboLabel, keymap, matchKey, rebind, type ActionId, type Keymap, type Overrides } from "../shared/keymap";
import { localToken } from "./api";
import {
  createCandidate,
  wheelUi,
  afterUserScroll,
  autoScrolls,
  readToggle,
  askRows,
  baseSpeed,
  cardHeading,
  changeGroups,
  changesHead,
  chapterSegments,
  commandChipText,
  fileHeader,
  fileMarker,
  isNarrow,
  lastActionLabel,
  openableFiles,
  playerStatus,
  explorerRows,
  type ExplorerRow,
  RateSync,
  readPane,
  resumedTabs,
  thinkingCard,
  centerCard,
  speedUi,
  readStored,
  togglePane,
  typingLine,
  boardRows,
  boardHeader,
  type PaneId,
} from "./view";
import { clampRate, filterEnglishVoices, findVoice, pickDefaultVoice, sortVoices, voiceLabel, voiceQuality } from "./voices";
import type { ChangeView } from "./changeMarks";
import type { PlayerView } from "./player";
import { chipLabel, type SelectionChip } from "../shared/context";
import { attributeHunks, changeCounts, lineAuthors, nextChange, prevChange, type ChangeHunk } from "../shared/changes";
import { formatClock, formatSpeed, type TimelineMarker } from "../shared/timeline";
import { lfOffset, rawSlice, toLf } from "../shared/eol";
import { WorkspacePicker } from "./workspacePicker";
import { NotesPreview } from "./notesPreview";
import { labelOf, mergeScenes } from "../shared/sketch";
import { applyKeyEdit, keyEditFor, sketchEditRoute, takeoverScene, type KeyEdit } from "./boardEdits";
import { SketchView, renderInPage } from "./sketchView";
import { SaveBarrier, type BarrierResult } from "./saveBarrier";
import { BoardLive } from "./boardLive";
import { boardNameOf, boardPath, emptySceneJson, isBoardPath, sameBoardName, type BoardMeta, type BoardType } from "../shared/boards";
import { DEFAULT_CHANGE_PAUSE_MS, DEFAULT_COMMAND_TIMEOUT_SEC, DEFAULT_EDIT_PAUSE_MS, MAX_COMMAND_TIMEOUT_SEC, MIN_COMMAND_TIMEOUT_SEC, type AgentStatus, type ClientMessage, type ModelInfo, type ServerMessage, type Settings, type TranscriptEntry } from "../shared/protocol";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const PANE_KEY = "kaksin.pane";
const FOLLOW_FILE_KEY = "kaksin.followFile";
const FOLLOW_SCROLL_KEY = "kaksin.followScroll";
const VIEW_KEY = "kaksin.changeView";
const BASELINE_KEY = "kaksin.baseline";
const GROUP_KEY = "kaksin.changesByFile";
const VOICE_KEY = "kaksin.voice";
const PANE_TITLES: Record<PaneId, string> = { changes: "Changes", files: "Files", boards: "Boards", chat: "Chat", tools: "Tools", settings: "Settings", shortcuts: "Shortcuts" };
const PANE_ICONS = { changes: "list-bullet", files: "folder", boards: "squares-2x2", chat: "chat-bubble-left-right", tools: "command-line", settings: "cog-6-tooth", shortcuts: "keyboard" } as const;
/** Option is the modifier on a Mac (its labels: ⌥F); Alt elsewhere. */
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
type Baseline = "session" | "message" | "edit";
const BASELINE_LABELS: Record<Baseline, string> = { session: "since session start", message: "since your last message", edit: "in this edit" };
const readView = (v: string | null): ChangeView => (v === "diff" || v === "off" ? v : "marks");
const readBaseline = (v: string | null): Baseline => (v === "message" || v === "edit" ? v : "session");
/** How long after the last selection change it becomes a chip (a drag settles). */
const SELECTION_SETTLE_MS = 300;

/** A sketch save the server merged while I drew on: my newer drawing onto what was committed (never undoing theirs). */
function rebaseScene(path: string, sent: string, committed: string, current: string): string {
  const scene = (t: string) => /^\s*\{/.test(t) && /"type"\s*:\s*"excalidraw"/.test(t);
  return isBoardPath(path) && scene(sent) && scene(committed) && scene(current) ? mergeScenes(sent, committed, current) : current;
}

// ---------- state ----------
const state = {
  status: "idle" as AgentStatus,
  muted: false,
  sessionActive: false,
  workspace: "",
  /** Workspace files on disk (the ⋯ menu). */
  files: [] as string[],
  work: { editing: null as string | null, unfinished: [] as string[] },
  /** Follow file: show the driver's file. */
  follow: readToggle(readStored(localStorage, FOLLOW_FILE_KEY)),
  /** Follow scroll: keep the driver's caret (or the next edit's target) in view. */
  followScroll: readToggle(readStored(localStorage, FOLLOW_SCROLL_KEY)),
  /** Tabs I opened. */
  opened: [] as string[],
  /** The session's recent files (the quick switcher's Recent), newest first. */
  recent: [] as string[],
  /** A file I'm looking at instead of the driver's; null: the driver's. */
  viewPath: null as string | null,
  lastAgentPath: null as string | null,
  /** Files as they are on disk now, for tabs with no history. */
  disk: new Map<string, string>(),
  defaultModel: "",
  models: [] as ModelInfo[],
  speed: 18,
  chips: [] as SelectionChip[],
  pendingSel: null as SelectionChip | null,
  pendingSelTimer: 0,
  pane: readPane(readStored(localStorage, PANE_KEY)),
  /** This page's session (/s/<id>); undefined on the sessions home / start screen. */
  sessionId: sessionIdFromPath(location.pathname),
  title: undefined as string | undefined,
  /** The session's backend is live (false: a stored session, until it resumes). */
  live: true,
  sessions: [] as SessionSummary[],
  /** The navigator asked for the start screen (New session): the home doesn't take over. */
  wantStart: false,
  audible: true,
  /** How the agent's changes show: marks, an inline diff, or nothing; and since when. */
  changeView: readView(readStored(localStorage, VIEW_KEY)),
  baseline: readBaseline(readStored(localStorage, BASELINE_KEY)),
  /** The thinking card: since when the driver thinks, what it did last, its reasoning summary. */
  thinkingSince: 0,
  lastAction: "",
  reasoning: "",
  /** The keyboard shortcuts' overrides (global: from the server's settings). */
  shortcuts: {} as Overrides,
  /** What the agent waits on in a tool call (a command, a read), and since when. */
  activity: null as { text: string; since: number } | null,
  /** Files collapsed in the Changes pane. */
  collapsed: new Set<string>(),
  /** The explorer's folders opened, and (on the way to the shown file) closed, by hand. */
  expanded: new Set<string>(),
  collapsedDirs: new Set<string>(),
  /** This workspace's design boards. */
  boards: [] as BoardMeta[],
  /** The type a new board gets (the Boards pane's form). */
  newBoardType: "notes" as BoardType,
  /** The Changes pane grouped by file (this tab's own; default: time order). */
  groupByFile: readStored(localStorage, GROUP_KEY) === "true",
  hunks: [] as ChangeHunk[],
};

/** The navigator at the wheel (this tab's view of it). */
const drive = {
  state: "agent" as WheelState,
  /** This tab holds (or is taking) the wheel. */
  mine: false,
  /** This tab drives: the editor is editable, the player's controls are off. */
  on: false,
  /** The file being edited. */
  path: null as string | null,
  /** The working copies (each file's own line endings) and their saves. */
  drafts: new Drafts({ rebase: rebaseScene }),
  /** Files asked for (open_file) and not here yet. */
  loading: new Set<string>(),
  saveTimer: 0,
  savedAt: 0,
  /** Handing back: editing is frozen until every save is answered; then the hand back goes. */
  handing: false,
  /** The hand back was sent (the server answers with the wheel's new state, or refuses it). */
  sent: false,
  note: "",
};
/** Autosave this long after typing stops. */
const AUTOSAVE_MS = 500;

/** My own edits to a board while the agent is idle (no wheel needed): working copies and their saves. */
const ownEdits = { drafts: new Drafts({ rebase: rebaseScene, retryOnEdit: true }), timer: 0 };

// ---------- socket ----------
let socket: WebSocket | undefined;
const outbox: ClientMessage[] = [];

function send(msg: ClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  else outbox.push(msg);
}

/** The drive's lease (server-issued, per drive), kept for this tab: a reload presents it and keeps driving. */
const leaseKey = (session: string) => `kaksin.lease.${session}`;

function connect(): void {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const params = new URLSearchParams({ token: localToken() });
  if (state.sessionId) {
    params.set("session", state.sessionId);
    const lease = readStored(sessionStorage, leaseKey(state.sessionId));
    if (lease) params.set("lease", lease);
  }
  const ws = new WebSocket(`${proto}://${location.host}/ws?${params}`);
  socket = ws;
  ws.onopen = () => {
    // The settings are the server's (global); a browser that can't speak just isn't a listener.
    send({ type: "audible", audible: state.audible && speaker.supported });
    while (outbox.length) ws.send(JSON.stringify(outbox.shift()));
    // A pause (e.g. text in the ask box) outlives a reconnect; the server forgot it with the old socket.
    player.resync();
  };
  ws.onmessage = (ev) => handle(JSON.parse(String(ev.data)) as ServerMessage);
  ws.onclose = () => {
    // The server released this client's hold with the socket: back to live.
    outbox.length = 0;
    player.goLive();
    setBanner("Disconnected from the Kaksin server — retrying…", true);
    setTimeout(connect, 1000);
  };
}

// ---------- components ----------
const editor = new CodeEditor($("editor"));
const notesPreview = new NotesPreview($("board-preview"));
const sketchView = new SketchView($("sketch-host"), {
  onLocalChange: (edit) => sketchChanged(edit),
  onSelection: (ids) => sketchSelected(ids),
});
const askInput = $<HTMLTextAreaElement>("ask-input");
const transcriptEl = $("transcript");
const terminalEl = $("terminal");

const speaker = new Speaker({
  onStart: (id) => send({ type: "speech_started", id }),
  onDone: (id) => send({ type: "speech_done", id }),
  onSpeakingChange: () => scheduleRender(),
});

const realClock = {
  now: () => performance.now(),
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const t = window.setTimeout(done, ms);
      function done() {
        window.clearTimeout(t);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal?.addEventListener("abort", done, { once: true });
    }),
};

const rateSync = new RateSync();
const player = new Player({
  clock: realClock,
  hold: (hold, rewind) => send(rewind === undefined ? { type: "hold", hold } : { type: "hold", hold, rewind }),
  utter: (text, message, label) => {
    // My words cut the driver's voice at once; the server interrupts its step.
    speaker.cancel();
    send({ type: "utterance", text, message, label });
  },
  liveVoice: { park: () => speaker.park(), unpark: () => speaker.unpark() },
  replay: { speak: (t) => !state.muted && speaker.replay(t), cancel: () => speaker.cancelReplay() },
  onSpeed: (speed) => {
    speaker.setSpeed(speed);
    rateSync.sent(speed);
    send({ type: "settings", rate: speed });
  },
  onChange: () => scheduleRender(),
});

// The Agent step: on the start screen (open on first run) and in Settings.
const settingsAgent = new AgentSetup($("settings-agent"), {
  id: "agent-settings",
  openOnFirstRun: false,
  onSaved: () => {
    void startAgent.load();
    if (state.sessionActive) setBanner("The new driver applies to the next session (⋯ → New session).", true);
  },
});
const startAgent = new AgentSetup($("start-agent"), {
  id: "agent-start",
  openOnFirstRun: true,
  onSaved: () => void settingsAgent.load(),
  // Until a choice is saved the model list is the previous backend's (the Agent step has its own model field); the demo has none.
  onState: (s) => ($("start-model-field").hidden = s.firstRun || s.current.agent === "fake"),
});

// The start screen's workspace chooser (a folder, a new one, or a new git worktree).
const picker = new WorkspacePicker($("workspace-picker"), () => $<HTMLTextAreaElement>("task").value);

// The sessions home: the first screen when sessions exist.
const home = new SessionsHome($("home"), {
  onNew: () => showStart(),
  onOpen: (id) => location.assign(`/s/${encodeURIComponent(id)}`),
  onError: (m) => setBanner(m, true),
});

function showStart(): void {
  state.wantStart = true;
  home.show(false);
  void startAgent.load();
  $("start-screen").hidden = false;
  $<HTMLButtonElement>("start-btn").disabled = false;
  const back = $("start-back");
  back.hidden = state.sessions.length === 0 && !state.sessionActive;
  back.innerHTML = icon("arrow-uturn-left", 13);
  back.append(state.sessionActive ? "Back to this session" : "All sessions");
  $<HTMLTextAreaElement>("task").focus();
}

/** Lobby (no session on this page): the home when there are sessions, else the start screen. */
function showLobby(): void {
  if (state.sessionActive || state.wantStart) return;
  const screen = firstScreen(state.sessions, undefined);
  home.show(screen === "home");
  $("start-screen").hidden = screen === "home";
  const back = $("start-back");
  back.hidden = state.sessions.length === 0;
  back.innerHTML = icon("arrow-uturn-left", 13);
  back.append("All sessions");
}

function updateTitle(): void {
  const own = state.sessions.find((x) => x.id === state.sessionId);
  if (own) state.title = own.title;
  document.title = state.sessionActive ? tabTitle(state.title, listStatus(state.status, state.live)) : "Kaksin";
}

/** Only the tab you're looking at speaks; the others show subtitles. */
function updateAudible(): void {
  const now = audibleNow({ visibility: document.visibilityState, focused: document.hasFocus() });
  if (now === state.audible) return;
  state.audible = now;
  if (!now) speaker.cancel().forEach((id) => send({ type: "speech_done", id }));
  send({ type: "audible", audible: now && speaker.supported });
}

function onStartScreen(): boolean {
  return !$("start-screen").hidden || home.visible;
}

// ---------- what the editor shows ----------
interface Shown {
  path: string | null;
  /** The file's text as it is (newlines untouched). */
  raw: string;
  caret: number | null;
  highlight: { from: number; to: number } | null;
  /** This is the version at the playhead (false: only today's version is known). */
  historical: boolean;
  absent: boolean;
  note: string | null;
  /** A board at live whose content (that board's, not one it replaced) isn't here yet: shown empty, not editable. */
  stale?: boolean;
}

function shown(): Shown {
  const s = shownBase();
  // My own edit to a board while the agent is idle: my working copy.
  // Only while I may edit it myself: the agent working on it shows its own typing.
  const own = s.path && !player.view().behind && !drive.on && state.status === "idle" && drive.state === "agent" ? ownEdits.drafts.doc(s.path) : undefined;
  return own === undefined ? s : { ...s, raw: own, historical: true, absent: false, note: null };
}

function shownBase(): Shown {
  // At the wheel: the file the navigator is editing (their working copy).
  if (drive.on && drive.path) {
    const raw = drive.drafts.doc(drive.path);
    return { path: drive.path, raw: raw ?? "", caret: null, highlight: null, historical: true, absent: false, note: raw === undefined ? `Opening ${drive.path}…` : null };
  }
  const v = player.view();
  const agentPath = v.doc?.path ?? null;
  const shownPath = state.viewPath ?? agentPath;
  // A board at live: only the content of the board listed under its name now (one deleted and made again is another board).
  if (!v.behind && isBoardPath(shownPath)) {
    const listed = BoardLive.listedId(shownPath!, state.boards);
    // The agent's board document, its board not known (no id came): the listed one's — unless that board was replaced since.
    if (shownPath === agentPath && listed !== undefined && docBoards.idOf(shownPath!) === undefined && !docReplaced.has(shownPath!)) docBoards.bind(shownPath!, listed);
    if (listed !== undefined && !(shownPath === agentPath && docBoards.idOf(shownPath!) === listed && !v.doc?.deleted)) {
      if (diskBoards.idOf(shownPath!) === listed && state.disk.has(shownPath!)) return { path: shownPath, raw: state.disk.get(shownPath!)!, caret: null, highlight: null, historical: false, absent: false, note: null };
      fetchBoard(shownPath!);
      return { path: shownPath, raw: "", caret: null, highlight: null, historical: false, absent: false, note: `Opening ${shownPath}…`, stale: true };
    }
  }
  if (state.viewPath === null || state.viewPath === agentPath) {
    // The agent deleted it: gone from here on (rewind before the deletion to see it).
    if (v.doc?.deleted) return { path: agentPath, raw: "", caret: null, highlight: null, historical: true, absent: true, note: `${agentPath} was deleted.` };
    return { path: agentPath, raw: v.doc?.content ?? "", caret: v.doc?.caret ?? null, highlight: v.doc?.highlight ?? null, historical: true, absent: false, note: null };
  }
  const path = state.viewPath;
  const version = player.versionAtPlayhead(path);
  if (version.state === "known") return { path, raw: version.content, caret: null, highlight: null, historical: true, absent: false, note: null };
  if (version.state === "absent") return { path, raw: "", caret: null, highlight: null, historical: true, absent: true, note: `${path} did not exist at this moment.` };
  return { path, raw: state.disk.get(path) ?? "", caret: null, highlight: null, historical: false, absent: false, note: v.behind ? `No earlier version of ${path} is known: this is how it is now.` : null };
}

// ---------- the ask box ----------
function submitAsk(): void {
  const words = askInput.value.trim();
  if (!words) return;
  // My board edits go first (the agent busy, a board save is refused).
  if (!drive.on && (ownEdits.drafts.paths().some((p) => ownEdits.drafts.dirty(p)) || ownEdits.drafts.saving || sketchView.pending)) {
    askInput.readOnly = true;
    void flushOwnSaves().then(() => {
      askInput.readOnly = false;
      submitAskNow();
    });
    return;
  }
  submitAskNow();
}

function submitAskNow(): void {
  const words = askInput.value.trim();
  if (!words) return;
  flushSelection();
  const v = player.view();
  const s = shown();
  let viewing;
  if (v.behind && s.path && !s.absent) {
    const lines = editor.visibleLines();
    viewing = { path: s.path, content: s.raw, startLine: lines.start, endLine: lines.end, current: !s.historical };
  }
  player.submit(words, { selections: state.chips, viewing });
  state.chips = [];
  askInput.value = "";
  growAsk();
  renderChips();
}

/** The ask box grows with its text, from 3 to 8 lines. */
function growAsk(): void {
  const style = getComputedStyle(askInput);
  const lh = parseFloat(style.lineHeight) || 20;
  const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  askInput.rows = 3;
  askInput.rows = askRows(Math.round((askInput.scrollHeight - pad) / lh));
}

/** A selection is captured as it's made (its text, file and moment); its chip appears once it settles. */
function onSelect(sel: EditorSelection): void {
  // At the wheel, selecting is editing, not pointing the agent at code.
  if (drive.on) return;
  const s = shown();
  if (!s.path || s.absent) return;
  state.pendingSel = player.chip(s.path, sel.startLine, sel.endLine, rawSlice(s.raw, sel.from, sel.to), !s.historical);
  window.clearTimeout(state.pendingSelTimer);
  state.pendingSelTimer = window.setTimeout(flushSelection, SELECTION_SETTLE_MS);
}

/** Elements I selected on a Sketch board: a chip once the selection settles (pointing, not at the wheel). */
function sketchSelected(ids: string[]): void {
  if (drive.on) return;
  const s = shown();
  if (!s.path || !isBoardPath(s.path) || s.absent) return;
  window.clearTimeout(state.pendingSelTimer);
  if (!ids.length) {
    state.pendingSel = null;
    return;
  }
  const all = sketchView.elements();
  const elements = all.filter((e) => ids.includes(e.id)).map((e) => ({ id: e.id, type: e.type, label: labelOf(e, all) }));
  if (!elements.length) return;
  state.pendingSel = { ...player.chip(s.path, 0, 0, "", !s.historical), elements };
  state.pendingSelTimer = window.setTimeout(flushSelection, SELECTION_SETTLE_MS);
}

function flushSelection(): void {
  window.clearTimeout(state.pendingSelTimer);
  const chip = state.pendingSel;
  state.pendingSel = null;
  if (!chip || drive.on) return;
  // A board's element selection is one chip: selecting more (Shift+click) updates it.
  const kept = chip.elements ? state.chips.filter((c) => !(c.elements && c.path === chip.path)) : state.chips;
  state.chips = [...kept, chip];
  renderChips();
}

function renderChips(): void {
  $("chips").replaceChildren(
    ...state.chips.map((c) => {
      const el = document.createElement("span");
      el.className = "sel-chip";
      el.dataset.id = String(c.id);
      el.title = c.elements ? c.elements.map((e) => `${e.id}${e.label ? ` "${e.label}"` : ""}`).join("\n") : c.text;
      const label = document.createElement("span");
      label.textContent = chipLabel(c);
      const x = document.createElement("button");
      x.type = "button";
      x.className = "chip-x";
      x.setAttribute("aria-label", `Remove ${chipLabel(c)}`);
      x.innerHTML = icon("x-mark", 12);
      x.onclick = () => {
        state.chips = state.chips.filter((k) => k.id !== c.id);
        renderChips();
      };
      el.append(label, x);
      return el;
    }),
  );
  $("chips").hidden = state.chips.length === 0;
}

// ---------- rendering ----------
let renderQueued = false;
function scheduleRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function setBanner(text: string, transient = false): void {
  const b = $("banner");
  b.hidden = !text;
  b.textContent = text;
  if (transient) window.setTimeout(() => b.textContent === text && (b.hidden = $("banner").dataset.sticky ? false : true), 4000);
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

let lastMarkers: TimelineMarker[] | null = null;
let lastMarkersLive = -1;
let lastSegCount = -1;
let lastChangesKey = "";
let lastRulerKey = "";
/** Marks against the live document: throttled while the driver types, exact on save. */
const liveMarks = new LiveMarks({ now: () => performance.now(), schedule: (fn, ms) => window.setTimeout(fn, ms) });
liveMarks.onStale = () => scheduleRender();

/** The file's content the change marks compare against (undefined: no history, so no marks). */
function baselineFor(path: string, v: PlayerView, current: string): string | null | undefined {
  const h = player.history;
  const session = h.baseline(path);
  if (session === undefined) return undefined;
  if (state.baseline === "message") {
    const t = h.lastNavigatorAt(v.position);
    if (t === null) return session;
    const ver = h.versionAt(path, t);
    return ver.state === "known" ? ver.content : ver.state === "absent" ? null : session;
  }
  if (state.baseline === "edit") {
    let at = -1;
    v.chapters.forEach((c, i) => {
      if (c.card.path === path && c.t <= v.position) at = i;
    });
    if (at < 0) return current;
    const ver = h.versionAt(path, v.chapters[at]!.t);
    return ver.state === "known" ? ver.content : ver.state === "absent" ? null : session;
  }
  return session;
}

/** The agent's changes in the shown file (memoized: typing re-diffs only what changed). */
function currentHunks(v: PlayerView, s: Shown): ChangeHunk[] {
  // Today's file from disk is fine at live; behind live only a known past version is.
  if (!s.path || s.absent || (!s.historical && v.behind)) return [];
  const baseline = baselineFor(s.path, v, s.raw);
  if (baseline === undefined) return [];
  // Typing at live into this file: the in-memory document, throttled (a trailing recompute follows).
  const typing = drive.on || (!v.behind && state.work.editing === s.path && v.doc?.path === s.path);
  const hunks = liveMarks.compute({ path: s.path, baseline: baseline === null ? null : toLf(baseline), current: toLf(s.raw), typing });
  return attributed(s.path, hunks, v.position);
}

/** The navigator's lines (at the wheel) marked as theirs; computed again only when the marks or the versions change. */
let authorMemo: { path: string; hunks: ChangeHunk[]; versions: number; out: ChangeHunk[] } | null = null;
function attributed(path: string, hunks: ChangeHunk[], at: number): ChangeHunk[] {
  if (!drive.on && !player.history.hasNavigatorEdits(path)) return hunks;
  const versions = player.history.versions(path, at);
  if (authorMemo && authorMemo.path === path && authorMemo.hunks === hunks && authorMemo.versions === versions.length) return authorMemo.out;
  const current = shown().raw;
  const out = attributeHunks(hunks, lineAuthors(versions, current, drive.on ? "navigator" : "agent"));
  authorMemo = { path, hunks, versions: versions.length, out };
  return out;
}

/** A board path as listed now, else as its history had it (renamed or deleted since). */
function boardOf(path: string | null): ReturnType<typeof boardHeader> {
  if (!path) return null;
  const v = player.view();
  // Rewound: its type at the playhead; at live: as listed, else as its history had it last.
  const historical = v.behind ? (player.history.boardTypeAt(path, v.position) ?? player.history.boardType(path)) : player.history.boardType(path);
  return boardHeader(path, state.boards, historical, v.behind);
}

/** The path shown last render: leaving a sketch hands over my changes to it first. */
let lastShownPath: string | null = null;

function render(): void {
  const v = player.view();
  {
    const now = shown().path;
    if (now !== lastShownPath) {
      sketchView.flushNow();
      lastShownPath = now;
    }
  }
  // Following the driver: its new file comes into view.
  const agentPath = v.doc?.path ?? null;
  if (agentPath !== state.lastAgentPath) {
    state.lastAgentPath = agentPath;
    if (state.follow) state.viewPath = null;
  }
  const s = shown();
  const overlay = v.overlay;
  // Before an edit types, the editor shows its target (outlined), not a caret.
  const carding = overlay?.kind === "card" && overlay.chapter.card.path === s.path;

  // Editor (LF; the driver's offsets translated).
  const caret = s.caret === null || carding ? null : lfOffset(s.raw, s.caret);
  const highlight = s.highlight ? { from: lfOffset(s.raw, s.highlight.from), to: lfOffset(s.raw, s.highlight.to) } : null;
  // Only while Follow scroll is on and the player plays does anything scroll the editor (never a paused seek).
  const auto = !drive.on && autoScrolls({ followScroll: state.followScroll, paused: v.paused, pending: v.pending !== null });
  const sketchShown = boardOf(s.path)?.type === "sketch";
  if (sketchShown) editor.render(s.path, "", null, null, false);
  else editor.render(s.path, toLf(s.raw), drive.on ? null : caret, drive.on ? null : highlight, auto);
  // Editable once its content is here (a board just opened is read first).
  const ownBoard = ownBoardEditable(s.path, v) && !s.stale && (s.historical || state.disk.has(s.path!) || ownEdits.drafts.has(s.path!));
  syncOwnEdits(ownBoard ? s.path : null, s.raw);
  editor.setEditable(!sketchShown && (drive.on ? !drive.handing && !!drive.path && drive.drafts.has(drive.path) : ownBoard));
  const target = carding && overlay.kind === "card" ? overlay.chapter.card.target : null;
  // show_file: the agent points at lines of the file shown (an outline, the camera on them).
  const pointed = !carding && v.show && v.show.path === s.path && !drive.on ? v.show : null;
  if (pointed) editor.setTargetLines({ from: pointed.fromLine, to: pointed.toLine }, auto);
  else editor.setTarget(target ? { from: lfOffset(s.raw, target.from), to: lfOffset(s.raw, target.to) } : null, auto);
  $("history-note").hidden = !s.note;
  setText($("history-note"), s.note ?? "");

  // The agent's changes: marks (or the inline diff), the ruler, and the counts.
  // Marks off: no diff at all.
  const hunks = state.changeView === "off" || sketchShown ? [] : currentHunks(v, s);
  state.hunks = hunks;
  editor.setChanges(hunks, state.changeView, typingLine(toLf(s.raw), caret, state.status, carding));
  const counts = changeCounts(hunks);
  setText($("chg-counts"), state.changeView === "off" ? "Change marks off" : hunks.length ? `+${counts.added} −${counts.removed} ~${counts.modified} ${BASELINE_LABELS[state.baseline]}` : `No changes ${BASELINE_LABELS[state.baseline]}`);
  $("change-bar").dataset.empty = String(hunks.length === 0);
  const rulerKey = state.changeView === "off" ? "" : JSON.stringify([hunks.map((h) => [h.kind, h.start, h.end]), editor.lineCount]);
  if (rulerKey !== lastRulerKey) {
    lastRulerKey = rulerKey;
    const lines = Math.max(1, editor.lineCount);
    $("ruler").replaceChildren(
      ...(state.changeView === "off" ? [] : hunks).map((h) => {
        const tick = document.createElement("i");
        tick.className = `ruler-tick ${h.kind}`;
        tick.style.top = `${(Math.max(0, h.kind === "del" ? h.start : h.start - 1) / lines) * 100}%`;
        tick.title = h.kind === "del" ? `${h.removed.length} line(s) removed` : `line ${h.start}${h.end > h.start ? `–${h.end}` : ""} ${h.kind === "add" ? "added" : "modified"}`;
        tick.onclick = () => editor.jumpToLine(Math.max(1, h.start));
        return tick;
      }),
    );
  }

  // The file header: the file, its edit and title, and its marker.
  const head = fileHeader(s.path, v.chapters, v.chapter);
  setText($("fh-path"), head.path || "No file yet");
  const board = boardOf(s.path);
  // A Notes board: the editor and its live preview side by side.
  const notesShown = board?.type === "notes" && !s.absent;
  // A Sketch board: the Excalidraw canvas instead of the editor.
  $("editor-area").classList.toggle("sketch-board", sketchShown && !s.absent);
  if (sketchShown && !s.absent && s.path) {
    // At live I can draw: my own edit (the agent idle), at the wheel, or — the agent working — drawing takes the wheel.
    const editable = !v.behind && !s.stale && (drive.on ? drive.path === s.path && !drive.handing : drive.state !== "navigator");
    // Follow scroll: the view follows what the agent draws.
    const follow = state.followScroll && !drive.on && v.doc?.path === s.path && v.doc.focus?.length ? v.doc.focus : null;
    // show_board: the view glides to what the agent points at, outlined.
    const point = !drive.on && v.point && v.point.path === s.path ? (v.point.ids ?? v.point.region ?? null) : null;
    const boardId = v.behind || s.stale ? undefined : BoardLive.listedId(s.path, state.boards);
    sketchView.show(s.path, { ...(boardId ? { boardId } : {}), scene: s.raw || emptySceneJson(), editable, follow: point ?? follow, outline: point, fit: point !== null });
  } else sketchView.hide();
  $("editor-area").classList.toggle("notes-board", notesShown);
  $("board-preview").hidden = !notesShown;
  if (notesShown) notesPreview.show(toLf(s.raw));
  else notesPreview.reset();
  $("fh-board").hidden = !board;
  // Export: at live, a board that's there.
  $("board-export-btn").hidden = !boardHeader(s.path, state.boards)?.type || v.behind || drive.on;
  if ($("board-export-btn").hidden) $("export-pop").hidden = true;
  setText($("fh-board"), board?.label ?? "");
  $("fh-board").dataset.type = board?.type ?? "";
  if (board && state.pane === "boards") renderBoardsCurrent(s.path);
  setText($("fh-edit"), head.edit ? `· ${head.edit}` : "");
  setText($("fh-title"), head.title ? `· ${head.title}` : "");
  const marker = fileMarker(s.path, state.work.editing, state.work.unfinished);
  const fhMarker = $("fh-marker");
  if (fhMarker.dataset.marker !== (marker ?? "")) {
    fhMarker.dataset.marker = marker ?? "";
    fhMarker.innerHTML = marker ? icon(marker === "typing" ? "pencil" : "exclamation-triangle", 13) : "";
    fhMarker.title = marker === "typing" ? "The driver is typing this file" : marker === "unfinished" ? "An interruption left this file unfinished" : "";
  }
  $("follow-btn").setAttribute("aria-pressed", String(state.follow));
  $("follow-scroll-btn").setAttribute("aria-pressed", String(state.followScroll));

  // The edit's chapter card (with its countdown ring) and the file-switch interstitial.
  const cardEl = $("edit-card");
  cardEl.classList.toggle("show", overlay?.kind === "card");
  if (overlay?.kind === "card") {
    const c = overlay.chapter.card;
    setText($("ec-heading"), cardHeading(c, overlay.chapter.n, v.chapters.length));
    setText($("ec-title"), c.title);
    const opText = { create: "new file", delete: "deleted", append: "append", overwrite: "rewrite", replace: "replace", draw: "drawing", change: "changing", erase: "erasing" }[c.op];
    setText($("ec-meta"), `${opText} · +${c.added} −${c.removed}`);
    const progress = overlay.countdown ? Math.min(1, overlay.countdown.elapsed / Math.max(1, overlay.countdown.ms)) : 0;
    $("ec-ring").setAttribute("stroke-dashoffset", String(75.4 * (1 - progress)));
    cardEl.dataset.counting = String(!!overlay.countdown);
  }
  const sw = $("file-switch");
  sw.classList.toggle("show", overlay?.kind === "switch");
  if (overlay?.kind === "switch") {
    setText($("fs-from"), overlay.from);
    setText($("fs-to"), `→ ${overlay.to}${overlay.newFile ? " · new file" : ""}`);
    setText($("fs-why"), overlay.why ? `“${overlay.why}”` : "");
  }

  // One card in the middle at a time: the question, the agent's sentence, my message, thinking (centerCard).
  // While the navigator drives the agent is held, not thinking; and silent: no subtitles.
  const question = v.subtitle?.role === "question" && !drive.on ? v.subtitle.text : null;
  const said = drive.on || v.subtitle?.role === "question" ? null : v.subtitle;
  const thinkingNow = overlay || drive.state === "navigator" ? null : thinkingCard({ status: state.status, behind: v.behind, since: state.thinkingSince, now: performance.now(), lastAction: state.lastAction, reasoning: state.reasoning, activity: state.activity && v.tool && v.tool.result === null && v.tool.label === state.activity.text ? { ...state.activity, detail: v.tool.args } : state.activity });
  const center = centerCard({ question: question !== null, subtitle: said, thinking: !!thinkingNow });
  const thinking = center.kind === "thinking" ? thinkingNow : null;
  $("thinking-card").hidden = !thinking;
  $("topline").hidden = !thinking;
  $("editor-area").classList.toggle("thinking", !!thinking);
  $("tc-you").hidden = !center.you;
  setText($("tc-you"), center.you ? `You: “${center.you}”` : "");
  if (thinking) {
    setText($("tc-title"), thinking.title);
    setText($("tc-detail"), thinking.detail);
    $("tc-detail").hidden = !thinking.detail;
    setText($("tc-time"), thinking.elapsed);
    setText($("tc-after"), thinking.after ? `after: ${thinking.after}` : "");
    $("tc-after").hidden = !thinking.after;
    setText($("tc-reasoning"), thinking.reasoning ?? "");
    $("tc-reasoning").hidden = !thinking.reasoning;
    $("tc-still").hidden = !thinking.still;
  }

  // The agent's question (it needs you), the agent's sentence or my message, and the tool chips.
  const sub = $("subtitle");
  $("ask-card").hidden = center.kind !== "question";
  if (question !== null && $("ac-text").dataset.text !== question) {
    $("ac-text").dataset.text = question;
    setText($("ac-text"), question);
    $("ac-copy").textContent = "Copy";
  }
  $("ac-text").style.maxHeight = `${Math.round($("editor").clientHeight * 0.4)}px`;
  const saying = center.kind === "agent" || center.kind === "navigator" ? said : null;
  $("say-card").hidden = !saying;
  sub.hidden = !saying;
  $("sub-chips").hidden = drive.on;
  // The last subtitle's role and words stay on it even when another card shows (the question's included), as before.
  if (v.subtitle) {
    sub.dataset.role = v.subtitle.role;
    setText(sub, v.subtitle.text);
  }
  if (saying) {
    const card = $("say-card");
    if (card.dataset.role !== saying.role) {
      card.dataset.role = saying.role;
      $("sc-icon").innerHTML = icon(saying.role === "agent" ? "speaker-wave" : "user", 14);
      $("sc-icon").dataset.icon = saying.role === "agent" ? "speaking" : "you";
      setText($("sc-label"), saying.role === "agent" ? "Speaking" : "You");
    }
  }
  // The line being typed stays clear of the card in the middle.
  const mid = [$("say-card"), $("thinking-card"), $("ask-card")].find((el) => !el.hidden);
  if (mid) {
    const box = mid.getBoundingClientRect();
    const sc = editor.view.scrollDOM.getBoundingClientRect();
    editor.obscuredBand = { top: box.top - sc.top, bottom: box.bottom - sc.top };
  } else editor.obscuredBand = null;
  const chipsKey = JSON.stringify([v.command ? [commandChipText(v.command), v.command.code, v.command.changed] : null, v.tool ? [v.tool.id, v.tool.result] : null]);
  const subChips = $("sub-chips");
  if (subChips.dataset.key !== chipsKey) {
    subChips.dataset.key = chipsKey;
    const els: HTMLElement[] = [];
    if (v.command) {
      const c = document.createElement("button");
      c.type = "button";
      c.id = "cmd-chip";
      c.className = `tool-chip${v.command.done && v.command.code !== 0 ? " bad" : ""}`;
      c.title = "Show in Tools";
      c.innerHTML = icon("play", 11);
      c.append(commandChipText(v.command));
      c.onclick = () => openPane("tools");
      els.push(c);
      if (v.command.changed.length > 0) {
        const w = document.createElement("button");
        w.type = "button";
        w.id = "warn-chip";
        // The files a command changed: each one is a step (marks, rewind); a frame from an older recording without `shown` is a warning.
        w.className = v.command.shown ? "tool-chip" : "tool-chip warn";
        w.title = v.command.shown ? "Files the command changed — each one is a step on the timeline" : "The command changed files it shouldn't have — show in Tools";
        w.innerHTML = icon(v.command.shown ? "document-text" : "exclamation-triangle", 11);
        w.append(`changed ${v.command.changed.join(", ")}`);
        w.onclick = () => openPane("tools");
        els.push(w);
      }
    }
    if (v.tool) {
      // One of the backend's own tools (web, MCP, a sub-agent): its arguments and, once back, its result.
      const c = document.createElement("button");
      c.type = "button";
      c.id = "tool-step-chip";
      c.className = "tool-chip";
      c.title = `${v.tool.tool} ${v.tool.args}${v.tool.result !== null ? `\n→ ${v.tool.result}` : ""}`;
      c.innerHTML = icon("globe-alt", 11);
      c.append(v.tool.result === null ? v.tool.label : `${v.tool.tool} → ${v.tool.result.split("\n")[0]!.slice(0, 60)}`);
      c.onclick = () => openPane("tools");
      els.push(c);
    }
    subChips.replaceChildren(...els);
  }

  // Live, or behind with the way back.
  const behind = $("behind-chip");
  behind.hidden = !v.behind;
  $("live-time").hidden = v.behind;
  if (v.behind) {
    const text = `${formatClock(v.behindMs)} behind · Back to live`;
    if (behind.dataset.text !== text) {
      behind.dataset.text = text;
      behind.innerHTML = icon("arrow-uturn-right", 12);
      behind.append(text);
    }
  }

  // Player bar.
  const play = $("pp-play");
  const playIcon = v.paused || v.pending ? "play" : "pause";
  if (play.dataset.icon !== playIcon) {
    play.dataset.icon = playIcon;
    play.innerHTML = icon(playIcon, 15);
    play.setAttribute("aria-label", playIcon === "play" ? "Play" : "Pause");
  }
  setText($("pp-speed"), formatSpeed(v.speed));
  // The voice plays only at 1×: away from it, a way back and a note saying so.
  const sp = speedUi(v.speed);
  $("pp-normal").hidden = !sp.showNormal;
  $("voice-off").hidden = !sp.voiceOff;
  const label = playerStatus({ paused: v.paused, status: state.status, behind: v.behind, speed: v.speed, pending: v.pending });
  const statusEl = $("player-status");
  const wheel = wheelUi(drive.state, drive.mine);
  setText(statusEl, drive.on ? "You're driving" : drive.state === "pending" && drive.mine ? "Handing over after this step…" : label);
  renderWheel(wheel);
  statusEl.dataset.status = v.pending ? "pending" : v.paused ? "paused" : v.behind ? "replaying" : state.status;
  const pct = (t: number) => (v.live > 0 ? `${(Math.min(t, v.live) / v.live) * 100}%` : "100%");
  $("tl-playhead").style.left = pct(v.position);
  $("timeline").dataset.position = String(Math.round(v.position));
  $("timeline").dataset.live = String(Math.round(v.live));
  renderSegments(v);
  if (v.markers !== lastMarkers || Math.abs(v.live - lastMarkersLive) > 200) {
    lastMarkers = v.markers;
    lastMarkersLive = v.live;
    $("tl-markers").replaceChildren(
      ...v.markers.map((m) => {
        const el = document.createElement("i");
        el.className = "tl-marker";
        el.dataset.kind = m.kind;
        el.dataset.t = String(m.t);
        el.title = `${m.kind === "command" ? "Command" : m.kind === "tool" ? "Tool" : "You"}: ${m.label} (${formatClock(m.t)})`;
        el.style.left = pct(m.t);
        el.onclick = (e) => {
          e.stopPropagation();
          player.seek(m.t);
        };
        return el;
      }),
    );
  }
  setText($("live-time-text"), `live ${formatClock(v.live)}`);
  renderChanges(v);
  renderExplorer();
}

/** The chapter timeline: a segment per edit (YouTube-style), filled up to the playhead. */
function renderSegments(v: PlayerView): void {
  const segs = chapterSegments(v.chapters, v.live);
  const box = $("tl-segments");
  if (segs.length !== lastSegCount) {
    // (A navigator chapter is its own colour.)
    lastSegCount = segs.length;
    box.replaceChildren(
      ...segs.map((seg) => {
        const el = document.createElement("div");
        el.className = "tl-seg";
        el.dataset.index = String(seg.index);
        if (seg.index >= 0) el.dataset.author = v.chapters[seg.index]!.author;
        if (seg.index >= 0) {
          const ch = v.chapters[seg.index]!;
          el.tabIndex = 0;
          el.setAttribute("role", "button");
          el.setAttribute("aria-label", `Edit ${ch.n}: ${ch.card.title}`);
          el.onmouseenter = () => showChapterTip(seg.index, el);
          el.onmouseleave = () => ($("chap-tip").hidden = true);
          el.onkeydown = (e) => {
            if (e.key === "Enter") player.seek(player.view().chapters[seg.index]!.t);
          };
        }
        const fill = document.createElement("div");
        fill.className = "tl-fill";
        el.append(fill);
        return el;
      }),
    );
  }
  const live = Math.max(1, v.live);
  segs.forEach((seg, i) => {
    const el = box.children[i] as HTMLElement | undefined;
    if (!el) return;
    el.style.left = `${(seg.start / live) * 100}%`;
    el.style.width = `${(Math.max(0, seg.end - seg.start) / live) * 100}%`;
    const fill = seg.end > seg.start ? Math.max(0, Math.min(1, (v.position - seg.start) / (seg.end - seg.start))) : v.position >= seg.start ? 1 : 0;
    (el.firstChild as HTMLElement).style.transform = `scaleX(${fill})`;
    el.dataset.current = String(seg.index === v.chapter && seg.index >= 0);
  });
}

/** The chapter's hover card: time, edit n, title, file, +/− and a code preview. */
function showChapterTip(index: number, seg: HTMLElement): void {
  const ch = player.view().chapters[index];
  if (!ch) return;
  const tip = $("chap-tip");
  const head = document.createElement("span");
  head.className = "ct-head mono";
  head.textContent = `${formatClock(ch.t)} · edit ${ch.n}${ch.author === "navigator" ? " · You" : ""}`;
  const title = document.createElement("b");
  title.textContent = ch.card.title;
  const file = document.createElement("span");
  file.className = "ct-file mono";
  file.textContent = ch.card.path;
  const stats = document.createElement("span");
  stats.innerHTML = ` <span class="add">+${ch.card.added}</span> <span class="rem">−${ch.card.removed}</span>`;
  const pv = document.createElement("div");
  pv.className = "ct-preview";
  pv.append(...previewLines(ch.card.preview));
  tip.replaceChildren(head, title, file, stats, pv);
  tip.hidden = false;
  const bar = $("timeline").getBoundingClientRect();
  const r = seg.getBoundingClientRect();
  tip.style.left = `${Math.max(0, Math.min(r.left - bar.left + r.width / 2 - 120, bar.width - 240))}px`;
}

function previewLines(lines: ReadonlyArray<{ k: "+" | "-"; text: string }>): HTMLElement[] {
  return lines.map((l) => {
    const row = document.createElement("div");
    row.className = l.k === "+" ? "pv-add" : "pv-rem";
    row.textContent = `${l.k} ${l.text}`;
    return row;
  });
}

/** One edit's row in the Changes pane (the current one with its diff; a click seeks there); `file`: the row names its file. */
function changeRow(v: PlayerView, i: number, file: boolean): HTMLElement {
  const ch = v.chapters[i]!;
  const row = document.createElement("button");
  row.type = "button";
  row.className = `edit-row${i === v.chapter ? " cur" : ""}`;
  row.dataset.n = String(ch.n);
  row.dataset.author = ch.author;
  row.dataset.path = ch.card.path;
  const t = document.createElement("div");
  t.className = "er-title";
  t.textContent = `${ch.n}. ${ch.card.title}`;
  if (ch.author === "navigator") {
    const tag = document.createElement("span");
    tag.className = "author-tag";
    tag.textContent = "You";
    t.append(tag);
  }
  const meta = document.createElement("div");
  meta.className = "er-meta";
  if (file) {
    const f = document.createElement("span");
    f.className = "er-file mono";
    f.textContent = ch.card.path;
    meta.append(f, " · ");
  }
  const rest = document.createElement("span");
  rest.innerHTML = `${formatClock(ch.t)} · <span class="add">+${ch.card.added}</span> <span class="rem">−${ch.card.removed}</span>`;
  meta.append(rest);
  row.append(t, meta);
  if (i === v.chapter && ch.card.preview.length) {
    const peek = document.createElement("div");
    peek.className = "er-peek";
    peek.append(...previewLines(ch.card.preview));
    row.append(peek);
  }
  row.onclick = () => player.seek(player.view().chapters[i]!.t);
  return row;
}

/** The Changes pane: the edits in time order (each naming its file), or grouped by file (this tab's toggle). */
function renderChanges(v: PlayerView): void {
  if (state.pane !== "changes") return;
  const key = JSON.stringify([v.chapters.map((c) => [c.card.added, c.card.removed, c.card.title]), v.chapter, [...state.collapsed], state.groupByFile]);
  if (key === lastChangesKey) return;
  lastChangesKey = key;
  $("changes-group").setAttribute("aria-pressed", String(state.groupByFile));
  setText($("changes-head"), changesHead(v.chapters));
  if (!v.chapters.length) {
    $("changes-list").innerHTML = '<span class="empty">The driver\'s edits show here, in order.</span>';
    return;
  }
  if (!state.groupByFile) {
    $("changes-list").replaceChildren(...v.chapters.map((_, i) => changeRow(v, i, true)));
    return;
  }
  $("changes-list").replaceChildren(
    ...changeGroups(v.chapters).map((g) => {
      const d = document.createElement("details");
      d.className = "fgroup";
      d.dataset.path = g.path;
      d.open = !state.collapsed.has(g.path);
      const sum = document.createElement("summary");
      const name = document.createElement("span");
      name.className = "fg-path mono";
      name.textContent = g.path;
      const cnt = document.createElement("span");
      cnt.className = "fg-cnt";
      cnt.innerHTML = `<span class="add">+${g.added}</span> <span class="rem">−${g.removed}</span>`;
      sum.append(name, cnt);
      d.append(sum);
      d.addEventListener("toggle", () => {
        if (d.open) state.collapsed.delete(g.path);
        else state.collapsed.add(g.path);
      });
      for (const i of g.edits) d.append(changeRow(v, i, false));
      return d;
    }),
  );
}

/** Option+↓ / Option+↑ and the change bar: the next or previous change in this file. */
function jumpChange(dir: 1 | -1): void {
  const h = dir > 0 ? nextChange(state.hunks, changeCursor()) : prevChange(state.hunks, changeCursor());
  if (!h) return;
  lastJump = { line: Math.max(1, h.start), at: performance.now() };
  editor.jumpToLine(Math.max(1, h.start));
}
let lastJump = { line: 0, at: 0 };
/** Where next/previous counts from: the change just jumped to (for a few seconds), else the middle of the view. */
function changeCursor(): number {
  return performance.now() - lastJump.at < 4000 ? lastJump.line : editor.middleLine();
}

function openFile(path: string): void {
  send({ type: "recent_file", path });
  if (drive.on) {
    driveTo(path);
    closeMenu();
    return;
  }
  if (!state.opened.includes(path)) state.opened = [...state.opened, path];
  if (path === player.view().doc?.path) {
    state.viewPath = null;
  } else {
    setFollowFile(false);
    state.viewPath = path;
    send({ type: "open_file", path });
  }
  closeMenu();
  scheduleRender();
}

// ---------- design boards ----------

function boardsChanged(boards: BoardMeta[]): void {
  state.boards = boards;
  dropGoneBoards();
  // A board deleted (or made again under its name): what was cached, drafted or pending for it is forgotten.
  const docGone = docBoards.invalidate(boards);
  for (const path of docGone) docReplaced.add(path);
  for (const path of new Set([...diskBoards.invalidate(boards), ...docGone])) forgetBoardContent(path);
  const created = pendingBoard !== null ? boards.find((b) => sameBoardName(b.name, pendingBoard!)) : undefined;
  if (created) {
    pendingBoard = null;
    openFile(boardPath(created.name));
  }
  renderBoards();
  scheduleRender();
}

function renderBoardsCurrent(path: string | null): void {
  for (const row of document.querySelectorAll<HTMLElement>("#bd-list .bd-row")) row.setAttribute("aria-current", String(row.dataset.path === path));
}

function renderBoards(): void {
  const list = $("bd-list");
  const rows = boardRows(state.boards, shown().path);
  if (rows.length === 0) {
    const empty = document.createElement("span");
    empty.className = "empty";
    empty.textContent = "No boards yet. Notes and sketches you or the driver make show here.";
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(
    ...rows.map((r) => {
      const row = document.createElement("div");
      row.className = "bd-row";
      row.setAttribute("role", "listitem");
      row.dataset.name = r.name;
      row.dataset.type = r.type;
      row.dataset.path = r.path;
      row.setAttribute("aria-current", String(r.current));
      const open = document.createElement("button");
      open.type = "button";
      open.className = "bd-open";
      open.title = `Open ${r.label.toLowerCase()} board "${r.name}"`;
      open.innerHTML = icon(r.type === "notes" ? "document-text" : "paint-brush", 15);
      const label = document.createElement("span");
      label.className = "bd-label";
      label.textContent = r.name;
      const type = document.createElement("span");
      type.className = "bd-type";
      type.textContent = r.label;
      open.append(label, type);
      open.onclick = () => openFile(r.path);
      const rename = document.createElement("button");
      rename.type = "button";
      rename.className = "bd-act bd-rename";
      rename.setAttribute("aria-label", `Rename ${r.name}`);
      rename.title = "Rename";
      rename.innerHTML = icon("pencil", 13);
      rename.onclick = () => {
        const to = window.prompt(`Rename the board "${r.name}" to:`, r.name)?.trim();
        if (!to || to === r.name) return;
        send({ type: "board_rename", name: r.name, to });
        // The board I'm looking at keeps showing under its new name.
        if (state.viewPath === r.path) state.viewPath = boardPath(to);
        state.opened = state.opened.map((p) => (p === r.path ? boardPath(to) : p));
      };
      const del = document.createElement("button");
      del.type = "button";
      del.className = "bd-act bd-delete";
      del.setAttribute("aria-label", `Delete ${r.name}`);
      del.title = "Delete";
      del.innerHTML = icon("trash", 13);
      del.onclick = () => {
        if (!window.confirm(`Delete the board "${r.name}"? This can't be undone.`)) return;
        send({ type: "board_delete", name: r.name });
      };
      row.append(open, rename, del);
      return row;
    }),
  );
}

/** A board that's gone (deleted, renamed elsewhere) stops being shown. */
function dropGoneBoards(): void {
  const gone = (p: string) => isBoardPath(p) && !state.boards.some((b) => sameBoardName(b.name, boardNameOf(p)!));
  state.opened = state.opened.filter((p) => !gone(p));
  if (state.viewPath !== null && gone(state.viewPath)) {
    state.viewPath = null;
    setFollowFile(true);
  }
}

function showBoardForm(on: boolean): void {
  $("bd-form").hidden = !on;
  if (on) {
    $<HTMLInputElement>("bd-name").value = "";
    $("bd-name").focus();
  }
}

/**
 * Exports the board shown into the workspace: Markdown or .excalidraw from the server; SVG /
 * PNG rendered here. Bound to that board (its id) as it is once my edits are saved: switching
 * boards meanwhile, or the board replaced, never exports another one under its name.
 */
async function exportBoard(): Promise<void> {
  const s = shown();
  const board = boardHeader(s.path, state.boards);
  if (!board?.type || !s.path || s.stale) return;
  const path = s.path;
  const boardId = BoardLive.listedId(path, state.boards);
  const format = $<HTMLSelectElement>("export-format").value as "md" | "excalidraw" | "svg" | "png";
  const folder = $<HTMLInputElement>("export-folder").value.trim() || "design";
  $("export-pop").hidden = true;
  // What I just drew or typed is saved first: the export is of the board as it is now.
  const saved = await flushOwnSaves(8000);
  const failure = ownEdits.drafts.failure(path);
  if (!saved.ok || (ownEdits.drafts.has(path) && (ownEdits.drafts.dirty(path) || ownEdits.drafts.saving || failure))) {
    setBanner(`Not exported: your latest change to ${path} isn't saved${failure ? ` (${failure.message})` : !saved.ok ? ` (${saved.message})` : " yet"}.`, true);
    return;
  }
  // The same board, and its content as saved (my draft's, else what's shown of it — never another board's).
  const now = shown();
  const content = ownEdits.drafts.has(path) ? ownEdits.drafts.doc(path)! : now.path === path && !now.stale ? now.raw : diskBoards.idOf(path) === boardId ? state.disk.get(path) : undefined;
  if (BoardLive.listedId(path, state.boards) !== boardId || content === undefined) {
    setBanner(`Not exported: ${path} isn't the board shown any more.`, true);
    return;
  }
  let data: string | undefined;
  if (format === "svg" || format === "png") {
    try {
      data = await renderInPage({ kind: format, scene: content || emptySceneJson() });
    } catch (e) {
      setBanner(`Couldn't render the ${format.toUpperCase()}: ${(e as Error).message}`, true);
      return;
    }
  }
  // The server refuses a board that replaced it, and a picture of content that isn't the board's.
  send({ type: "board_export", board: board.name, format, folder, ...(boardId ? { boardId } : {}), ...(data !== undefined ? { data, content } : {}) });
}

function wireBoards(): void {
  $("board-export-btn").innerHTML = icon("arrow-down-tray", 13);
  $("board-export-btn").append("Export…");
  $("board-export-btn").onclick = () => {
    const board = boardHeader(shown().path, state.boards);
    if (!board?.type) return;
    const formats = board.type === "notes" ? [["md", "Markdown (.md)"]] : [["excalidraw", "Excalidraw (.excalidraw)"], ["svg", "SVG (.svg)"], ["png", "PNG (.png)"]];
    $("export-format").replaceChildren(
      ...formats.map(([v, l]) => {
        const o = document.createElement("option");
        o.value = v!;
        o.textContent = l!;
        return o;
      }),
    );
    $("export-pop").hidden = !$("export-pop").hidden;
  };
  $("export-cancel").onclick = () => ($("export-pop").hidden = true);
  $("export-pop").addEventListener("submit", (e) => {
    e.preventDefault();
    void exportBoard();
  });
  // Typing on a Notes board while the agent works takes the wheel (then I type at the wheel).
  const noteTakeover = (e: Event, edit: KeyEdit | null): void => {
    if (!edit || drive.on || editor.editable) return;
    const s = shown();
    if (!s.path || boardHeader(s.path, state.boards)?.type !== "notes" || player.view().behind || state.status === "idle") return;
    e.preventDefault();
    if (pendingBoardEdit?.kind === "key" && pendingBoardEdit.path === s.path) {
      // More typing before the wheel is mine: it joins the first key.
      const prev = pendingBoardEdit.edit;
      if (prev.kind === "insert" && edit.kind === "insert") pendingBoardEdit = { ...pendingBoardEdit, edit: { kind: "insert", text: prev.text + edit.text } };
      return;
    }
    pendingBoardEdit = { kind: "key", path: s.path, edit, sel: editor.selection() };
    takeWheelNow();
    setBanner("You took the wheel: type on the board, then hand back.", true);
  };
  $("editor").addEventListener("keydown", (e) => noteTakeover(e, e.altKey ? null : keyEditFor(e)), { capture: true });
  $("editor").addEventListener("paste", (e) => noteTakeover(e, { kind: "insert", text: e.clipboardData?.getData("text/plain") ?? "" }), { capture: true });
  $("bd-new").innerHTML = icon("plus", 13);
  $("bd-new").append("New board");
  $("bd-new").onclick = () => showBoardForm($("bd-form").hidden === true);
  $("bd-cancel").onclick = () => showBoardForm(false);
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-board-type]")) {
    b.onclick = () => {
      state.newBoardType = b.dataset.boardType === "sketch" ? "sketch" : "notes";
      for (const x of document.querySelectorAll<HTMLButtonElement>("[data-board-type]")) x.setAttribute("aria-pressed", String(x.dataset.boardType === state.newBoardType));
    };
  }
  $("bd-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $<HTMLInputElement>("bd-name").value.trim();
    if (!name) return;
    send({ type: "board_create", name, boardType: state.newBoardType });
    showBoardForm(false);
    // Opened as soon as it's listed.
    pendingBoard = name;
  });
}

/** A board I just created: opened once the server lists it. */
let pendingBoard: string | null = null;

// ---------- my own board edits (the agent idle) ----------

/** Whose content (board id) state.disk and the agent's document hold for each board path. */
const diskBoards = new BoardLive();
const docBoards = new BoardLive();
/** The agent's board documents whose board was replaced: not that board's until the agent opens it again. */
const docReplaced = new Set<string>();
/** Board paths asked for (open_file) and not answered yet. */
const boardFetching = new Set<string>();

/** The board under `path` is gone or was replaced: its old content is kept only for replay (the timeline). */
function forgetBoardContent(path: string): void {
  state.disk.delete(path);
  ownEdits.drafts.forget(path);
  draftBoardIds.delete(path);
  if (pendingBoardEdit?.path === path) pendingBoardEdit = null;
  boardFetching.delete(path);
  // Its saves won't be answered as mine any more: whatever waited for them checks again.
  ownBarrier.answered();
}

/** A board path at live whose content isn't here yet (the board shown is a new one): asked for once. */
function fetchBoard(path: string): void {
  if (boardFetching.has(path)) return;
  boardFetching.add(path);
  send({ type: "open_file", path });
}

/** The id of the board a draft was opened on: its saves name it, so they never land on a board that replaced it. */
const draftBoardIds = new Map<string, string>();
function rememberBoardId(path: string, id = BoardLive.listedId(path, state.boards)): void {
  if (id) draftBoardIds.set(path, id);
}
function boardIdOf(path: string): { boardId?: string } {
  const id = draftBoardIds.get(path);
  return id ? { boardId: id } : {};
}

/** I changed the Sketch board shown (Excalidraw, debounced): at the wheel, my own edit (the agent idle), or — the agent working — it takes the wheel. */
function sketchChanged(edit: { path: string; boardId?: string; scene: string; base: string }): void {
  // The board the change was made on (never whatever is shown now), and only if it's a sketch.
  const route = sketchEditRoute(edit, state.boards, { driving: drive.on, drivingPath: drive.on && drive.path && drive.drafts.has(drive.path) ? drive.path : null, own: !drive.on && ownEdits.drafts.has(edit.path) });
  if (route === "drive") onDriverEdit(edit.scene);
  else if (route === "own") ownEdit(edit.path, edit.scene);
  else if (route === "pending") pendingBoardEdit = { kind: "scene", ...edit };
  else if (route === "take" && state.status === "idle" && drive.state === "agent" && !player.view().behind) {
    // The agent idle after all (its draft was let go meanwhile): my own edit, from what I started on.
    ownEdits.drafts.load(edit.path, edit.base);
    rememberBoardId(edit.path, edit.boardId);
    ownEdit(edit.path, edit.scene);
  } else if (route === "take") {
    // The agent is working: drawing takes the wheel (its step ends now); the drawing is my first change.
    pendingBoardEdit = { kind: "scene", ...edit };
    takeWheelNow();
  }
}

/**
 * The edit that took the wheel, applied once its board is open at the wheel: a drawing
 * (merged onto the board as it is then, from what it was when I started), or the key or
 * paste on a note (at the selection I made it at).
 */
type PendingBoardEdit = { kind: "scene"; path: string; scene: string; base: string } | { kind: "key"; path: string; edit: KeyEdit; sel: { from: number; to: number } };
let pendingBoardEdit: PendingBoardEdit | null = null;
/** Where the caret goes once the editor shows the replayed key. */
let pendingCaret: number | null = null;

/** Applies the edit that took the wheel to its board's draft (now open at the wheel). */
function replayPendingEdit(path: string): void {
  const pending = pendingBoardEdit;
  if (!pending || pending.path !== path || !drive.drafts.has(path) || drive.path !== path) return;
  pendingBoardEdit = null;
  const draft = drive.drafts.doc(path) ?? "";
  if (pending.kind === "scene") onDriverEdit(takeoverScene(pending, draft));
  else {
    const out = applyKeyEdit(toLf(draft), pending.sel, pending.edit);
    onDriverEdit(out.text);
    pendingCaret = out.caret;
    focusEditor();
  }
}
/** Taking the wheel by editing a board: no waiting for the agent's step to end. */
let takeNowWhenPending = false;

/** Takes the wheel at once (editing a board while the agent works). */
function takeWheelNow(): void {
  const ui = wheelUi(drive.state, drive.mine);
  if (ui.action === "take") {
    takeNowWhenPending = true;
    takeWheel();
  } else if (ui.takeNow) send({ type: "wheel", action: "take_now" });
}

/** A board I may edit myself: shown at live, the agent idle and nobody at the wheel. */
function ownBoardEditable(path: string | null, v: PlayerView): boolean {
  if (drive.on || !isBoardPath(path) || v.behind || drive.state !== "agent" || !state.sessionActive) return false;
  if (state.status !== "idle") return false;
  return boardHeader(path, state.boards)?.type != null;
}

/** The working copy of the board I may edit (loaded from what's shown); the others go once saved. */
function syncOwnEdits(path: string | null, raw: string): void {
  // Saves refused only because the agent worked: tried again (once) now that I may edit. Other failures wait for an edit.
  if (path && ownEdits.drafts.retryBusy().length) ownSaveNow();
  if (path && !ownEdits.drafts.has(path)) {
    ownEdits.drafts.load(path, raw);
    rememberBoardId(path);
  }
  const others = ownEdits.drafts.paths().filter((p) => p !== path);
  if (others.length === 0) return;
  if (others.some((p) => ownEdits.drafts.dirty(p))) ownSaveNow();
  else if (ownEdits.drafts.settled()) {
    const keep = path ? ownEdits.drafts.doc(path) : undefined;
    ownEdits.drafts.clear();
    if (path && keep !== undefined) ownEdits.drafts.load(path, keep);
  }
}

function ownEdit(path: string, text: string): void {
  ownEdits.drafts.edit(path, text);
  window.clearTimeout(ownEdits.timer);
  ownEdits.timer = window.setTimeout(ownSaveNow, AUTOSAVE_MS);
  scheduleRender();
}

function ownSaveNow(): void {
  window.clearTimeout(ownEdits.timer);
  for (const r of ownEdits.drafts.flush()) send({ type: "board_save", path: r.path, content: r.content, expected: r.expected, rev: r.rev, ...boardIdOf(r.path) });
}

/** A save of mine was refused: a conflict takes what's there now; anything else is kept and tried again once I may edit. */
function ownSaveError(msg: { path: string; message: string; disk?: string | null; rev?: number; conflict?: boolean; busy?: boolean }): boolean {
  if (msg.rev === undefined) return false;
  const path = ownEdits.drafts.error(msg.rev, msg);
  if (path === null) return false;
  if (msg.conflict) {
    // What's on disk now is the board: shown (and edited on) from here, never the stale copy.
    ownEdits.drafts.takeDisk(path);
    if (typeof msg.disk === "string") state.disk.set(path, msg.disk);
    else state.disk.delete(path);
  }
  setBanner(msg.conflict ? `${path} changed meanwhile: it shows what's there now.` : msg.busy ? `${msg.message} Your edit is kept and saved when the agent is idle.` : `${path} wasn't saved: ${msg.message} Your edit is kept; edit again to retry.`, true);
  // Whatever waited for my saves (an export, my message) knows this one wasn't written.
  ownBarrier.refused(`${path} wasn't saved (${msg.conflict ? "it changed meanwhile" : msg.message})`);
  ownBarrier.answered();
  scheduleRender();
  return true;
}

/** Saves of mine still unanswered, waited on before my message goes (so none is refused once the agent works) or an export. */
const ownBarrier = new SaveBarrier({
  flush: ownSaveNow,
  saving: () => ownEdits.drafts.saving,
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (id) => window.clearTimeout(id),
});
/** Hands over my pending board edits and waits (briefly) for their answers. */
function flushOwnSaves(timeoutMs = 3000): Promise<BarrierResult> {
  sketchView.flushNow();
  return ownBarrier.wait(timeoutMs);
}

// ---------- the wheel ----------

/** The server says who drives. */
function wheelChanged(next: WheelState, mine: boolean, lease?: string): void {
  if (state.sessionId) {
    if (mine && lease) sessionStorage.setItem(leaseKey(state.sessionId), lease);
    else if (!mine || next === "agent") sessionStorage.removeItem(leaseKey(state.sessionId));
  }
  const was = drive.on;
  drive.state = next;
  drive.mine = mine;
  if (takeNowWhenPending && mine && next === "pending") send({ type: "wheel", action: "take_now" });
  if (next === "agent" || !mine || next === "navigator") takeNowWhenPending = false;
  if (!mine && next === "agent") pendingBoardEdit = null;
  drive.on = wheelUi(next, mine).driving;
  if (!was && drive.on) startDriving();
  else if (was && !drive.on) stopDriving();
  scheduleRender();
}

function startDriving(): void {
  // A selection still settling into a chip was for pointing at code: at the wheel, selecting is editing.
  window.clearTimeout(state.pendingSelTimer);
  state.pendingSel = null;
  const s = shown();
  askInput.placeholder = "Note for the agent (sent when you hand back)… · ⌘/Ctrl+Enter hands back";
  $("send-btn").textContent = "Hand back";
  // The board whose edit took the wheel, else the file shown.
  const target = pendingBoardEdit?.path ?? (s.path && !s.absent ? s.path : null);
  if (target) {
    driveTo(target);
    replayPendingEdit(target);
  } else openQuickOpen();
}

function stopDriving(): void {
  window.clearTimeout(drive.saveTimer);
  editor.setEditable(false);
  if (drive.sent) {
    // Handed back: the note went with it.
    askInput.value = "";
    growAsk();
  }
  drive.drafts.clear();
  drive.loading.clear();
  drive.path = null;
  drive.handing = false;
  drive.sent = false;
  askInput.readOnly = false;
  state.viewPath = null;
  setFollowFile(true);
  askInput.placeholder = "Ask or instruct… (typing pauses the driver; Enter sends, Shift+Enter new line)";
  $("send-btn").textContent = "Send";
  setText($("wheel-saved"), "");
}

/**
 * At the wheel, the editor takes the focus — once it's editable: rendered first, since
 * CodeMirror can't be focused while it isn't (the focus would stay in the ask box and
 * their typing would go there).
 */
function focusEditor(): void {
  window.setTimeout(() => {
    if (!drive.on) return;
    render();
    editor.focus();
    if (pendingCaret !== null) {
      editor.placeCaret(pendingCaret);
      pendingCaret = null;
    }
  }, 0);
}

/** At the wheel: edit `path` (the current one is saved first). */
function driveTo(path: string): void {
  saveNow();
  drive.path = path;
  if (!drive.drafts.has(path) && !drive.loading.has(path)) {
    drive.loading.add(path);
    send({ type: "open_file", path });
  }
  scheduleRender();
  if (drive.drafts.has(path)) focusEditor();
}

/** At the wheel: a new file (created at once, empty). */
function createDriven(path: string): void {
  saveNow();
  drive.drafts.create(path);
  drive.path = path;
  saveNow();
  scheduleRender();
  focusEditor();
}

/** The navigator typed (the editor's LF text; the draft keeps each line's own ending). */
function onDriverEdit(text: string): void {
  if (!drive.on) {
    const path = shown().path;
    if (path && ownEdits.drafts.has(path)) ownEdit(path, text);
    return;
  }
  if (!drive.path || drive.handing) return;
  drive.drafts.edit(drive.path, text);
  window.clearTimeout(drive.saveTimer);
  drive.saveTimer = window.setTimeout(() => saveNow(), AUTOSAVE_MS);
  scheduleRender();
}

/** Sends the drafts that differ from disk (each conditional on what this tab last confirmed there; one in flight per file). */
function saveNow(): void {
  window.clearTimeout(drive.saveTimer);
  if (!drive.on) return;
  for (const r of drive.drafts.flush()) send({ type: "wheel_save", path: r.path, content: r.content, expected: r.expected, rev: r.rev, ...boardIdOf(r.path) });
  scheduleRender();
}

function wheelSaved(rev: number | undefined, committed?: string): void {
  if (!drive.on || rev === undefined || !drive.drafts.ack(rev, committed)) return;
  drive.savedAt = performance.now();
  // Typed meanwhile: the next save goes now.
  saveNow();
  continueHandback();
}

function wheelError(msg: { path: string; message: string; disk?: string | null; rev?: number; conflict?: boolean; handback?: boolean }): void {
  if (msg.handback) {
    // Refused (a save failed): they keep the wheel and their drafts.
    unfreeze();
    setBanner(msg.message, true);
    return;
  }
  const failed = drive.on && msg.rev !== undefined ? drive.drafts.error(msg.rev, msg) : null;
  if (!failed) {
    setBanner(msg.message, true);
    return;
  }
  // The draft stays as it is: the problem bar asks what to do.
  if (drive.handing && !drive.sent) {
    unfreeze();
    setBanner("A save didn't go through, so you still have the wheel. Resolve it, then hand back.", true);
  }
  scheduleRender();
}

function unfreeze(): void {
  drive.handing = false;
  drive.sent = false;
  askInput.readOnly = false;
  scheduleRender();
}

/** The problem bar's buttons: keep mine / take disk (a conflict), retry / discard (another failure). */
function resolveProblem(keep: boolean): void {
  const first = drive.drafts.failures()[0];
  if (!first) return;
  const [path, f] = first;
  if (f.conflict) {
    if (keep) drive.drafts.keepMine(path);
    else drive.drafts.takeDisk(path);
  } else if (keep) drive.drafts.retry(path);
  else drive.drafts.discard(path);
  if (drive.path === path && !drive.drafts.has(path)) drive.path = null;
  saveNow();
}

function takeWheel(): void {
  // Only at live.
  if (player.view().behind) player.goLive();
  send({ type: "wheel", action: "take" });
}

/** Hand back: editing freezes, every draft is saved and answered, then the hand back (with the note) goes. */
function handBack(): void {
  if (!drive.on || drive.handing) return;
  // What I just drew is saved with the rest.
  sketchView.flushNow();
  drive.handing = true;
  drive.note = askInput.value.trim();
  askInput.readOnly = true;
  saveNow();
  continueHandback();
}

function continueHandback(): void {
  if (!drive.handing || drive.sent) return;
  if (drive.drafts.failures().length) {
    unfreeze();
    setBanner("A save didn't go through, so you still have the wheel. Resolve it, then hand back.", true);
    return;
  }
  if (!drive.drafts.settled()) return;
  drive.sent = true;
  send({ type: "wheel", action: "handback", note: drive.note });
}

function wheelAction(): void {
  const ui = wheelUi(drive.state, drive.mine);
  if (ui.action === "take") takeWheel();
  else if (ui.action === "handback") handBack();
  // Handing over after this step: the key takes it now.
  else if (ui.takeNow) send({ type: "wheel", action: "take_now" });
}

let lastWheelKey = "";
function renderWheel(ui: ReturnType<typeof wheelUi>): void {
  const failures = drive.on ? drive.drafts.failures() : [];
  const saved = !drive.on ? "" : drive.handing ? "Handing back…" : failures.length ? "Not saved" : !drive.drafts.settled() ? "Saving…" : drive.savedAt ? "Saved" : "";
  const problem = failures[0];
  const key = JSON.stringify([drive.state, drive.mine, saved, problem?.[0] ?? null, problem?.[1].message ?? null]);
  $("editor-area").classList.toggle("driving", ui.driving);
  $("editor-area").classList.toggle("handing-back", drive.handing);
  $("player").classList.toggle("wheel-off", ui.driving);
  for (const id of ["pp-play", "pp-slower", "pp-faster", "pp-restart", "pp-next"]) $<HTMLButtonElement>(id).disabled = ui.driving;
  if (key === lastWheelKey) return;
  lastWheelKey = key;
  const b = $<HTMLButtonElement>("wheel-btn");
  b.dataset.state = drive.on ? "navigator" : drive.state;
  b.disabled = !ui.enabled;
  b.innerHTML = icon(ui.action === "handback" ? "arrow-uturn-down" : "hand-raised", 13);
  b.append(ui.button);
  const wk = comboLabel(currentKeymap().wheel, MAC);
  b.title = ui.action === "handback" ? `Hand back to the agent, with your note (⌘/Ctrl+Enter or ${wk})` : `Take the wheel: you edit, the agent waits (${wk})`;
  const banner = $("wheel-banner");
  banner.hidden = !ui.banner;
  banner.dataset.mode = ui.driving ? "driving" : "watching";
  setText($("wheel-text"), ui.banner ?? "");
  $("wheel-now-btn").hidden = !ui.takeNow;
  $("wheel-back-btn").hidden = !ui.driving;
  setText($("wheel-saved"), saved);
  // A refused save: the draft is kept; they choose.
  $("wheel-problem").hidden = !problem;
  if (problem) {
    const [path, f] = problem;
    setText($("wheel-problem-text"), f.conflict ? `${path} changed on disk since you last saved it. Keep mine saves yours over it; Take disk drops your draft.` : `Couldn't save ${path}: ${f.message}`);
    setText($("wheel-keep-btn"), f.conflict ? "Keep mine" : "Retry");
    setText($("wheel-disk-btn"), f.conflict ? "Take disk" : "Discard my change");
  }
}

// ---------- keyboard shortcuts ----------

/** The keys in effect: the defaults, with the (global) overrides. */
function currentKeymap(): Keymap {
  return keymap(state.shortcuts, MAC);
}

const cycle = <T,>(all: readonly T[], v: T): T => all[(all.indexOf(v) + 1) % all.length]!;

/** What each action does (a key press does the same as its button). */
function runAction(id: ActionId): void {
  switch (id) {
    case "playPause":
      return player.playPause();
    case "slower":
      return player.slower();
    case "faster":
      return player.faster();
    case "restartEdit":
      return player.restartEdit();
    case "nextEdit":
      return player.nextEdit();
    case "live":
      return player.goLive();
    case "normalSpeed":
      return player.setSpeed(1);
    case "nextChange":
      return jumpChange(1);
    case "prevChange":
      return jumpChange(-1);
    case "wheel":
      return wheelAction();
    case "openFile":
      return openQuickOpen();
    case "find":
      return editor.openFind();
    case "followFile":
      return $("follow-btn").click();
    case "followScroll":
      return $("follow-scroll-btn").click();
    case "marks":
      return document.querySelector<HTMLButtonElement>(`#change-bar .seg-btn[data-view="${cycle(["marks", "diff", "off"] as const, state.changeView)}"]`)?.click();
    case "baseline": {
      const sel = $<HTMLSelectElement>("chg-baseline");
      sel.value = cycle(["session", "message", "edit"] as const, state.baseline);
      sel.dispatchEvent(new Event("change"));
      return;
    }
    case "mute":
      return $("mute-btn").click();
    case "paneChanges":
      return openPane(togglePane(state.pane, "changes"));
    case "paneChat":
      return openPane(togglePane(state.pane, "chat"));
    case "paneTools":
      return openPane(togglePane(state.pane, "tools"));
    case "paneSettings":
      return openPane(togglePane(state.pane, "settings"));
    case "paneBoards":
      return openPane(togglePane(state.pane, "boards"));
    case "paneShortcuts":
      return openPane(togglePane(state.pane, "shortcuts"));
    case "removeChip":
      if (!state.chips.length) return;
      state.chips = state.chips.slice(0, -1);
      return renderChips();
    case "focusAsk":
      return askInput.focus();
    case "focusEditor":
      return editor.focus();
  }
}

/** The action whose new key is being pressed (the Shortcuts pane's Change). */
let recording: ActionId | null = null;

function recordKey(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
  const id = recording!;
  if (e.code === "Escape" && !e.altKey && !e.metaKey && !e.ctrlKey) {
    recording = null;
    renderShortcuts();
    return;
  }
  const combo = comboFromEvent(e);
  if (!combo) {
    // A modifier on its own: keep listening; a bare key: say how.
    if (!/^(Alt|Shift|Meta|Control)/.test(e.code)) setText($("sc-hint"), "Use Option, ⌘ or Ctrl with a key (Esc cancels).");
    return;
  }
  recording = null;
  setShortcuts(rebind(state.shortcuts, id, combo, MAC));
}

/** The global keymap changed here: applied, and the server tells every tab. */
function setShortcuts(overrides: Overrides): void {
  state.shortcuts = overrides;
  pushSetting({ shortcuts: overrides });
  renderShortcuts();
  renderKeyTitles();
}

function renderShortcuts(): void {
  const map = currentKeymap();
  const rows: HTMLElement[] = [];
  let group = "";
  for (const a of ACTIONS) {
    if (a.group !== group) {
      group = a.group;
      const h = document.createElement("div");
      h.className = "pane-sub";
      h.textContent = group;
      rows.push(h);
    }
    const row = document.createElement("div");
    row.className = "sc-row";
    row.dataset.action = a.id;
    const label = document.createElement("span");
    label.className = "sc-label";
    label.textContent = a.label;
    const k = document.createElement("kbd");
    k.className = "sc-key";
    k.textContent = recording === a.id ? "Press a key…" : comboLabel(map[a.id], MAC);
    const change = document.createElement("button");
    change.type = "button";
    change.className = "chip-btn sc-change";
    change.dataset.keepFocus = "";
    change.textContent = recording === a.id ? "Cancel" : "Change";
    change.onclick = () => {
      recording = recording === a.id ? null : a.id;
      renderShortcuts();
    };
    row.append(label, k, change);
    if (recording === a.id) {
      const hint = document.createElement("span");
      hint.id = "sc-hint";
      hint.className = "hint sc-hint";
      hint.textContent = "Press the new combo (Esc cancels).";
      row.append(hint);
    }
    rows.push(row);
  }
  $("sc-list").replaceChildren(...rows);
}

/** Each button's tooltip ends with its current key. */
const KEY_TITLES: Array<[string, ActionId]> = [
  ["pp-play", "playPause"],
  ["pp-slower", "slower"],
  ["pp-faster", "faster"],
  ["pp-restart", "restartEdit"],
  ["pp-next", "nextEdit"],
  ["behind-chip", "live"],
  ["pp-normal", "normalSpeed"],
  ["chg-prev", "prevChange"],
  ["chg-next", "nextChange"],
  ["open-file-btn", "openFile"],
  ["follow-btn", "followFile"],
  ["follow-scroll-btn", "followScroll"],
  ["chg-baseline", "baseline"],
  ["mute-btn", "mute"],
];
const PANE_KEYS: Record<PaneId, ActionId> = { changes: "paneChanges", files: "openFile", boards: "paneBoards", chat: "paneChat", tools: "paneTools", settings: "paneSettings", shortcuts: "paneShortcuts" };

/** "Next edit (⌥→)": the element's own title (its key part dropped) with the current key. */
function keyTitle(el: HTMLElement, id: ActionId): void {
  el.dataset.titleBase ??= (el.title || el.getAttribute("aria-label") || "").replace(/\s*\((?:Option|⌘|Ctrl|Alt)[^)]*\)\s*$/, "");
  const combo = currentKeymap()[id];
  el.title = combo ? `${el.dataset.titleBase} (${comboLabel(combo, MAC)})` : el.dataset.titleBase;
}

function renderKeyTitles(): void {
  for (const [elId, id] of KEY_TITLES) keyTitle($(elId), id);
  for (const b of document.querySelectorAll<HTMLButtonElement>(".rail-btn")) keyTitle(b, PANE_KEYS[b.dataset.pane as PaneId]);
  for (const b of document.querySelectorAll<HTMLButtonElement>("#change-bar .seg-btn")) keyTitle(b, "marks");
  lastWheelKey = "";
  scheduleRender();
}

function closeMenu(): void {
  $("menu").hidden = true;
  $("sessions-btn").setAttribute("aria-expanded", "false");
}

// ---------- the file explorer (a pane; ⌘P / Ctrl+P opens it with its search focused) ----------
let fxSelected = 0;
let fxKey = "";
/** Every file the explorer offers: the workspace's (from the server's list) and the driver's (even before they exist on disk). */
function fxFiles(): string[] {
  return openableFiles(state.files, [...player.paths(), ...state.opened, ...(drive.on ? drive.drafts.paths() : [])], state.work.editing, state.work.unfinished).map((f) => f.path);
}
function fxRows(): ExplorerRow[] {
  const query = $<HTMLInputElement>("fx-search").value;
  const files = fxFiles();
  return explorerRows({ files, recent: state.recent, query, expanded: state.expanded, collapsed: state.collapsedDirs, current: shown().path, create: drive.on ? createCandidate(query, files) : null });
}
/** The rows ↑/↓ and Enter move through: the files (and Create). */
const fxPickable = (r: ExplorerRow) => r.kind === "file" || r.kind === "create";

/** Opens the explorer with its search focused (⌘P, the header's Open file…). */
function openQuickOpen(): void {
  closeMenu();
  if (state.pane !== "files") openPane("files");
  const search = $<HTMLInputElement>("fx-search");
  search.value = "";
  fxSelected = 0;
  fxKey = "";
  renderExplorer();
  search.focus();
}

function fxOpen(row: ExplorerRow): void {
  if (row.kind === "create") createDriven(row.path);
  else if (row.kind === "file") openFile(row.path);
}

function renderExplorer(): void {
  if (state.pane !== "files") return;
  const rows = fxRows();
  const picks = rows.filter(fxPickable);
  fxSelected = Math.max(0, Math.min(fxSelected, picks.length - 1));
  const searching = $<HTMLInputElement>("fx-search").value.trim() !== "";
  const key = JSON.stringify([rows, fxSelected, searching]);
  if (key === fxKey) return;
  fxKey = key;
  const tree = $("fx-tree");
  if (!rows.length) {
    tree.innerHTML = `<div class="fx-empty">${searching ? "No matching files" : "No files yet"}</div>`;
    return;
  }
  let pick = -1;
  tree.replaceChildren(
    ...rows.map((r) => {
      if (r.kind === "group") {
        const h = document.createElement("div");
        h.className = "fx-group";
        h.dataset.testid = "pp-explorer-group";
        h.textContent = r.name;
        return h;
      }
      const b = document.createElement("button");
      b.type = "button";
      b.className = `fx-row fx-${r.kind}${r.current ? " current" : ""}`;
      b.style.paddingLeft = `${8 + r.depth * 14}px`;
      b.dataset.path = r.path;
      b.dataset.kind = r.kind;
      if (r.recent) b.dataset.recent = "true";
      if (fxPickable(r)) {
        pick++;
        if (searching && pick === fxSelected) b.classList.add("selected");
      }
      if (r.kind === "dir") {
        b.setAttribute("aria-expanded", String(!!r.open));
        b.innerHTML = icon(r.open ? "chevron-down" : "chevron-right", 12) + icon("folder", 13);
        b.onclick = () => {
          if (searching) return;
          if (r.open) {
            state.expanded.delete(r.path);
            state.collapsedDirs.add(r.path);
          } else {
            state.expanded.add(r.path);
            state.collapsedDirs.delete(r.path);
          }
          fxKey = "";
          renderExplorer();
        };
      } else {
        const marker = fileMarker(r.path, state.work.editing, state.work.unfinished);
        b.innerHTML = icon(r.kind === "create" ? "plus" : marker === "typing" ? "pencil" : marker === "unfinished" ? "exclamation-triangle" : "document", 13);
        b.onclick = () => fxOpen(r);
      }
      b.append(r.name);
      b.title = r.path;
      return b;
    }),
  );
  (tree.querySelector(searching ? ".fx-row.selected" : ".fx-row.current") as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
}

function renderMenu(): void {
  const items: HTMLElement[] = [];
  const sessionsHeader = document.createElement("div");
  sessionsHeader.className = "menu-header";
  sessionsHeader.textContent = "Sessions";
  items.push(sessionsHeader);
  for (const x of state.sessions.slice(0, 8)) {
    const b = document.createElement("button");
    b.type = "button";
    const current = x.id === state.sessionId;
    b.className = `menu-item switch-session${current ? " current" : ""}`;
    b.dataset.id = x.id;
    b.innerHTML = icon("queue-list", 13);
    b.append(current ? `${x.title} (this one)` : x.title);
    const badge = document.createElement("span");
    badge.className = "status-badge";
    badge.dataset.status = x.status;
    badge.textContent = LIST_STATUS_LABELS[x.status];
    b.append(badge);
    if (!current) b.onclick = () => location.assign(`/s/${encodeURIComponent(x.id)}`);
    items.push(b);
  }
  const all = document.createElement("button");
  all.type = "button";
  all.id = "all-sessions";
  all.className = "menu-item";
  all.innerHTML = icon("arrow-uturn-left", 13);
  all.append("All sessions");
  all.onclick = () => location.assign("/");
  const next = document.createElement("button");
  next.type = "button";
  next.id = "new-session";
  next.className = "menu-item";
  next.innerHTML = icon("plus", 13);
  next.append("New session");
  next.onclick = () => {
    closeMenu();
    showStart();
  };
  items.push(all, next);
  $("menu").replaceChildren(...items);
}

function openPane(pane: PaneId | null): void {
  state.pane = pane;
  // This tab's own (remembered in this browser, not a global setting).
  localStorage.setItem(PANE_KEY, pane ?? "none");
  const el = $("pane");
  el.hidden = pane === null;
  el.dataset.pane = pane ?? "";
  for (const id of ["changes", "files", "boards", "chat", "tools", "settings", "shortcuts"] as const) $(`pane-${id}`).hidden = pane !== id;
  if (pane === "boards") renderBoards();
  if (pane === "shortcuts") renderShortcuts();
  fxKey = "";
  if (pane === "files") renderExplorer();
  lastChangesKey = "";
  if (pane === "settings" && ($("voice-lab") as HTMLDetailsElement).open) renderVoiceLab();
  setText($("pane-title"), pane ? PANE_TITLES[pane] : "");
  for (const b of document.querySelectorAll<HTMLButtonElement>(".rail-btn")) b.setAttribute("aria-pressed", String(b.dataset.pane === pane));
  if (pane === "chat") transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function addTranscript(entry: TranscriptEntry): void {
  const el = document.createElement("div");
  el.className = entry.role === "tool" ? "chip" : entry.role === "warning" ? "chip warning" : `msg ${entry.role}`;
  if (entry.role === "warning") el.innerHTML = icon("exclamation-triangle", 12);
  el.append(entry.text);
  el.dataset.role = entry.role;
  transcriptEl.append(el);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function termAppend(text: string, cls?: string): void {
  const span = document.createElement("span");
  if (cls) span.className = cls;
  span.textContent = text;
  terminalEl.append(span);
  terminalEl.scrollTop = terminalEl.scrollHeight;
}

/** The backend's own tool steps under way (their arguments, for the Tools pane once they end). */
const toolSteps = new Map<string, { tool: string; args: string }>();

function addToolCall(tool: string, target: string | undefined, result: string): void {
  const list = $("tool-calls");
  list.querySelector(".empty")?.remove();
  const el = document.createElement("div");
  el.className = "tool-call";
  el.dataset.tool = tool;
  el.title = result;
  const name = document.createElement("strong");
  name.textContent = tool;
  el.append(name, `${target ? ` ${target}` : ""} → ${result.split("\n")[0]}`);
  list.append(el);
  list.scrollTop = list.scrollHeight;
}

function renderModels(): void {
  for (const id of ["model-select", "start-model"]) {
    const sel = $<HTMLSelectElement>(id);
    const current = sel.value || state.defaultModel;
    sel.replaceChildren(
      ...state.models.map((m) => {
        const o = document.createElement("option");
        o.value = m.id;
        o.textContent = m.name && m.name !== m.id ? m.name : m.id;
        return o;
      }),
    );
    sel.value = state.models.some((m) => m.id === current) ? current : state.defaultModel;
  }
}

/** The server's settings (on hello, and each change from any tab of this session). */
function applySettings(settings: Extract<ServerMessage, { type: "settings" }>["settings"]): void {
  state.speed = baseSpeed(settings.speed);
  picker.setRecent(settings.recentWorkspaces);
  $<HTMLInputElement>("speed").value = String(state.speed);
  setText($("speed-label"), `${state.speed} chars/s`);
  state.muted = settings.muted || !speaker.supported;
  renderMute();
  const pause = (settings.editPauseMs ?? DEFAULT_EDIT_PAUSE_MS) / 1000;
  $<HTMLInputElement>("edit-pause").value = String(pause);
  setText($("edit-pause-label"), `${pause.toFixed(1)} s`);
  const change = (settings.changePauseMs ?? DEFAULT_CHANGE_PAUSE_MS) / 1000;
  $<HTMLInputElement>("change-pause").value = String(change);
  setText($("change-pause-label"), `${change.toFixed(1)} s`);
  renderNarrate(settings.narrateFirst !== false);
  if (document.activeElement !== $("cmd-timeout")) $<HTMLInputElement>("cmd-timeout").value = String(settings.commandTimeoutSec ?? DEFAULT_COMMAND_TIMEOUT_SEC);
  // The server-confirmed speed (mine echoed, or another tab's), set quietly: no echo back.
  const rate = typeof settings.rate === "number" ? rateSync.received(settings.rate) : null;
  if (rate !== null) {
    speaker.setSpeed(rate);
    player.setSpeed(rate, { quiet: true });
  }
  applyPrefs(settings);
}

/**
 * The page's preferences from the (global) settings, applied quietly; this browser's
 * storage is only a cache. One the server doesn't have yet (an older install) is sent up.
 */
function applyPrefs(p: Settings): void {
  const missing: Partial<Settings> = {};
  applyingRemote = true;
  try {
    if (p.voice) {
      if (speaker.voice?.voiceURI !== p.voice && speaker.voice?.name !== p.voice) {
        speaker.setVoiceKey(p.voice);
        localStorage.setItem(VOICE_KEY, p.voice);
        const sel = $<HTMLSelectElement>("voice-select");
        if ([...sel.options].some((o) => o.value === p.voice)) sel.value = p.voice;
        if (($("voice-lab") as HTMLDetailsElement).open) renderVoiceLab();
      }
    } else if (readStored(localStorage, VOICE_KEY)) missing.voice = readStored(localStorage, VOICE_KEY)!;
    if (typeof p.speechRate === "number") {
      speaker.rate = clampRate(p.speechRate);
      $<HTMLInputElement>("rate").value = String(speaker.rate);
      setText($("rate-label"), `${speaker.rate.toFixed(2)}×`);
    } else if (speaker.rate !== 1) missing.speechRate = speaker.rate;
    const shortcuts = p.shortcuts ?? {};
    if (JSON.stringify(shortcuts) !== JSON.stringify(state.shortcuts)) {
      state.shortcuts = shortcuts;
      if (state.pane === "shortcuts") renderShortcuts();
      renderKeyTitles();
    }
    if (p.model) {
      const start = $<HTMLSelectElement>("start-model");
      if ([...start.options].some((o) => o.value === p.model)) start.value = p.model;
    }
  } finally {
    applyingRemote = false;
  }
  if (Object.keys(missing).length) pushSetting(missing);
}

function renderNarrate(on: boolean): void {
  const b = $("narrate-btn");
  b.setAttribute("aria-pressed", String(on));
  b.textContent = on ? "On" : "Off";
}

function renderMute(): void {
  const b = $("mute-btn");
  b.setAttribute("aria-pressed", String(state.muted));
  b.innerHTML = icon(state.muted ? "speaker-x-mark" : "speaker-wave", 14);
  b.append(state.muted ? "Muted" : "Voice on");
}

// ---------- server messages ----------
function handle(msg: ServerMessage): void {
  // The agent's board document is that board's (its id), never a board made later under its name.
  if (msg.type === "editor_open" && isBoardPath(msg.path)) {
    docReplaced.delete(msg.path);
    docBoards.bind(msg.path, msg.boardId ?? BoardLive.listedId(msg.path, state.boards));
  }
  player.receive(msg);
  switch (msg.type) {
    case "hello":
      setBanner($("banner").dataset.sticky ?? "");
      state.status = msg.status;
      state.thinkingSince = performance.now();
      state.files = msg.files;
      state.recent = msg.recentFiles ?? [];
      state.work = msg.work;
      state.defaultModel = msg.defaultModel;
      if (!state.models.length) state.models = [{ id: msg.defaultModel, name: msg.defaultModel }];
      renderModels();
      picker.placeholder = `${msg.defaultWorkspace} (new folder)`;
      applySettings(msg.settings);
      player.seedBaselines(msg.baselines);
      transcriptEl.replaceChildren();
      msg.transcript.forEach(addTranscript);
      player.receive({ type: "status", status: msg.status });
      player.restoreLiveDoc(msg.liveDoc);
      if (msg.session) {
        state.sessionActive = true;
        state.sessionId = msg.session.id;
        state.title = msg.session.title;
        state.live = !msg.resumed;
        state.workspace = msg.session.workspace;
        if (location.pathname !== `/s/${msg.session.id}`) history.replaceState(null, "", `/s/${encodeURIComponent(msg.session.id)}`);
        setText($("workspace-path"), msg.session.branch ? `${msg.session.workspaceLabel} (branch ${msg.session.branch})` : msg.session.workspaceLabel);
        $("workspace-path").title = msg.session.workspace;
        $("start-screen").hidden = true;
        home.show(false);
        $("resumed-note").hidden = !msg.resumed;
        // A stored session reopens its files as tabs (the timeline itself starts empty).
        if (msg.resumed && !msg.liveDoc && !state.opened.length) {
          state.opened = resumedTabs(msg.files, msg.work.unfinished);
          for (const p of state.opened) send({ type: "open_file", path: p });
          state.viewPath = state.opened[0] ?? null;
        }
        askInput.focus();
      } else {
        // The sessions home (an unknown /s/<id> lands here too).
        state.sessionActive = false;
        state.sessionId = undefined;
        if (location.pathname !== "/") history.replaceState(null, "", "/");
        showLobby();
      }
      $("settings-agent").title = msg.agentLabel;
      updateTitle();
      break;
    case "agent":
      $("settings-agent").title = msg.agentLabel;
      break;
    case "sessions":
      state.sessions = msg.sessions;
      {
        const own = msg.sessions.find((x) => x.id === state.sessionId);
        if (own) state.live = own.status !== "ended";
      }
      home.update(msg.sessions);
      if (!state.sessionActive) showLobby();
      if (!$("menu").hidden) renderMenu();
      updateTitle();
      break;
    case "session_gone":
      location.assign("/");
      break;
    case "models":
      state.models = msg.models;
      state.defaultModel = msg.defaultModel;
      renderModels();
      break;
    case "status":
      // A new spell of thinking: its timer starts, its reasoning is new.
      if (msg.status === "idle") state.activity = null;
      if (msg.status === "thinking" && state.status !== "thinking") {
        state.thinkingSince = performance.now();
        state.reasoning = "";
      }
      state.status = msg.status;
      if (msg.status !== "idle") $("resumed-note").hidden = true;
      updateTitle();
      askInput.placeholder = msg.status === "waiting" ? "Answer the driver… (Enter sends, Shift+Enter new line)" : "Ask or instruct… (typing pauses the driver; Enter sends, Shift+Enter new line)";
      break;
    case "session_started":
      state.sessionActive = true;
      state.wantStart = false;
      state.sessionId = msg.session.id;
      state.title = msg.session.title;
      state.live = true;
      history.pushState(null, "", `/s/${encodeURIComponent(msg.session.id)}`);
      home.show(false);
      $("resumed-note").hidden = true;
      updateTitle();
      state.workspace = msg.session.workspace;
      state.opened = [];
      state.viewPath = null;
      setFollowFile(true);
      state.disk.clear();
      state.chips = [];
      state.pendingSel = null;
      state.lastAction = "";
      state.reasoning = "";
      state.activity = null;
      state.collapsed.clear();
      renderChips();
      player.reset();
      setText($("workspace-path"), msg.session.branch ? `${msg.session.workspaceLabel} (branch ${msg.session.branch})` : msg.session.workspaceLabel);
      $("workspace-path").title = msg.session.workspace;
      $<HTMLSelectElement>("model-select").value = msg.session.model;
      transcriptEl.replaceChildren();
      terminalEl.replaceChildren();
      $("tool-calls").innerHTML = '<span class="empty">The driver\'s tool calls show here.</span>';
      $("start-screen").hidden = true;
      askInput.focus();
      break;
    case "transcript":
      addTranscript(msg.entry);
      break;
    case "speak":
      if (state.muted || !speaker.supported) send({ type: "speech_done", id: msg.id });
      else speaker.speak(msg.id, msg.text);
      break;
    case "speech_stop":
      speaker.cancel();
      break;
    case "editor_saved":
      state.disk.set(msg.path, msg.content);
      break;
    case "files":
      state.files = msg.files;
      renderExplorer();
      // The workspace changed (a save, a command): read opened tabs again.
      for (const p of state.opened) if (p !== player.view().doc?.path) send({ type: "open_file", path: p });
      break;
    case "work_files":
      state.work = { editing: msg.editing, unfinished: msg.unfinished };
      break;
    case "recent_files":
      state.recent = msg.files;
      renderExplorer();
      break;
    case "boards":
      boardsChanged(msg.boards);
      break;
    case "board_exported":
      setBanner(msg.path ? `Exported board:${msg.board} to ${msg.path}` : `Not exported: ${msg.error ?? "unknown error"}`, true);
      break;
    case "board_render": {
      // What only a browser can render (Mermaid as elements, a PNG / SVG of a scene), for the server.
      const req = msg.kind === "mermaid" ? { kind: "mermaid" as const, source: msg.source ?? "" } : { kind: msg.kind, scene: msg.scene ?? "" };
      renderInPage(req).then(
        (data) => send({ type: "board_rendered", id: msg.id, ok: true, data }),
        (e: unknown) => send({ type: "board_rendered", id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) }),
      );
      break;
    }
    case "file_content":
      if (isBoardPath(msg.path)) {
        boardFetching.delete(msg.path);
        if (msg.content !== null) diskBoards.bind(msg.path, msg.boardId ?? BoardLive.listedId(msg.path, state.boards));
      }
      if (drive.loading.has(msg.path)) {
        drive.loading.delete(msg.path);
        if (msg.content === null) {
          setBanner(`Could not open ${msg.path}`, true);
          if (drive.path === msg.path) drive.path = null;
        } else if (!drive.drafts.has(msg.path)) {
          drive.drafts.load(msg.path, msg.content);
          rememberBoardId(msg.path, msg.boardId);
          if (drive.path === msg.path) focusEditor();
        }
        // What I drew or typed on the board that took the wheel: it's my first change at the wheel.
        replayPendingEdit(msg.path);
        break;
      }
      if (msg.content === null) setBanner(`Could not open ${msg.path}`, true);
      else state.disk.set(msg.path, msg.content);
      break;
    case "wheel":
      wheelChanged(msg.state, msg.mine, msg.lease);
      break;
    case "wheel_saved":
      state.disk.set(msg.path, msg.content);
      if (isBoardPath(msg.path)) diskBoards.bind(msg.path, msg.boardId ?? BoardLive.listedId(msg.path, state.boards));
      if (!drive.on && msg.rev !== undefined && ownEdits.drafts.ack(msg.rev, msg.content)) {
        ownSaveNow();
        ownBarrier.answered();
      }
      else if (!drive.on && msg.rev === undefined && ownEdits.drafts.has(msg.path) && ownEdits.drafts.settled()) ownEdits.drafts.clear();
      else wheelSaved(msg.rev, msg.content);
      break;
    case "wheel_error":
      if (!drive.on && ownSaveError(msg)) break;
      wheelError(msg);
      break;
    case "term_start":
      termAppend(`$ ${msg.command}\n`, "cmd");
      break;
    case "term_data":
      termAppend(msg.data);
      break;
    case "term_exit":
      termAppend(`[exit ${msg.code ?? "?"}${msg.timedOut ? ", timed out" : ""}${msg.killed ? ", killed" : ""}]\n`, msg.code === 0 ? "exit-ok" : "exit-bad");
      if (msg.changed?.length) termAppend(msg.shown ? `[changed ${msg.changed.join(", ")}]\n` : `[warning: the command changed ${msg.changed.join(", ")}]\n`, msg.shown ? "exit-ok" : "exit-bad");
      termAppend("\n");
      break;
    case "tool_step":
      if (msg.phase === "start") toolSteps.set(msg.id, { tool: msg.tool, args: msg.args });
      else {
        const st = toolSteps.get(msg.id);
        toolSteps.delete(msg.id);
        addToolCall(st?.tool ?? "tool", st?.args, msg.result);
      }
      break;
    case "tool_result":
      addToolCall(msg.tool, msg.target, msg.result);
      state.lastAction = lastActionLabel(msg.tool, msg.target, msg.result);
      break;
    case "settings":
      applySettings(msg.settings);
      break;
    case "reasoning":
      state.reasoning = msg.text;
      break;
    case "activity":
      state.activity = msg.text === null ? null : state.activity?.text === msg.text ? state.activity : { text: msg.text, since: performance.now() };
      break;
    case "error":
      setBanner(msg.message, true);
      if (onStartScreen()) {
        $("start-error").hidden = false;
        $("start-error").textContent = msg.message;
        $<HTMLButtonElement>("start-btn").disabled = false;
      }
      break;
  }
  scheduleRender();
}

// ---------- controls ----------
function wireControls(): void {
  wireBoards();
  $("pp-slower").innerHTML = icon("minus", 13);
  $("pp-faster").innerHTML = icon("plus", 13);
  $("pp-restart").innerHTML = icon("arrow-uturn-left", 15);
  $("pp-next").innerHTML = icon("forward", 15);
  $("pp-play").onclick = () => player.playPause();
  $("pp-slower").onclick = () => player.slower();
  $("pp-faster").onclick = () => player.faster();
  $("pp-restart").onclick = () => player.restartEdit();
  $("pp-next").onclick = () => player.nextEdit();
  $("behind-chip").onclick = () => player.goLive();
  $("timeline").addEventListener("click", (e) => {
    const r = $("timeline").getBoundingClientRect();
    const live = player.view().live;
    if (r.width > 0) player.seek(Math.round(((e.clientX - r.left) / r.width) * live));
  });

  $("follow-btn").innerHTML = icon("map-pin", 13);
  $("follow-btn").append("Follow file");
  $("follow-btn").onclick = () => {
    setFollowFile(!state.follow);
    if (state.follow) state.viewPath = null;
    scheduleRender();
  };
  $("follow-scroll-btn").innerHTML = icon("arrows-up-down", 13);
  $("follow-scroll-btn").append("Follow scroll");
  $("follow-scroll-btn").onclick = () => {
    setFollowScroll(!state.followScroll);
    // Back on: jump to where the driver is.
    if (state.followScroll) editor.revealDriver();
    scheduleRender();
  };
  // Scrolling by hand never turns Follow scroll off (only its button does): the driver's next move re-syncs.
  editor.onUserScroll = () => {
    const next = afterUserScroll({ followScroll: state.followScroll, paused: player.view().paused });
    if (next !== state.followScroll) {
      setFollowScroll(next);
      scheduleRender();
    }
  };
  $("wheel-btn").onclick = () => wheelAction();
  $("wheel-now-btn").onclick = () => send({ type: "wheel", action: "take_now" });
  $("wheel-back-btn").onclick = () => handBack();
  $("wheel-keep-btn").onclick = () => resolveProblem(true);
  $("wheel-disk-btn").onclick = () => resolveProblem(false);
  editor.onUserEdit = onDriverEdit;
  $("open-file-btn").innerHTML = icon("magnifying-glass", 13);
  $("open-file-btn").append(`Open file… ${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘P" : "Ctrl+P"}`);
  $("open-file-btn").onclick = () => openQuickOpen();
  $("sessions-btn").innerHTML = icon("queue-list", 13);
  $("sessions-btn").append("Sessions");
  $("sessions-btn").onclick = () => {
    const open = $("menu").hidden;
    if (open) renderMenu();
    $("menu").hidden = !open;
    $("sessions-btn").setAttribute("aria-expanded", String(open));
  };
  document.addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    if (!$("menu").hidden && !t.closest("#menu, #sessions-btn")) closeMenu();
  });
  $("fx-search").addEventListener("input", () => {
    fxSelected = 0;
    fxKey = "";
    renderExplorer();
  });
  $("fx-search").addEventListener("keydown", (e) => {
    const picks = fxRows().filter(fxPickable);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!$<HTMLInputElement>("fx-search").value.trim()) return;
      fxSelected = picks.length ? (fxSelected + (e.key === "ArrowDown" ? 1 : -1) + picks.length) % picks.length : 0;
      renderExplorer();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = picks[fxSelected];
      if (row) fxOpen(row);
    } else if (e.key === "Escape") {
      e.preventDefault();
      const search = e.target as HTMLInputElement;
      // Esc clears the search; with nothing to clear, back to the ask box.
      if (search.value) {
        search.value = "";
        fxKey = "";
        renderExplorer();
      } else askInput.focus({ preventScroll: true });
    }
  });

  // The change marks: view, baseline, next / previous.
  for (const b of document.querySelectorAll<HTMLButtonElement>("#change-bar .seg-btn")) {
    b.onclick = () => {
      state.changeView = readView(b.dataset.view ?? null);
      // This tab's own (remembered in this browser, not a global setting).
      localStorage.setItem(VIEW_KEY, state.changeView);
      renderChangeBar();
      scheduleRender();
    };
  }
  $<HTMLSelectElement>("chg-baseline").addEventListener("change", (e) => {
    state.baseline = readBaseline((e.target as HTMLSelectElement).value);
    localStorage.setItem(BASELINE_KEY, state.baseline);
    scheduleRender();
  });
  $("chg-prev").innerHTML = icon("arrow-up", 13);
  $("chg-next").innerHTML = icon("arrow-down", 13);
  $("chg-next").append("Next change");
  $("chg-prev").onclick = () => jumpChange(-1);
  $("chg-next").onclick = () => jumpChange(1);
  renderChangeBar();

  for (const b of document.querySelectorAll<HTMLButtonElement>(".rail-btn")) {
    const id = b.dataset.pane as PaneId;
    b.innerHTML = icon(PANE_ICONS[id], 18);
    b.onclick = () => openPane(togglePane(state.pane, id));
  }
  $("ac-icon").innerHTML = icon("hand-raised", 18);
  $("ac-copy").onclick = async () => {
    const text = $("ac-text").dataset.text ?? "";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // No clipboard API (or not allowed): select it, so ⌘C copies it.
      const r = document.createRange();
      r.selectNodeContents($("ac-text"));
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(r);
      document.execCommand("copy");
    }
    $("ac-copy").textContent = "Copied";
  };
  $("pp-normal").onclick = () => player.setSpeed(1);
  $("voice-off").innerHTML = icon("speaker-x-mark", 13);
  $("voice-off").append("Voice off · 1× only");
  $("sc-reset").onclick = () => {
    recording = null;
    setShortcuts({});
  };
  renderKeyTitles();

  $("speed").addEventListener("input", (e) => {
    const v = baseSpeed(Number((e.target as HTMLInputElement).value));
    setText($("speed-label"), `${v} chars/s`);
    send({ type: "settings", speed: v });
  });
  $("edit-pause").addEventListener("input", (e) => {
    const sec = Number((e.target as HTMLInputElement).value);
    setText($("edit-pause-label"), `${sec.toFixed(1)} s`);
    send({ type: "settings", editPauseMs: Math.round(sec * 1000) });
  });
  $("change-pause").addEventListener("input", (e) => {
    const sec = Number((e.target as HTMLInputElement).value);
    setText($("change-pause-label"), `${sec.toFixed(1)} s`);
    send({ type: "settings", changePauseMs: Math.round(sec * 1000) });
  });
  $("changes-group").onclick = () => {
    state.groupByFile = !state.groupByFile;
    localStorage.setItem(GROUP_KEY, String(state.groupByFile));
    lastChangesKey = "";
    scheduleRender();
  };
  $("cmd-timeout").addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const sec = Math.round(Math.max(MIN_COMMAND_TIMEOUT_SEC, Math.min(MAX_COMMAND_TIMEOUT_SEC, Number(input.value) || DEFAULT_COMMAND_TIMEOUT_SEC)));
    input.value = String(sec);
    send({ type: "settings", commandTimeoutSec: sec });
  });
  $("narrate-btn").onclick = () => {
    const on = $("narrate-btn").getAttribute("aria-pressed") !== "true";
    renderNarrate(on);
    send({ type: "settings", narrateFirst: on });
  };
  $("mute-btn").onclick = () => {
    state.muted = !state.muted;
    if (state.muted) speaker.cancel().forEach((id) => send({ type: "speech_done", id }));
    renderMute();
    send({ type: "settings", muted: state.muted });
  };
  $("rate").addEventListener("input", (e) => {
    speaker.rate = clampRate(Number((e.target as HTMLInputElement).value));
    setText($("rate-label"), `${speaker.rate.toFixed(2)}×`);
    pushSetting({ speechRate: speaker.rate });
  });
  $("model-select").addEventListener("change", () => {
    $<HTMLSelectElement>("start-model").value = $<HTMLSelectElement>("model-select").value;
    pushSetting({ model: $<HTMLSelectElement>("model-select").value });
    if (state.sessionActive) setBanner("The model applies to the next session (⋯ → New session).", true);
  });
  $("term-clear").onclick = () => terminalEl.replaceChildren();

  // The ask box is the control: the first keystroke pauses, clearing resumes, Enter sends and resumes.
  askInput.addEventListener("input", () => {
    growAsk();
    // At the wheel the box writes the hand-back note: typing pauses nothing.
    if (!drive.on) player.askInput(askInput.value);
  });
  askInput.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    if (drive.on) {
      // The note: Enter is a new line; ⌘/Ctrl+Enter hands back.
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        handBack();
      }
      return;
    }
    if (e.shiftKey) return;
    e.preventDefault();
    submitAsk();
  });
  $("ask-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (drive.on) handBack();
    else submitAsk();
  });
  editor.onSelect = onSelect;
  // The find bar closed: back to the ask box (at the wheel, the editor keeps it).
  editor.onFindClosed = () => (drive.on ? editor.focus() : askInput.focus({ preventScroll: true }));
  // Esc in the (read-only) editor gives the focus back to the ask box.
  editor.view.dom.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !drive.on && !editor.findOpen) askInput.focus({ preventScroll: true });
  });

  // The player's keys win over the ask box's word jumps (Option/Alt+arrows) while the app is focused.
  window.addEventListener(
    "keydown",
    (e) => {
      if (onStartScreen()) return;
      // Rebinding in the Shortcuts pane: this key press is the new combo.
      if (recording) return recordKey(e);
      // At the wheel, ⌘/Ctrl+Enter hands back from anywhere (the editor too).
      if (drive.on && e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        handBack();
        return;
      }
      const action = matchKey(e, currentKeymap());
      if (!action) return;
      // At the wheel the player's keys are the editor's (Option+arrows move by word there).
      if (action !== "swallow" && drive.on && actionSpec(action).playback) return;
      e.preventDefault();
      e.stopPropagation();
      if (action !== "swallow") runAction(action);
    },
    { capture: true },
  );

  // The ask box keeps focus: clicks elsewhere (the editor, the player) return it there.
  document.addEventListener("mouseup", (e) => {
    if (onStartScreen()) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, select, textarea, [data-keep-focus], .cm-search")) return;
    // At the wheel, the editor keeps the focus: that's where they type.
    // A Notes board keeps the focus too: typing on it (the agent working) takes the wheel.
    if ((drive.on || editor.editable || boardOf(shown().path)?.type === "notes") && t.closest("#editor")) return;
    askInput.focus({ preventScroll: true });
  });

  $("start-back").onclick = () => {
    state.wantStart = false;
    $("start-screen").hidden = true;
    if (!state.sessionActive) showLobby();
  };
  $("resumed-note").onclick = () => {
    $("resumed-note").hidden = true;
    openPane("chat");
  };
  for (const ev of ["focus", "blur"]) window.addEventListener(ev, updateAudible);
  document.addEventListener("visibilitychange", updateAudible);
  // Back / forward between the home and a session: load that page.
  window.addEventListener("popstate", () => location.reload());

  $("task").addEventListener("input", () => picker.taskChanged());
  $("start-btn").onclick = async () => {
    const task = $<HTMLTextAreaElement>("task").value.trim();
    if (!task) {
      $("start-error").hidden = false;
      $("start-error").textContent = "Tell me what to build first.";
      return;
    }
    $("start-error").hidden = true;
    $<HTMLButtonElement>("start-btn").disabled = true;
    let model = $<HTMLSelectElement>("start-model").value || undefined;
    // First run: the detected (or pre-selected) agent becomes the choice (the server switches before the session starts).
    await startAgent.whenLoaded();
    if (startAgent.pendingFirstRun) {
      if (!(await startAgent.save())) {
        $<HTMLButtonElement>("start-btn").disabled = false;
        $("start-error").hidden = false;
        $("start-error").textContent = "Choose an agent first (see above).";
        return;
      }
      // The model list still shows the previous backend's models: use the new one's default.
      model = startAgent.currentModel || undefined;
    }
    send({ type: "start", task, ...picker.value(), model });
  };

  // Layout: an open pane overlays the editor in a narrow window; the caret stays above the subtitles.
  new ResizeObserver((entries) => {
    const w = entries[0]?.contentRect.width ?? 0;
    $("main").dataset.narrow = String(isNarrow(w));
  }).observe($("main"));
  new ResizeObserver((entries) => {
    const h = entries[0]?.contentRect.height ?? 0;
    editor.obscuredBottom = h > 0 ? Math.ceil(h) + 14 : 0;
    $("editor-area").style.setProperty("--sub-h", `${editor.obscuredBottom}px`);
  }).observe($("subtitles"));
}

/** Follow file and Follow scroll are this tab's own (remembered in this browser, not global settings). */
function setFollowFile(on: boolean): void {
  state.follow = on;
  localStorage.setItem(FOLLOW_FILE_KEY, String(on));
}

function setFollowScroll(on: boolean): void {
  state.followScroll = on;
  localStorage.setItem(FOLLOW_SCROLL_KEY, String(on));
}

/** The settings are global (every session and tab): a change here goes to the server, which tells every tab. */
let applyingRemote = false;
function pushSetting(change: Partial<Settings>): void {
  if (!applyingRemote) send({ type: "settings", ...change });
}

function renderChangeBar(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>("#change-bar .seg-btn")) b.setAttribute("aria-pressed", String(b.dataset.view === state.changeView));
  $<HTMLSelectElement>("chg-baseline").value = state.baseline;
}

/** The voices to offer: English ones without the novelty voices, Premium → Enhanced → others. */
function voiceList(): SpeechSynthesisVoice[] {
  const english = filterEnglishVoices(speaker.voices());
  return sortVoices(english.length ? english : speaker.voices());
}

function chooseVoice(v: SpeechSynthesisVoice | undefined): void {
  speaker.setVoiceKey(v ? v.voiceURI || v.name : null);
  if (v) localStorage.setItem(VOICE_KEY, v.voiceURI || v.name);
  if (v) pushSetting({ voice: v.voiceURI || v.name });
  $<HTMLSelectElement>("voice-select").value = v ? v.voiceURI || v.name : "";
  if (($("voice-lab") as HTMLDetailsElement).open) renderVoiceLab();
}

function wireVoices(): void {
  const sel = $<HTMLSelectElement>("voice-select");
  // The chosen voice speaks from the first sentence, even before the browser lists its voices.
  speaker.setVoiceKey(readStored(localStorage, VOICE_KEY));
  const fill = () => {
    const list = voiceList();
    if (!list.length) return;
    sel.replaceChildren(
      ...list.map((v) => {
        const o = document.createElement("option");
        o.value = v.voiceURI || v.name;
        o.textContent = voiceLabel(v);
        return o;
      }),
    );
    const chosen = findVoice(list, speaker.voice ? speaker.voice.voiceURI || speaker.voice.name : readStored(localStorage, VOICE_KEY)) ?? pickDefaultVoice(list);
    if (chosen) {
      sel.value = chosen.voiceURI || chosen.name;
      speaker.setVoiceKey(chosen.voiceURI || chosen.name);
    }
    if (($("voice-lab") as HTMLDetailsElement).open) renderVoiceLab();
  };
  fill();
  if (speaker.supported) window.speechSynthesis.addEventListener?.("voiceschanged", fill);
  sel.addEventListener("change", () => chooseVoice(findVoice(voiceList(), sel.value)));

  // The voice lab: the same sentence in each voice.
  $("voice-lab").addEventListener("toggle", () => ($("voice-lab") as HTMLDetailsElement).open && renderVoiceLab());
  $("lab-rate").addEventListener("input", () => setText($("lab-rate-label"), Number($<HTMLInputElement>("lab-rate").value).toFixed(2)));
  $("lab-stop").onclick = () => stopSample();
}

/** The voice lab: its samples hold the driver (its own hold) until they end. */
const lab = new VoiceLab<SpeechSynthesisVoice>({
  supported: speaker.supported,
  speak: (text, voice, rate, onEnd) => speaker.sample(text, voice, rate, onEnd),
  cancel: () => speaker.stopSample(),
  hold: (on) => player.labHold(on),
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (t) => window.clearTimeout(t as number),
});
function stopSample(): void {
  lab.stop();
}

function renderVoiceLab(): void {
  const list = voiceList();
  const current = speaker.voice ? speaker.voice.voiceURI || speaker.voice.name : "";
  if (!list.length) {
    $("lab-list").innerHTML = `<div class="empty">${speaker.supported ? "No voices reported yet. Try reloading." : "This browser has no speech synthesis."}</div>`;
    return;
  }
  $("lab-list").replaceChildren(
    ...list.map((v) => {
      const row = document.createElement("div");
      const key = v.voiceURI || v.name;
      row.className = `lab-voice${key === current ? " chosen" : ""}`;
      row.dataset.voice = key;
      const name = document.createElement("span");
      name.className = "lab-name";
      name.textContent = v.name.replace(/\s*\((premium|enhanced)\)\s*/i, " ").trim();
      const q = voiceQuality(v);
      if (q !== "standard") {
        const badge = document.createElement("span");
        badge.className = "badge-q";
        badge.textContent = q === "premium" ? "Premium" : "Enhanced";
        name.append(" ", badge);
      }
      const lang = document.createElement("span");
      lang.className = "lab-lang";
      lang.textContent = `${v.lang}${v.localService ? "" : " · online"}`;
      const play = document.createElement("button");
      play.type = "button";
      play.className = "chip-btn lab-play";
      play.textContent = "Play";
      play.onclick = () => lab.play($<HTMLTextAreaElement>("lab-text").value, v, Number($<HTMLInputElement>("lab-rate").value));
      const use = document.createElement("button");
      use.type = "button";
      use.className = "chip-btn lab-use";
      use.textContent = key === current ? "In use" : "Use";
      use.disabled = key === current;
      use.onclick = () => chooseVoice(v);
      row.append(name, lang, play, use);
      return row;
    }),
  );
}

function checkSupport(): void {
  if (!speaker.supported) {
    const text = "This browser doesn't support speech synthesis: the driver's words show as subtitles only. Typing works as usual.";
    $("banner").dataset.sticky = text;
    setBanner(text);
    state.muted = true;
  }
}

state.audible = audibleNow({ visibility: document.visibilityState, focused: document.hasFocus() });

// Test/automation hooks.
(window as unknown as { __kaksin: unknown }).__kaksin = {
  editorText: () => editor.text,
  editorPath: () => editor.path,
  status: () => state.status,
  view: () => player.view(),
  chips: () => state.chips,
  sketchElements: () => sketchView.elements(),
  sketchLoaded: () => sketchView.loaded,
  sketchViewport: () => sketchView.viewport(),
  sketchOutline: () => {
    const r = sketchView.outlineBox();
    return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
  },
  changes: () => state.hunks,
  speed: () => player.speed,
};

wireControls();
wireVoices();
checkSupport();
renderMenu();
renderChips();
openPane(state.pane);
void startAgent.load();
void settingsAgent.load();
render();
setInterval(scheduleRender, 250);
connect();
