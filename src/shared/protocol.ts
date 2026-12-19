/** Wire protocol between the Kaksin server and the browser UI (JSON over WebSocket). */

import type { AgentKind } from "./agents";
import type { SessionSummary } from "./sessions";
import type { PreviewLine } from "./editScript";
import type { WheelState } from "./wheel";
import { sanitizeOverrides, type Overrides } from "./keymap";
import type { BoardMeta, BoardType } from "./boards";

export type AgentStatus = "idle" | "thinking" | "speaking" | "typing" | "running" | "waiting";

/** Typing speed in characters per second (what 1× means); 0 means "instant" (tests only). */
export type Speed = number;

export interface Settings {
  speed: Speed;
  muted: boolean;
  /** The player's speed (0.5–4): live typing and pauses scale with it; the voice speaks only at 1×. Default 1. */
  rate?: number;
  /**
   * "Pause between edits" (ms, 0–10000): a later edit lingers on the previous one for half (the
   * file-switch interstitial then), then its card counts down the other half; the first edit's card
   * has the whole pause. Default 0 when absent (tests); new sessions get {@link DEFAULT_EDIT_PAUSE_MS}.
   */
  editPauseMs?: number;
  /** "Pause between changes" (ms, 0–10000): within one edit, the linger on a finished change before moving to the next. Default 0 when absent (tests); new sessions get {@link DEFAULT_CHANGE_PAUSE_MS}. */
  changePauseMs?: number;
  /** "Narrate before typing": the explanation is spoken in full before the edit types. Default false when absent; new sessions get true. */
  narrateFirst?: boolean;
  // The rest of the Settings panel, global like the rest; the page applies them. Follow file,
  // Follow scroll, the open pane and the change marks' view and baseline aren't settings: they're
  // each tab's own. The player's speed (`rate`) is each session's own (see Room).
  /** The chosen voice's key (voiceURI or name). */
  voice?: string;
  /** The voice's speech rate (0.7–1.6). */
  speechRate?: number;
  /** The model new sessions start with. */
  model?: string;
  /** The keyboard shortcuts: overrides of the defaults only ({action: combo | null (unbound)}; see keymap.ts). */
  shortcuts?: Overrides;
  /** "Command time limit" (s, 10–1800): run_command's timeout. Default {@link DEFAULT_COMMAND_TIMEOUT_SEC}. */
  commandTimeoutSec?: number;
  /** The last workspaces sessions ran in, most recent first (at most {@link MAX_RECENT_WORKSPACES}). */
  recentWorkspaces?: string[];
}

export const MAX_RECENT_WORKSPACES = 8;
export const DEFAULT_COMMAND_TIMEOUT_SEC = 120;
export const MIN_COMMAND_TIMEOUT_SEC = 10;
export const MAX_COMMAND_TIMEOUT_SEC = 1800;

/** One of the agent's edits, announced before it types (the chapter card and the timeline's chapters). */
export interface EditCard {
  path: string;
  /** The model's short title, or the explanation's first sentence. */
  title: string;
  /** The title came from the model's `title` parameter. */
  titled: boolean;
  /** The first sentence of the explanation (the file-switch interstitial's "why"). */
  why: string;
  /** Sketch boards: "draw" (elements added), "change" (moved, resized, relabelled, restyled), "erase" (elements removed). */
  op: "create" | "overwrite" | "append" | "replace" | "delete" | "draw" | "change" | "erase";
  /** The 1-based lines it changes in the file as it is now (0 for a new file). */
  fromLine: number;
  toLine: number;
  /** The span it changes, as offsets in the opened content (null: a new file). */
  target: { from: number; to: number } | null;
  /** Lines added / removed (git-style). */
  added: number;
  removed: number;
  /** A few lines of its diff. */
  preview: PreviewLine[];
  /** Characters it types and erases, against a full erase-and-retype (`fullChars`). */
  typeChars: number;
  eraseChars: number;
  fullChars: number;
}

export type TranscriptRole = "agent" | "navigator" | "tool" | "system" | "interrupt" | "note" | "warning";

export interface TranscriptEntry {
  id: number;
  role: TranscriptRole;
  text: string;
  ts: number;
}

export interface ModelInfo {
  id: string;
  name: string;
}

export interface SessionInfo {
  /** The stored session's id (its page is /s/<id>). */
  id: string;
  title: string;
  workspace: string;
  /** The workspace for display: under the home folder as ~/… */
  workspaceLabel: string;
  /** The git worktree's branch, when the session runs in a new worktree. */
  branch?: string;
  model: string;
  task: string;
  agentKind: AgentKind;
}

