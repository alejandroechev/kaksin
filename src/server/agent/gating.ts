/**
 * What the Copilot session may run, and when. The driver gets only the read-only
 * built-ins plus PairPilot's own tools (which pace and gate themselves). A built-in
 * read runs inside the SDK, so it is gated here: it waits until the navigator is at
 * live (see ToolHost.readGate), and is denied if they interrupted meanwhile.
 * Kept free of SDK imports so it can be unit tested.
 */

export const READ_ONLY_BUILTINS = ["view", "glob", "grep"] as const;
export const CUSTOM_TOOLS = ["say", "type_code", "replace_code", "run_command", "ask_navigator"] as const;

export type ReadGate = () => Promise<"approved" | "denied">;

const NOT_READ = "Not read: the navigator interrupted or stopped. Wait for their next message.";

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
export async function preToolUseDecision(toolName: string, gate: ReadGate): Promise<{ permissionDecision?: "allow" | "deny"; permissionDecisionReason?: string }> {
  if ((CUSTOM_TOOLS as readonly string[]).includes(toolName)) return {};
  if ((READ_ONLY_BUILTINS as readonly string[]).includes(toolName)) {
    return (await gate()) === "approved" ? { permissionDecision: "allow" } : { permissionDecision: "deny", permissionDecisionReason: NOT_READ };
  }
  return { permissionDecision: "deny", permissionDecisionReason: `${toolName} is not available in a PairPilot session.` };
}

/** The post-tool-use hooks: a built-in read's result is handed back to the model only at live. */
export async function postToolUseGate(toolName: string, end: () => Promise<void>): Promise<Record<string, never>> {
  if ((READ_ONLY_BUILTINS as readonly string[]).includes(toolName)) await end();
  return {};
}
