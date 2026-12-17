/** Stored pairing sessions: what the sessions home and the switcher show (shared by the server and the browser). */

import type { AgentStatus } from "./protocol";

/** A session as listed: Running (the driver is working), Waiting for you (it asked), Idle (its backend is live), Ended (no live backend: resuming re-creates it). */
export type ListStatus = "running" | "waiting" | "idle" | "ended";

export interface SessionSummary {
  id: string;
  title: string;
  workspace: string;
  /** The workspace for display (~/…). */
  workspaceLabel: string;
  /** The git worktree's branch, when the session runs in one. */
  branch?: string;
  /** e.g. "LLM API · Ollama". */
  agentLabel: string;
  model: string;
  status: ListStatus;
  createdAt: number;
  /** Last activity. */
  updatedAt: number;
}

export const LIST_STATUS_LABELS: Record<ListStatus, string> = {
  running: "Running",
  waiting: "Waiting for you",
  idle: "Idle",
  ended: "Ended",
};

/** The list status of a session whose driver reports `status` (`live`: its backend exists). */
export function listStatus(status: AgentStatus, live: boolean): ListStatus {
  if (!live) return "ended";
  if (status === "waiting") return "waiting";
  return status === "idle" ? "idle" : "running";
}

/** A session's default title: the task's first line, shortened at a word boundary. */
export function titleFromTask(task: string, max = 60): string {
  const line = task.trim().split("\n")[0]!.trim().replace(/\s+/g, " ");
  if (line.length <= max) return line || "Untitled session";
  const cut = line.slice(0, max - 1);
  // Cut at the last whole word (the cut may already end on one).
  const space = line[max - 1] === " " ? cut.length : cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:-]+$/, "")}…`;
}

/** A clean title from what the navigator typed (empty: keep the old one). */
export function cleanTitle(input: unknown, max = 120): string | undefined {
  if (typeof input !== "string") return undefined;
  const t = input.trim().replace(/\s+/g, " ");
  return t ? t.slice(0, max) : undefined;
}

/** Session ids are url-safe: letters, digits and dashes. */
export function isSessionId(v: unknown): v is string {
  return typeof v === "string" && /^[a-z0-9][a-z0-9-]{3,63}$/i.test(v);
}

/** The session a page path points at (/s/<id>), if any. */
export function sessionIdFromPath(pathname: string): string | undefined {
  const m = /^\/s\/([^/]+)\/?$/.exec(pathname);
  const id = m ? decodeURIComponent(m[1]!) : undefined;
  return isSessionId(id) ? id : undefined;
}
