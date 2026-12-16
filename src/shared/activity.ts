/**
 * What the agent is waiting on while nothing is typed or spoken (the thinking card's title):
 * a command, a built-in read, or some other tool. Pure.
 */

/** A built-in read's label, from its tool name (Copilot's view / glob / grep, Claude's Read / Glob / Grep) and arguments. */
export function readActivity(tool: string, args: unknown): string {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
  const base = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || p;
  switch (tool.toLowerCase()) {
    case "view":
    case "read": {
      const p = str(a.path) || str(a.file_path);
      return p ? `Reading ${base(p)}…` : "Reading a file…";
    }
    case "grep": {
      const q = str(a.pattern) || str(a.query);
      return q ? `Searching for \`${q}\`…` : "Searching…";
    }
    case "glob": {
      const q = str(a.pattern);
      return q ? `Looking for \`${q}\`…` : "Looking for files…";
    }
    default:
      return "Waiting for a tool…";
  }
}

/** A running command's label. */
export function commandActivity(command: string): string {
  return `Running \`${command}\`…`;
}

/** The backend's other tools: web, MCP, sub-agents. */
export function externalActivity(tool: string, args: unknown): string {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const t = tool.toLowerCase();
  if (t === "web_search" || t === "websearch") return "Searching the web…";
  if (t === "web_fetch" || t === "webfetch") return typeof a.url === "string" && a.url ? `Fetching ${a.url}…` : "Fetching a page…";
  if (t === "task" || t === "agent") return "Running a sub-agent…";
  // An MCP tool: "server/tool" (Claude names it mcp__<server>__<tool>).
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  return `Calling ${mcp ? `${mcp[1]}/${mcp[2]}` : tool}…`;
}

/** What a backend's own file edit is answered with when it was typed in the shared editor (the same words as the Workstreams tile). */
export const APPLIED_RESULT = "Applied in the navigator's shared editor (typed live). The file now contains your change; do not retry.";

/** A tool step's arguments and result, as the timeline keeps them (capped). */
export const STEP_ARGS_MAX = 500;
export const STEP_RESULT_MAX = 2000;
export function capText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
export function stepArgs(args: unknown): string {
  let s: string;
  try {
    s = typeof args === "string" ? args : JSON.stringify(args ?? {});
  } catch {
    s = String(args);
  }
  return capText(s, STEP_ARGS_MAX);
}
