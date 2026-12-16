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
