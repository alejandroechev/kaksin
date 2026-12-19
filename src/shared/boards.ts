/**
 * Design boards: Notes (Markdown) and Sketch (an Excalidraw scene), kept in Kaksin's own
 * storage per workspace folder (never in the repo). The agent and the editor address a
 * board as a path `board:<name>`, which can never collide with a workspace file.
 */

import { emptyScene, serializeScene } from "./sketch";

export type BoardType = "notes" | "sketch";

export interface BoardMeta {
  /** Its immutable id (a board renamed keeps it; one deleted and re-created under the same name has another). */
  id: string;
  name: string;
  type: BoardType;
  createdAt: number;
  updatedAt: number;
}

export const BOARD_PREFIX = "board:";
export const MAX_BOARD_NAME = 60;
/** A board's content past this is refused (a scene with images could be big). */
export const MAX_BOARD_BYTES = 5 * 1024 * 1024;

export function isBoardPath(p: string | null | undefined): p is string {
  return typeof p === "string" && p.startsWith(BOARD_PREFIX);
}

/** `board:<name>` → the name (trimmed); null when it isn't a board path. */
export function boardNameOf(p: string | null | undefined): string | null {
  if (!isBoardPath(p)) return null;
  return p.slice(BOARD_PREFIX.length).trim();
}

export function boardPath(name: string): string {
  return `${BOARD_PREFIX}${name}`;
}

/** Why a board name can't be used (null: it can): 1–60 characters, no slashes, no control characters. */
export function boardNameProblem(name: unknown): string | null {
  if (typeof name !== "string") return "A board needs a name.";
  const n = name.trim();
  if (!n) return "A board needs a name.";
  if (n.length > MAX_BOARD_NAME) return `A board name is at most ${MAX_BOARD_NAME} characters.`;
  if (/[\\/]/.test(n)) return "A board name can't contain / or \\.";
  if (/[\u0000-\u001f\u007f]/.test(n)) return "A board name can't contain control characters.";
  if (n === "." || n === "..") return "That name isn't allowed.";
  return null;
}

/** Names are unique per workspace regardless of case. */
export function sameBoardName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** "3 min ago", "just now", "2 h ago", "4 d ago". */
export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** The short board list each prompt carries (empty: no boards). */
export function boardListNote(boards: readonly BoardMeta[], now: number): string {
  if (boards.length === 0) return "";
  const items = boards.slice(0, 20).map((b) => `${b.name} (${b.type}, changed ${ago(b.updatedAt, now)})`);
  return `[Boards] ${items.join("; ")}${boards.length > 20 ? `; … ${boards.length - 20} more (list_boards)` : ""}. Address one as board:<name>.`;
}

/** The empty content of a new board. */
export function emptyBoardContent(type: BoardType): string {
  return type === "notes" ? "" : emptySceneJson();
}

/** An empty Excalidraw file. */
export function emptySceneJson(): string {
  return serializeScene(emptyScene());
}

/** The export formats a board offers. */
export function exportFormats(type: BoardType): Array<"md" | "excalidraw" | "svg" | "png"> {
  return type === "notes" ? ["md"] : ["excalidraw", "svg", "png"];
}

/** The workspace path an export writes: `<folder>/<slug>.<ext>` (folder default `design`). Null: an unsafe folder. */
export function exportPath(name: string, format: string, folder = "design"): string | null {
  const f = String(folder ?? "").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "").trim() || ".";
  if (f.startsWith("/") || /^[A-Za-z]:/.test(f) || f.split("/").some((p) => p === ".." || p === ".git")) return null;
  const slug =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "board";
  return `${f === "." ? "" : `${f}/`}${slug}.${format}`;
}
