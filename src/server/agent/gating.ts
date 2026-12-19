/**
 * What a driver session may run, and when — shared by every backend. The driver gets
 * only read-only file tools plus Kaksin's own tools (which pace and gate themselves).
 * A read runs inside the SDK (or in Kaksin, see {@link gatedRead}), so it is gated
 * here: it starts only at live (see ToolHost.readStart), is denied if the navigator
 * interrupted meanwhile, and its result is handed back only at live.
 * Kept free of SDK imports so it can be unit tested.
 */

export const READ_ONLY_BUILTINS = ["view", "glob", "grep"] as const;
export const CUSTOM_TOOLS = ["say", "type_code", "replace_code", "delete_file", "show_file", "draw_on_board", "create_board", "list_boards", "read_board", "show_board", "update_board_elements", "delete_board_elements", "export_board", "run_command", "ask_navigator"] as const;

/** The names a backend uses for the read-only tools and for Kaksin's tools. */
export interface ToolNames {
  reads: readonly string[];
  custom: readonly string[];
}

/** The Copilot SDK: built-in view / glob / grep, custom tools by their own names. */
export const COPILOT_TOOL_NAMES: ToolNames = { reads: READ_ONLY_BUILTINS, custom: CUSTOM_TOOLS };

/**
 * The Claude Agent SDK: built-in Read / Glob / Grep; custom tools served by the in-process MCP server "pairpilot"
 * (its name from the original PairPilot, kept through the renames so resumed Claude sessions keep their tool names).
 */
export const CLAUDE_MCP_SERVER = "pairpilot";
export const CLAUDE_READ_TOOLS = ["Read", "Glob", "Grep"] as const;
export const CLAUDE_TOOL_NAMES: ToolNames = { reads: CLAUDE_READ_TOOLS, custom: CUSTOM_TOOLS.map((t) => `mcp__${CLAUDE_MCP_SERVER}__${t}`) };

export type ReadGate = () => Promise<"approved" | "denied">;

export const NOT_READ = "Not read: the navigator interrupted or stopped. Wait for their next message.";

/** The session's permission handler: reads wait for the gate; nothing but reads and our tools is allowed. */
export async function permissionDecision(kind: string | undefined, gate: ReadGate): Promise<{ kind: "approve-once" } | { kind: "reject"; feedback?: string }> {
  if (kind === "custom-tool") return { kind: "approve-once" };
  if (kind === "read") return (await gate()) === "approved" ? { kind: "approve-once" } : { kind: "reject", feedback: NOT_READ };
  return { kind: "reject" };
}

/**
 * The pre-tool-use hook: every built-in read waits for the gate, even one the runtime
 * would not ask permission for. `gate` should hold the read until {@link postToolUseGate}.
 */
export async function preToolUseDecision(
  toolName: string,
  gate: ReadGate,
  names: ToolNames = COPILOT_TOOL_NAMES,
): Promise<{ permissionDecision?: "allow" | "deny"; permissionDecisionReason?: string }> {
  if (names.custom.includes(toolName)) return {};
  if (names.reads.includes(toolName)) {
    return (await gate()) === "approved" ? { permissionDecision: "allow" } : { permissionDecision: "deny", permissionDecisionReason: NOT_READ };
  }
  return { permissionDecision: "deny", permissionDecisionReason: `${toolName} is not available in a Kaksin session.` };
}

/** The post-tool-use hooks: a built-in read's result is handed back to the model only at live. */
export async function postToolUseGate(toolName: string, end: () => Promise<void>, names: ToolNames = COPILOT_TOOL_NAMES): Promise<Record<string, never>> {
  if (names.reads.includes(toolName)) await end();
  return {};
}

/**
 * A read Kaksin runs itself (the OpenAI Agents SDK backend): it starts only once the
 * gate approves it at live, holds a "read" token while it runs (a rewind waits), and its
 * result is handed back only at live. A denied read never runs.
 */