export type ClientMessage =
  /** `workspace`: a folder (empty: a new one under the default root); with `worktree`, the repository a new git worktree is made from (the session runs there). */
  | { type: "start"; task: string; workspace?: string; model?: string; worktree?: { branch: string; base: string; path: string } }
  /**
   * The navigator's words. `message` is what the driver receives (the words plus a
   * `[Navigator context]` block: what they were viewing while rewound, their selections);
   * `label` is how the transcript shows it. Both default to `text`.
   */
  | { type: "utterance"; text: string; message?: string; label?: string }
  | { type: "speech_started"; id: string }
  | { type: "speech_done"; id: string }
  /** A change to the global settings (every session and tab gets it). */
  | ({ type: "settings" } & Partial<Settings>)
  /**
   * This client is paused or behind live (true) or playing at the live edge (false).
   * The server's gate is held while any connected client holds. With `rewind`, the
   * client wants to go behind: the server answers `rewind_ready` with that id once no
   * save or command is in flight (`rewind_pending` first, if one is).
   */
  | { type: "hold"; hold: boolean; rewind?: number }
  | { type: "open_file"; path: string }
  /** I opened a file (the quick switcher, at the wheel): it goes to the front of the session's recent files. */
  | { type: "recent_file"; path: string }
  /**
   * Whether this tab may speak: only a focused, visible tab does; the others show
   * subtitles only (so two sessions never talk over each other).
   */
  | { type: "audible"; audible: boolean }
  /**
   * Take the wheel (the agent finishes its step first), take it now (its step ends early),
   * or hand back (with a note for the agent).
   */
  | { type: "wheel"; action: "take" | "take_now" | "handback"; note?: string }
  /**
   * The navigator's edit, saved while they drive: written only if the file is still `expected`
   * (null: it must not exist). `rev` is echoed in the answer (`wheel_saved` / `wheel_error`).
   */
  | { type: "wheel_save"; path: string; content: string; expected: string | null; rev?: number; boardId?: string }
  /** Design boards (this workspace's): create, rename, delete. */
  | { type: "board_create"; name: string; boardType: BoardType }
  | { type: "board_rename"; name: string; to: string }
  | { type: "board_delete"; name: string }
  /**
   * My own edit to a board while the agent is idle (no wheel needed): written if the board is
   * still `expected`; answered like a wheel save (`wheel_saved` / `wheel_error` with `rev`).
   */
  | { type: "board_save"; path: string; content: string; expected: string | null; rev?: number; boardId?: string }
  /** Export a board into the workspace (`data`: an SVG / PNG (base64) this page rendered). */
  | { type: "board_export"; board: string; format: "md" | "excalidraw" | "svg" | "png"; folder?: string; data?: string; /** The board meant (not one that replaced it). */ boardId?: string; /** What it was when exported (the picture's source): refused if the board isn't that any more. */ content?: string }
  /** The answer to `board_render`: the rendering (elements JSON, PNG base64 or SVG) or why it failed. */
  | { type: "board_rendered"; id: string; ok: boolean; data?: string; error?: string };

export interface WorkFiles {
  editing: string | null;
  unfinished: string[];
}

