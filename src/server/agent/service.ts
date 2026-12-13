import type { AgentChoice, AgentSelection, AgentSetupState, AgentTestResult } from "../../shared/agents";
import type { AgentFactory } from "./types";
import type { AgentSettings, ResolvedAgent } from "./agentSettings";
import type { Detection } from "./detect";
import { copilotAgentFactory } from "./copilotAgent";
import { fakeAgentFactory } from "./fakeAgent";
import { createClaudeAgentFactory } from "./claudeAgent";
import { createOpenAIAgentFactory, pickOpenAIModel } from "./openaiAgent";
import { createApiAgentFactory } from "./apiAgent";

/** The backend for a resolved choice. */
export function buildFactory(r: ResolvedAgent): AgentFactory {
  switch (r.agent) {
    case "api":
      return createApiAgentFactory({ provider: r.provider, model: r.model, settings: r.settings });
    case "fake":
      return fakeAgentFactory;
    case "copilot":
      return r.model ? { ...copilotAgentFactory, defaultModel: r.model } : copilotAgentFactory;
    case "claude": {
      const f = createClaudeAgentFactory({ provider: r.provider as "anthropic" | "bedrock" | "vertex", model: r.model, settings: r.settings });
      return { ...f, pickDefault: (models) => (r.model ? r.model : models.some((m) => m.id === f.defaultModel) ? f.defaultModel : (models[0]?.id ?? f.defaultModel)) };
    }
    case "openai": {
      const f = createOpenAIAgentFactory({ provider: r.provider as "openai" | "azure" | "compatible", model: r.model, settings: r.settings });
      return { ...f, pickDefault: (models) => pickOpenAIModel(models, r.model) || f.defaultModel };
    }
  }
}

export interface AgentServiceDeps {
  detect(): Promise<Detection>;
  build?: (r: ResolvedAgent) => AgentFactory;
  testTimeoutMs?: number;
}

/**
 * The driver choice at runtime: the current backend, the start screen's view of the
 * options (with readiness), "Test connection", and switching (for the next session).
 */
export class AgentService {
  private current: AgentFactory;
  private detection: Promise<Detection> | undefined;
  private listeners: Array<() => void> = [];

  constructor(
    readonly settings: AgentSettings,
    private readonly deps: AgentServiceDeps,
  ) {
    this.current = this.build(settings.resolved());
  }

  private build(r: ResolvedAgent): AgentFactory {
    return (this.deps.build ?? buildFactory)(r);
  }

  factory(): AgentFactory {
    return this.current;
  }

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  async state(redetect = false): Promise<AgentSetupState> {
    if (redetect || !this.detection) {
      this.detection = this.deps.detect();
      this.detection.catch(() => (this.detection = undefined));
    }
    return this.settings.publicState(await this.detection);
  }

  /** Lists the candidate's models (without saving it); the provider's own error text on failure. */
  async test(choice: AgentChoice): Promise<AgentTestResult> {
    let factory: AgentFactory;
    try {
      factory = this.build(this.settings.preview(choice));
    } catch (e) {
      return { ok: false, models: [], error: (e as Error).message };
    }
    const ms = this.deps.testTimeoutMs ?? 20_000;
    let timer: NodeJS.Timeout | undefined;
    try {
      const models = await Promise.race([
        factory.listModels(),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`No answer within ${ms / 1000} s.`)), ms))),
      ]);
      const note =
        choice.agent === "claude" && choice.provider !== "anthropic"
          ? "Bedrock and Vertex models aren't listed: these are Claude Code's aliases. Credentials are checked when the session starts."
          : choice.provider === "azure"
            ? "Azure doesn't list deployments: enter your deployment name as the model."
            : models.length === 0
              ? "Connected, but the server listed no models: type the model name."
              : undefined;
      return { ok: true, models, ...(note ? { note } : {}) };
    } catch (e) {
      return { ok: false, models: [], error: (e as Error).message || String(e) };
    } finally {
      clearTimeout(timer);
      if (factory !== this.current && factory.kind !== "copilot" && factory.kind !== "fake") await factory.shutdown().catch(() => undefined);
    }
  }

  /** The backend for a stored session's own SDK, provider and model (with this provider's current settings and key). */
  buildFor(sel: AgentSelection): AgentFactory {
    if (sel.agent === "fake") return this.build({ ...sel, settings: {} });
    return this.build({ ...sel, settings: this.settings.settingsFor(sel.provider) });
  }

  /** Back to first run: the saved choice and keys are forgotten. */
  async reset(): Promise<void> {
    await this.settings.reset();
    this.current = this.build(this.settings.resolved());
    for (const cb of this.listeners) cb();
  }

  /** The navigator's choice: saved, and used from the next session on. */
  async choose(choice: AgentChoice): Promise<AgentSetupState> {
    await this.settings.choose(choice);
    this.current = this.build(this.settings.resolved());
    for (const cb of this.listeners) cb();
    return this.state();
  }
}