export async function gatedRead(
  host: { readStart(id: string, activity?: string): Promise<"approved" | "denied">; readEnd(id: string): Promise<void> },
  id: string,
  read: () => Promise<string>,
  /** Runs once approved (at live): e.g. the read's chip. */
  onApproved?: () => void,
  /** What the thinking card says while it runs ("Reading a.js…"). */
  activity?: string,
): Promise<string> {
  if ((await host.readStart(id, activity)) !== "approved") return NOT_READ;
  onApproved?.();
  let out: string;
  try {
    out = await read();
  } catch (e) {
    out = `ERROR: ${e instanceof Error ? e.message : String(e)}`;
  }
  await host.readEnd(id);
  return out;
}

/**
 * Correlates a built-in read's pre- and post-tool-use hooks: by tool call id, or in
 * order on runtimes that don't send one.
 */
export function readIdCorrelator(): (toolCallId: string | undefined, starting: boolean) => string {
  const unnamed: string[] = [];
  let seq = 0;
  return (toolCallId, starting) => {
    if (toolCallId) return toolCallId;
    if (!starting) return unnamed.shift() ?? "";
    const id = `read-${++seq}`;
    unnamed.push(id);
    return id;
  };
}

/**
 * The backend's own tools beyond reads (Copilot, Claude): its shell, its file editors, and
 * the rest (web fetch / search, MCP tools, sub-agents). Each goes through Kaksin: the
 * shell runs at live and is mirrored, edits are typed in the shared editor instead, the rest
 * run at live as timeline steps.
 */
export interface BackendToolNames {
  shell: readonly string[];
  edits: readonly string[];
  /** Offered by name (MCP tools come on top). */
  others: readonly string[];
  /** Never (not even re-routed). */
  blocked: readonly string[];
}
export const COPILOT_BACKEND_TOOLS: BackendToolNames = {
  shell: ["bash", "powershell"],
  edits: ["edit", "create", "str_replace_editor", "apply_patch", "write"],
  others: ["web_fetch", "web_search", "task"],
  blocked: ["write_bash", "read_bash", "stop_bash", "list_bash", "write_powershell", "read_powershell", "stop_powershell", "list_powershell"],
};
export const CLAUDE_BACKEND_TOOLS: BackendToolNames = {
  shell: ["Bash"],
  edits: ["Edit", "Write", "MultiEdit"],
  others: ["WebFetch", "WebSearch", "Task", "Agent"],
  blocked: ["NotebookEdit", "BashOutput", "KillShell"],
};

export type ToolKind = "custom" | "read" | "shell" | "edit" | "blocked" | "external";
export function toolKind(name: string, names: ToolNames, backend: BackendToolNames): ToolKind {
  if (names.custom.includes(name)) return "custom";
  if (names.reads.includes(name)) return "read";
  if (backend.shell.includes(name)) return "shell";
  if (backend.edits.includes(name)) return "edit";
  if (backend.blocked.includes(name)) return "blocked";
  return "external";
}

/** The tool result's text, for a timeline step (strings as they are, the rest as JSON). */
export function resultText(r: unknown): string {
  if (typeof r === "string") return r;
  if (r && typeof r === "object") {
    const o = r as Record<string, unknown>;
    if (typeof o.textResultForLlm === "string") return o.textResultForLlm;
  }
  try {
    return JSON.stringify(r ?? "");
  } catch {
    return String(r);
  }
}

/** A Claude Edit / MultiEdit applied to the file's text; an error message if a snippet isn't there. */
export function applyClaudeEdits(text: string, edits: ReadonlyArray<{ old_string?: unknown; new_string?: unknown; replace_all?: unknown }>): { ok: true; text: string } | { ok: false; error: string } {
  let out = text;
  for (const e of edits) {
    const from = String(e.old_string ?? "");
    const to = String(e.new_string ?? "");
    if (!from) return { ok: false, error: "old_string is empty." };
    if (!out.includes(from)) return { ok: false, error: `old_string not found in the file: ${JSON.stringify(from.slice(0, 80))}. Re-read it and try again.` };
    out = e.replace_all === true ? out.split(from).join(to) : out.replace(from, () => to);
  }
  return { ok: true, text: out };
}
