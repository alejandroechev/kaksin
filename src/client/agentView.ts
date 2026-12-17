import { AGENT_LABELS, PROVIDER_LABELS, RECOMMENDED_MODELS, modeOf, type AgentKind, type AgentMode, type AgentSetupState, type ProviderFieldKey, type ProviderId, type ProviderStatus } from "../shared/agents";

/** What the Agent step is editing (not saved yet). `fields.apiKey` is only what was typed. */
export interface Draft {
  agent: AgentKind;
  provider: ProviderId;
  model: string;
  fields: Partial<Record<ProviderFieldKey, string>>;
  rememberKey: boolean;
}

/** The draft to show: the previous edit where it still applies, else the current choice. */
export function initialChoice(state: AgentSetupState, prev?: Partial<Draft>): Draft {
  const agent = prev?.agent && state.options.some((o) => o.kind === prev.agent) ? prev.agent : state.current.agent;
  const option = state.options.find((o) => o.kind === agent) ?? state.options[0]!;
  const provider =
    prev?.provider && option.providers.some((p) => p.id === prev.provider)
      ? prev.provider
      : agent === state.current.agent && option.providers.some((p) => p.id === state.current.provider)
        ? state.current.provider
        : (option.providers.find((p) => p.ready) ?? option.providers[0]!).id;
  const same = agent === state.current.agent && provider === state.current.provider;
  const status = option.providers.find((p) => p.id === provider);
  return {
    agent,
    provider,
    model: prev?.model ?? (same ? state.current.model : ""),
    fields: { ...(prev?.fields ?? {}) },
    rememberKey: prev?.rememberKey ?? status?.keySource === "saved",
  };
}

/** One line for the collapsed step: "Claude Agent SDK · Anthropic API · claude-sonnet-5-5". */
export function agentSummary(state: AgentSetupState): string {
  const { agent, provider, model } = state.current;
  if (agent === "fake") return `${AGENT_LABELS.fake} · no model needed`;
  const parts = [AGENT_LABELS[agent]];
  if (agent === "claude" || agent === "openai" || agent === "api") parts.push(PROVIDER_LABELS[provider].replace(/ \(.*\)$/, ""));
  parts.push(model || "default model");
  return parts.join(" · ");
}

/** The key field's placeholder: the masked key and where it comes from, or how to provide one. */
export function keyPlaceholder(p: Pick<ProviderStatus, "maskedKey" | "keySource">, env?: string): string {
  if (p.maskedKey) {
    const from = p.keySource === "env" ? `from ${env ?? "the environment"}` : p.keySource === "saved" ? "saved" : "this session";
    return `${p.maskedKey} (${from}) — type to replace`;
  }
  return env ? `paste a key, or set ${env}` : "paste a key";
}

/** First run, and a real backend was found ready: it's used without opening the Agent step ("Detected"). */
export function autoDetected(state: AgentSetupState): boolean {
  if (!state.firstRun || state.current.agent === "fake") return false;
  return !!state.options.find((o) => o.kind === state.current.agent)?.providers.find((p) => p.id === state.current.provider)?.ready;
}

/** No SDK is ready yet: only the scripted demo works until one is set up. */
export function nothingReady(state: AgentSetupState): boolean {
  return !state.options.some((o) => o.kind !== "fake" && o.ready);
}

const MODE_KINDS: Record<AgentMode, AgentKind[]> = { api: ["api"], sdk: ["copilot", "claude", "openai"], demo: ["fake"] };

/** The draft after choosing a mode: the current choice if it's in that mode, else the mode's first ready option (else its first). */
export function modeChoice(state: AgentSetupState, mode: AgentMode, prev?: Draft): Draft {
  if (prev && modeOf(prev.agent) === mode) return prev;
  if (modeOf(state.current.agent) === mode) return initialChoice(state, { agent: state.current.agent });
  const kinds = MODE_KINDS[mode].filter((k) => state.options.some((o) => o.kind === k));
  const agent = kinds.find((k) => state.options.find((o) => o.kind === k)?.ready) ?? kinds[0] ?? state.current.agent;
  return initialChoice(state, { agent, model: "", fields: {} });
}

/** Is any option of `mode` ready? */
export function modeReady(state: AgentSetupState, mode: AgentMode): boolean {
  return state.options.some((o) => MODE_KINDS[mode].includes(o.kind) && o.ready);
}

/** The model field's placeholder: the default the backend will use. */
export function modelPlaceholder(agent: AgentKind, provider: ProviderId): string {
  if (provider === "azure") return "your deployment name";
  if (agent !== "api") return "default (or type a model id)";
  const rec = RECOMMENDED_MODELS[provider]?.[0];
  return rec && provider !== "ollama" ? `default: ${rec}` : "the first model the server lists";
}