export type ServerMessage =
  | {
      type: "hello";
      status: AgentStatus;
      settings: Settings;
      session: SessionInfo | null;
      transcript: TranscriptEntry[];
      files: string[];
      /** Files the driver is working on (see `work_files`), and the live content of the one being typed. */
      work: WorkFiles;
      liveDoc: { path: string; content: string } | null;
      defaultWorkspace: string;
      defaultModel: string;
      agentKind: AgentKind;
      /** e.g. "Claude Agent SDK · Anthropic API". */
      agentLabel: string;
      paused: boolean;
      /** A stored session opened again: its backend isn't live yet (it resumes when the navigator speaks). */
      resumed: boolean;
      /** Each file the driver edited this session, as it was before its first edit (null: it did not exist). */
      baselines?: Record<string, string | null>;
      /** The session's recent files (opened by me or worked on by the agent), newest first. */
      recentFiles?: string[];
    }
  /** The server asks a page to render what only a browser can: Mermaid as Excalidraw elements, a scene as PNG or SVG. */
  | { type: "board_render"; id: string; kind: "mermaid" | "png" | "svg"; source?: string; scene?: string }
  /** My export was written (`path`), or not (`error`). */
  | { type: "board_exported"; board: string; path?: string; error?: string }
  /** This workspace's design boards (sent on attach and whenever they change). */
  | { type: "boards"; boards: BoardMeta[] }
  /** The session's recent files changed. */
  | { type: "recent_files"; files: string[] }
  /** The stored sessions, newest activity first (the sessions home and the switcher). */
  | { type: "sessions"; sessions: SessionSummary[] }
  /** This tab's session was deleted (from another tab). */
  | { type: "session_gone"; id: string }
  /** The navigator switched the driver's SDK or provider (used from the next session on). */
  | { type: "agent"; agentKind: AgentKind; agentLabel: string }
  | { type: "models"; models: ModelInfo[]; defaultModel: string }
  | { type: "status"; status: AgentStatus }
  | { type: "session_started"; session: SessionInfo }
  | { type: "transcript"; entry: TranscriptEntry }
  | { type: "speak"; id: string; text: string }
  | { type: "speech_stop" }
  /** An edit starts: `content` is what it types over; `original` the file before it (null: it did not exist). */
  | { type: "editor_open"; path: string; content: string; original?: string | null; boardType?: BoardType; /** A board's immutable id (whose content it is). */ boardId?: string }
  | { type: "editor_insert"; path: string; at: number; text: string }
  | { type: "editor_delete"; path: string; from: number; to: number }
  | { type: "editor_highlight"; path: string; from: number; to: number }
  | { type: "editor_rollback"; path: string; content: string }
  /** The next edit is in another file: a short interstitial ("→ b.js · new file") before its card. */
  | { type: "file_switch"; from: string; to: string; newFile: boolean; why: string }
  /** An edit's chapter card: it shows (and the editor moves to its target) before anything is typed. */
  | { type: "edit_card"; card: EditCard }
  /** The pause before typing starts: the card's countdown ring runs for `ms`. */
  | { type: "edit_countdown"; ms: number }
  /** Typing starts: the card goes away. */
  | { type: "edit_go" }
  /**
   * Who drives: the agent, a handover pending (after its step, or until the agent's last effects
   * settle), or the navigator; `mine`: this socket holds the wheel. Only the driving socket gets
   * `lease`: the per-drive credential a reload presents (`/ws?lease=`) to keep driving.
   */
  | { type: "wheel"; state: WheelState; mine: boolean; lease?: string }
  /** The navigator saved a file while driving; `original` is the file before they first saved it this time (null: created); `rev` the save's. */
  | { type: "wheel_saved"; path: string; content: string; original: string | null; created: boolean; drive: number; rev?: number; boardType?: BoardType; boardId?: string }
  /**
   * A navigator's save (or hand back) was refused: outside the workspace, not the driver, a failed
   * write, or the file changed on disk (`conflict`, `disk`: what's there now). `handback`: the hand
   * back was refused (a save failed); the navigator keeps the wheel.
   */
  | { type: "wheel_error"; path: string; message: string; disk?: string | null; rev?: number; conflict?: boolean; handback?: boolean; busy?: boolean }
  /**
   * One of the backend's own tools (web, MCP, a sub-agent) — a timeline step: its start (name,
   * the card's label, its arguments, capped) and its end (the result, capped).
   */
  | { type: "tool_step"; id: string; phase: "start"; tool: string; label: string; args: string }
  | { type: "tool_step"; id: string; phase: "end"; result: string }
  /** What the agent waits on in a tool call with nothing typed or spoken ("Running `node --test`…", "Reading a.js…"); null: nothing. */
  | { type: "activity"; text: string | null }
  /** The latest line of the model's reasoning summary (backends that stream one), shown on the thinking card. */
  | { type: "reasoning"; text: string }
  | { type: "editor_saved"; path: string; content: string }
  /** show_file: the navigator is shown lines `fromLine`–`toLine` (1-based) of `path`, outlined, until the next editor step, edit, command, tool step or question. */
  | { type: "editor_show"; path: string; fromLine: number; toLine: number }
  /** A Sketch board's scene as drawing goes (an element popped in, moved, removed); `focus`: what the view follows. */
  | { type: "editor_scene"; path: string; content: string; focus?: string[] }
  /** A label being typed on a Sketch board: element `id`'s text now. */
  | { type: "editor_label"; path: string; id: string; text: string }
  /** show_board: elements (or a region) of a Sketch board pointed at — the view glides there and outlines them, like show_file. */
  | { type: "board_show"; path: string; ids?: string[]; region?: { x: number; y: number; width: number; height: number } }
  /** delete_file removed it: from here on the file is gone. */
  | { type: "editor_removed"; path: string }
  | { type: "files"; files: string[] }
  /** Files mid-work: the one being typed right now (may not exist on disk yet), and files an interruption left partly edited. */
  | ({ type: "work_files" } & WorkFiles)
  | { type: "file_content"; path: string; content: string | null; /** A board's: whose content it is (its immutable id). */ boardId?: string }
  | { type: "term_start"; id: string; command: string }
  | { type: "term_data"; id: string; data: string }
  /** `changed`: workspace files the command changed (`shown`: each is a step on the timeline). */
  /** `shown`: the backend's own shell — the files it changed are each a step of their own (not a warning). */
  | { type: "term_exit"; id: string; code: number | null; timedOut: boolean; killed: boolean; changed?: string[]; shown?: boolean }
  /** A spoken sentence starts / ends (subtitles, timeline beats); sent even when muted. */
  | { type: "sentence_start"; text: string }
  | { type: "sentence_end" }
  | { type: "settings"; settings: Settings }
  /** The driver is held (some navigator is paused or behind live). */
  | { type: "paused"; paused: boolean }
  /** A rewind waits for a save or a command in flight. */
  | { type: "rewind_pending"; id: number; kind: "write" | "command" }
  /** Nothing is in flight and the gate is held: the client may go behind. */
  | { type: "rewind_ready"; id: number }
  | { type: "waiting_for_navigator"; question: string }
  /** Result returned to the driver for each of its tool calls (diagnostics / smoke tests). */
  | { type: "tool_result"; tool: string; target?: string; result: string }
  | { type: "error"; message: string };

