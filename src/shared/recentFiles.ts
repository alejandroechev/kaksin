/** A session's recent files: opened by the navigator or worked on by the agent, newest first. */
export const MAX_RECENT_FILES = 8;

/** `path` moved to the front (no repeats, at most {@link MAX_RECENT_FILES}). */
export function pushRecent(list: readonly string[], path: string, max = MAX_RECENT_FILES): string[] {
  return [path, ...list.filter((p) => p !== path)].slice(0, max);
}

/** Without `path` (it was deleted). */
export function dropRecent(list: readonly string[], path: string): string[] {
  return list.filter((p) => p !== path);
}
