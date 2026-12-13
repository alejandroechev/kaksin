/** Wire protocol between the PairPilot server and the browser UI (JSON over WebSocket). */

import type { AgentKind } from "./agents";
import type { SessionSummary } from "./sessions";

export type AgentStatus = "idle" | "thinking" | "speaking" | "typing" | "running" | "waiting";

/** Typing speed in characters per second (what 1× means); 0 means "instant" (tests only). */
export type Speed = number;

export interface Settings {
  speed: Speed;
  muted: boolean;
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
  model: string;
  task: string;
  agentKind: AgentKind;
}

export type ClientMessage =
  | { type: "start"; task: string; workspace?: string; model?: string }
  /**
   * The navigator's words. `message` is what the driver receives (the words plus a
   * `[Navigator context]` block: what they were viewing while rewound, their selections);
   * `label` is how the transcript shows it. Both default to `text`.
   */
  | { type: "utterance"; text: string; via: "voice" | "text"; message?: string; label?: string }
  | { type: "speech_started"; id: string }
  | { type: "speech_done"; id: string }
  | { type: "settings"; speed?: Speed; muted?: boolean }
  /**
   * This client is paused or behind live (true) or playing at the live edge (false).
   * The server's gate is held while any connected client holds. With `rewind`, the
   * client wants to go behind: the server answers `rewind_ready` with that id once no
   * save or command is in flight (`rewind_pending` first, if one is).
   */
  | { type: "hold"; hold: boolean; rewind?: number }
  | { type: "open_file"; path: string }
  /**
   * Whether this tab may speak: only a focused, visible tab does; the others show
   * subtitles only (so two sessions never talk over each other).
   */
  | { type: "audible"; audible: boolean };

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
    }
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
  | { type: "editor_open"; path: string; content: string; original?: string | null }
  | { type: "editor_insert"; path: string; at: number; text: string }
  | { type: "editor_delete"; path: string; from: number; to: number }
  | { type: "editor_highlight"; path: string; from: number; to: number }
  | { type: "editor_rollback"; path: string; content: string }
  | { type: "editor_saved"; path: string; content: string }
  | { type: "files"; files: string[] }
  /** Files mid-work: the one being typed right now (may not exist on disk yet), and files an interruption left partly edited. */
  | ({ type: "work_files" } & WorkFiles)
  | { type: "file_content"; path: string; content: string | null }
  | { type: "term_start"; id: string; command: string }
  | { type: "term_data"; id: string; data: string }
  /** `changed`: workspace files the command changed anyway (it should never). */
  | { type: "term_exit"; id: string; code: number | null; timedOut: boolean; killed: boolean; changed?: string[] }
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