export const DEFAULT_SPEED: Speed = 18;
export const MIN_SPEED: Speed = 5;
export const MAX_SPEED: Speed = 80;
export const DEFAULT_EDIT_PAUSE_MS = 1200;
export const DEFAULT_CHANGE_PAUSE_MS = 800;
/** Both pauses (between edits, between changes) go up to this. */
export const MAX_EDIT_PAUSE_MS = 10000;
/** The player's speeds; the voice speaks only at 1× ({@link voiceAt}), every other speed is subtitles only. */
export const PLAY_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16] as const;

/** The voice speaks at this player speed: only at exactly 1× (anything else: subtitles only, silent timing). */
export function voiceAt(speed: number): boolean {
  return speed === 1;
}

/** A settings message applied to `settings` (values out of range are clamped, unknown ones ignored). */
export function applySettings(settings: Settings, msg: Partial<Record<keyof Settings, unknown>>): void {
  const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const text = (v: unknown, max = 300): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
  if (text(msg.voice)) settings.voice = msg.voice;
  if (num(msg.speechRate)) settings.speechRate = Math.round(Math.max(0.7, Math.min(1.6, msg.speechRate)) * 100) / 100;
  if (text(msg.model, 200)) settings.model = msg.model;
  if (msg.shortcuts !== undefined) settings.shortcuts = sanitizeOverrides(msg.shortcuts);
  if (Array.isArray(msg.recentWorkspaces)) {
    const abs = (v: unknown): v is string => typeof v === "string" && v.length <= 1000 && (v.startsWith("/") || /^[A-Za-z]:[\\/]/.test(v));
    settings.recentWorkspaces = [...new Set(msg.recentWorkspaces.filter(abs))].slice(0, MAX_RECENT_WORKSPACES);
  }
  if (num(msg.speed)) settings.speed = Math.max(0, Math.min(1000, msg.speed));
  if (typeof msg.muted === "boolean") settings.muted = msg.muted;
  if (num(msg.rate)) settings.rate = Math.max(PLAY_SPEEDS[0], Math.min(PLAY_SPEEDS[PLAY_SPEEDS.length - 1]!, msg.rate));
  if (num(msg.editPauseMs)) settings.editPauseMs = Math.round(Math.max(0, Math.min(MAX_EDIT_PAUSE_MS, msg.editPauseMs)));
  if (num(msg.changePauseMs)) settings.changePauseMs = Math.round(Math.max(0, Math.min(MAX_EDIT_PAUSE_MS, msg.changePauseMs)));
  if (typeof msg.narrateFirst === "boolean") settings.narrateFirst = msg.narrateFirst;
  if (num(msg.commandTimeoutSec)) settings.commandTimeoutSec = Math.round(Math.max(MIN_COMMAND_TIMEOUT_SEC, Math.min(MAX_COMMAND_TIMEOUT_SEC, msg.commandTimeoutSec)));
}

/** What a new session starts with. */
export function defaultSettings(): Settings {
  return { speed: DEFAULT_SPEED, muted: false, rate: 1, editPauseMs: DEFAULT_EDIT_PAUSE_MS, changePauseMs: DEFAULT_CHANGE_PAUSE_MS, narrateFirst: true, commandTimeoutSec: DEFAULT_COMMAND_TIMEOUT_SEC };
}
