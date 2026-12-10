/** Wire protocol between the PairPilot server and the browser UI (JSON over WebSocket). */

export type AgentStatus = "idle" | "thinking" | "speaking" | "typing" | "running" | "waiting";

/** Typing speed in characters per second; 0 means "instant". */
export type Speed = number;

export interface Settings {
  speed: Speed;
  muted: boolean;
}

export type TranscriptRole = "agent" | "navigator" | "tool" | "system" | "interrupt" | "note";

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
  workspace: string;
  model: string;
  task: string;
  agentKind: "copilot" | "fake";
}

export type ClientMessage =
  | { type: "start"; task: string; workspace?: string; model?: string }
  | { type: "utterance"; text: string; via: "voice" | "text" }
  | { type: "speech_started"; id: string }
  | { type: "speech_done"; id: string }
  | { type: "settings"; speed?: Speed; muted?: boolean }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "stop" }
  | { type: "open_file"; path: string };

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
      agentKind: "copilot" | "fake";
      paused: boolean;
    }
  | { type: "models"; models: ModelInfo[]; defaultModel: string }
  | { type: "status"; status: AgentStatus }
  | { type: "session_started"; session: SessionInfo }
  | { type: "transcript"; entry: TranscriptEntry }
  | { type: "speak"; id: string; text: string }
  | { type: "speech_stop" }
  | { type: "editor_open"; path: string; content: string }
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
  | { type: "term_exit"; id: string; code: number | null; timedOut: boolean; killed: boolean }
  | { type: "settings"; settings: Settings }
  | { type: "paused"; paused: boolean }
  | { type: "waiting_for_navigator"; question: string }
  /** Result returned to the driver for each of its tool calls (diagnostics / smoke tests). */
  | { type: "tool_result"; tool: string; target?: string; result: string }
  | { type: "error"; message: string };

export const DEFAULT_SPEED: Speed = 18;
export const MIN_SPEED: Speed = 5;
export const MAX_SPEED: Speed = 80;
