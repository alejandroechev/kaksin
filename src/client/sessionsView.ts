import { LIST_STATUS_LABELS, type ListStatus, type SessionSummary } from "../shared/sessions";

/** Above this many sessions, the home shows a search box. */
export const SEARCH_THRESHOLD = 8;

/** What the page shows first: a session (/s/<id>), the sessions home (when there are any), or the start screen. */
export function firstScreen(sessions: readonly SessionSummary[], pathSession: string | undefined): "session" | "home" | "start" {
  if (pathSession) return "session";
  return sessions.length ? "home" : "start";
}

/** Sessions matching every word of `query` (title, workspace, worktree branch, backend or model). */
export function filterSessions(sessions: readonly SessionSummary[], query: string): SessionSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...sessions];
  return sessions.filter((s) => {
    const hay = `${s.title} ${s.workspaceLabel} ${s.branch ?? ""} ${s.agentLabel} ${s.model}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "5 days ago", else the date. */
export function timeAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, (now - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return "yesterday";
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** The browser tab's title: the session and its status (a dot when it waits for you). */
export function tabTitle(title: string | undefined, status: ListStatus): string {
  if (!title) return "Pairspective";
  return `${status === "waiting" ? "● " : ""}${title} · ${LIST_STATUS_LABELS[status]} — Pairspective`;
}

/** Only a visible, focused tab speaks; the others show subtitles. */
export function audibleNow(doc: { visibility: DocumentVisibilityState; focused: boolean }): boolean {
  return doc.visibility === "visible" && doc.focused;
}
