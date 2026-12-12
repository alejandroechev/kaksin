import type { ModelInfo } from "../../shared/protocol";
import type { ToolHost } from "../tools/toolHost";

/** Callbacks from an agent back into the pairing session. */
export interface AgentHooks {
  tools: ToolHost;
  /** The agent finished its turn and is idle (session.idle). */
  onTurnEnd(): void;
  /** Free-form assistant text that wasn't spoken via `say`. */
  onText(text: string): void;
  /** Read-only exploration and other tool activity worth showing as a chip. */
  onToolNote(text: string): void;
  onError(message: string): void;
}

export interface AgentCreateOptions {
  workspace: string;
  model: string;
  hooks: AgentHooks;
}

/** The driver. Implemented by the Copilot SDK agent and by the scripted FakeAgent. */
export interface DriverAgent {
  readonly kind: "copilot" | "fake";
  /** Start a turn with `prompt`. Resolves once the prompt was accepted (not when the turn ends). */
  send(prompt: string): Promise<void>;
  /** Abort the current turn. */
  abort(): Promise<void>;
  dispose(): Promise<void>;
}

export interface AgentFactory {
  readonly kind: "copilot" | "fake";
  readonly defaultModel: string;
  listModels(): Promise<ModelInfo[]>;
  create(opts: AgentCreateOptions): Promise<DriverAgent>;
  shutdown(): Promise<void>;
  /** The fake driver only: what it received, for the E2E tests (served at /api/fake/log). */
  debugLog?(): unknown;
}
