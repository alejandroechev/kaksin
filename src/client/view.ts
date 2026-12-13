/** Pure view helpers for the focus layout and the player. */
import type { CommandState, Direction } from "../shared/timeline";
import { DEFAULT_SPEED, MAX_SPEED, MIN_SPEED, type AgentStatus } from "../shared/protocol";

/** Below this width an open pane overlays the editor instead of narrowing it. */
export const NARROW_WIDTH = 760;

export type FileMarker = "typing" | "unfinished" | null;

/** The file tabs: files the driver worked on or I opened, plus files mid-work (maybe not on disk yet). */
export function fileTabs(files: readonly string[], editing: string | null, unfinished: readonly string[]): Array<{ path: string; marker: FileMarker }> {
  const all = new Set(files);
  if (editing) all.add(editing);
  for (const f of unfinished) all.add(f);
  return [...all].sort().map((path) => ({
    path,
    marker: path === editing ? "typing" : unfinished.includes(path) ? "unfinished" : null,
  }));
}

/** A measured width of 0 means "not laid out yet", which is not narrow. */
export function isNarrow(width: number): boolean {
  return width > 0 && width < NARROW_WIDTH;
}

/** The right rail's panes; at most one is open. */
export type PaneId = "chat" | "tools" | "settings";
const PANES: readonly PaneId[] = ["chat", "tools", "settings"];

/** Clicking a rail icon: opens its pane, replacing another, or closes it when already open. */
export function togglePane(open: PaneId | null, clicked: PaneId): PaneId | null {
  return open === clicked ? null : clicked;
}

export function readPane(value: unknown): PaneId | null {
  return PANES.includes(value as PaneId) ? (value as PaneId) : null;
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
export function playerStatus(p: { paused: boolean; status: AgentStatus; behind: boolean; speed: number; direction: Direction; pending: "command" | "write" | null }): string {
  if (p.pending === "command") return "Rewind after command finishes…";
  if (p.pending === "write") return "Rewind after save…";
  if (p.paused) return "Paused";
  return `${p.speed}×${p.direction < 0 ? " reverse" : ""} · ${p.behind ? "Replaying" : LABELS[p.status]}`;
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

export type PlayerKeyAction = { kind: "step"; dir: Direction } | { kind: "speed"; dir: Direction } | { kind: "playPause" } | { kind: "live" } | { kind: "none" };

/**
 * The player's keys (they win over the ask box's word jumps): Option+←/→ step
 * (held, they scrub), Option+Shift+←/→ cycle the speed, Option+Space plays or
 * pauses, Option+L goes live. Alt on Windows/Linux. Matched on the physical key,
 * since Option changes `key` on macOS. A held speed, play or live key is
 * swallowed ("none"). Null: not a player key.
 */
export function playerKey(e: { code: string; altKey: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; repeat: boolean }): PlayerKeyAction | null {
  if (!e.altKey || e.metaKey || e.ctrlKey) return null;
  let action: PlayerKeyAction;
  if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
    const dir: Direction = e.code === "ArrowLeft" ? -1 : 1;
    if (!e.shiftKey) return { kind: "step", dir };
    action = { kind: "speed", dir };
  } else if (e.code === "Space") action = { kind: "playPause" };
  else if (e.code === "KeyL") action = { kind: "live" };
  else return null;
  return e.repeat ? { kind: "none" } : action;
}

const NOT_A_TAB = /(^|\/)(\.[^/]*|node_modules\/.*|package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml)$/;

/** The tabs a resumed session reopens: its workspace files (unfinished first), without manifests or dotfiles. */
export function resumedTabs(files: readonly string[], unfinished: readonly string[], max = 6): string[] {
  const ok = (f: string) => !NOT_A_TAB.test(f) && !f.startsWith("node_modules/");
  return [...new Set([...unfinished.filter(ok), ...files.filter(ok)])].slice(0, max);
}
