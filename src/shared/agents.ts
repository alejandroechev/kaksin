/** Which SDK drives the session, and through which provider (shared by the server and the start screen). */

/** `api`: Pairspective's own agent loop over a provider's HTTP API (no SDK). The others are agent SDKs (and the scripted demo). */
export type AgentKind = "api" | "copilot" | "claude" | "openai" | "fake";

/** The first choice on the Agent step. */
export type AgentMode = "api" | "sdk" | "demo";

export function modeOf(agent: AgentKind): AgentMode {
  return agent === "api" ? "api" : agent === "fake" ? "demo" : "sdk";
}

export type ProviderId = "github" | "anthropic" | "bedrock" | "vertex" | "openai" | "azure" | "compatible" | "gemini" | "ollama" | "lmstudio" | "openrouter" | "groq" | "fake";

/** A provider setting the navigator can fill in. `apiKey` is the only secret. */
export type ProviderFieldKey = "apiKey" | "baseUrl" | "endpoint" | "apiVersion" | "region" | "project";

export interface ProviderField {
  key: ProviderFieldKey;
  label: string;
  placeholder?: string;
  optional?: boolean;
  /** The env var that seeds it. */
  env?: string;
}

export const AGENT_LABELS: Record<AgentKind, string> = {
  api: "LLM API",
  copilot: "GitHub Copilot",
  claude: "Claude Agent SDK",
  openai: "OpenAI Agents SDK",
  fake: "Scripted demo",
};

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  github: "GitHub Copilot subscription",
  anthropic: "Anthropic API",
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  openai: "OpenAI",
  azure: "Azure OpenAI",
  compatible: "OpenAI-compatible (Ollama, LM Studio, OpenRouter, Groq, vLLM…)",
  gemini: "Google Gemini API",
  ollama: "Ollama (local)",
  lmstudio: "LM Studio (local)",
  openrouter: "OpenRouter",
  groq: "Groq",
  fake: "Built in (no model, no account)",
};

export const AGENT_PROVIDERS: Record<AgentKind, ProviderId[]> = {
  api: ["anthropic", "openai", "gemini", "ollama", "lmstudio", "openrouter", "groq", "azure", "compatible"],
  copilot: ["github"],
  claude: ["anthropic", "bedrock", "vertex"],
  openai: ["openai", "azure", "compatible"],
  fake: ["fake"],
};

export const PROVIDER_FIELDS: Record<ProviderId, ProviderField[]> = {
  github: [],
  anthropic: [
    { key: "apiKey", label: "API key", placeholder: "sk-ant-…", env: "ANTHROPIC_API_KEY" },
    { key: "baseUrl", label: "Base URL", placeholder: "https://api.anthropic.com (default)", optional: true, env: "ANTHROPIC_BASE_URL" },
  ],
  bedrock: [{ key: "region", label: "AWS region", placeholder: "us-east-1", env: "AWS_REGION" }],
  vertex: [
    { key: "project", label: "Google Cloud project", placeholder: "my-project", env: "ANTHROPIC_VERTEX_PROJECT_ID" },
    { key: "region", label: "Region", placeholder: "us-east5 (or global)", env: "CLOUD_ML_REGION" },
  ],
  openai: [
    { key: "apiKey", label: "API key", placeholder: "sk-…", env: "OPENAI_API_KEY" },
    { key: "baseUrl", label: "Base URL", placeholder: "https://api.openai.com/v1 (default)", optional: true, env: "OPENAI_BASE_URL" },
  ],
  azure: [
    { key: "endpoint", label: "Endpoint", placeholder: "https://my-resource.openai.azure.com", env: "AZURE_OPENAI_ENDPOINT" },
    { key: "apiKey", label: "API key", env: "AZURE_OPENAI_API_KEY" },
    { key: "apiVersion", label: "API version", placeholder: "2024-10-21", optional: true, env: "OPENAI_API_VERSION" },
  ],
  compatible: [
    { key: "baseUrl", label: "Base URL", placeholder: "http://localhost:11434/v1", env: "PAIRSPECTIVE_BASE_URL" },
    { key: "apiKey", label: "API key", placeholder: "optional for local servers", optional: true, env: "PAIRSPECTIVE_API_KEY" },
  ],
  gemini: [
    { key: "apiKey", label: "API key", placeholder: "AIza…", env: "GEMINI_API_KEY" },
    { key: "baseUrl", label: "Base URL", placeholder: "https://generativelanguage.googleapis.com (default)", optional: true },
  ],
  ollama: [{ key: "baseUrl", label: "Base URL", placeholder: "http://localhost:11434/v1 (default)", optional: true }],
  lmstudio: [{ key: "baseUrl", label: "Base URL", placeholder: "http://localhost:1234/v1 (default)", optional: true }],
  openrouter: [{ key: "apiKey", label: "API key", placeholder: "sk-or-…", env: "OPENROUTER_API_KEY" }],
  groq: [{ key: "apiKey", label: "API key", placeholder: "gsk_…", env: "GROQ_API_KEY" }],
  fake: [],
};

/** Each LLM API provider's default base URL (the presets: nobody has to type these). */
export const PROVIDER_BASE_URLS: Partial<Record<ProviderId, string>> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com",
  ollama: "http://localhost:11434/v1",
  lmstudio: "http://localhost:1234/v1",
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
};

/**
 * Recommended models for the LLM API mode, best first: the first one the provider lists
 * is the default (else the first listed). Local servers: whatever is loaded.
 */
export const RECOMMENDED_MODELS: Partial<Record<ProviderId, string[]>> = {
  anthropic: ["claude-sonnet-5-5", "claude-sonnet-4-5", "claude-opus-4-1"],
  openai: ["gpt-5.5", "gpt-5", "gpt-4.1"],
  gemini: ["gemini-3-pro-preview", "gemini-2.5-pro", "gemini-2.5-flash"],
  ollama: ["qwen3-coder", "qwen2.5-coder:14b", "qwen2.5-coder", "llama3.1"],
  openrouter: ["anthropic/claude-sonnet-4.5", "openai/gpt-5", "google/gemini-2.5-pro"],
  groq: ["openai/gpt-oss-120b", "moonshotai/kimi-k2-instruct", "llama-3.3-70b-versatile"],
};

/** README sections with the setup for each provider. */
export const DOCS_BASE = "https://github.com/alejandroechev/pairspective#";
export const API_DOCS = `${DOCS_BASE}llm-api`;
export const PROVIDER_DOCS: Record<ProviderId, string> = {
  github: `${DOCS_BASE}github-copilot`,
  anthropic: `${DOCS_BASE}claude-agent-sdk`,
  bedrock: `${DOCS_BASE}claude-agent-sdk`,
  vertex: `${DOCS_BASE}claude-agent-sdk`,
  openai: `${DOCS_BASE}openai-agents-sdk`,
  azure: `${DOCS_BASE}openai-agents-sdk`,
  compatible: `${DOCS_BASE}openai-agents-sdk`,
  gemini: API_DOCS,
  ollama: API_DOCS,
  lmstudio: API_DOCS,
  openrouter: API_DOCS,
  groq: API_DOCS,
  fake: `${DOCS_BASE}choose-your-agent`,
};

/** Where a provider's key comes from (never the key itself). */
export type KeySource = "env" | "saved" | "session" | null;

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  ready: boolean;
  /** One line: what's ready, or what's missing. */
  detail: string;
  /** One line: how to fix it (when not ready). */
  fix?: string;
  docs: string;
  fields: ProviderField[];
  /** Current non-secret values (env-seeded or saved). */
  values: Partial<Record<Exclude<ProviderFieldKey, "apiKey">, string>>;
  /** The key, masked (e.g. "••••3f9a"), and where it comes from. */
  maskedKey?: string;
  keySource: KeySource;
  /** A suggested base URL (a local server we found). */
  suggestedBaseUrl?: string;
}

export interface AgentOption {
  kind: AgentKind;
  label: string;
  ready: boolean;
  providers: ProviderStatus[];
}

export interface AgentSelection {
  agent: AgentKind;
  provider: ProviderId;
  model: string;
}

export interface AgentSetupState {
  current: AgentSelection;
  /** True when nothing was chosen yet (no saved config, no PAIRSPECTIVE_AGENT): the start screen opens the Agent step. */
  firstRun: boolean;
  options: AgentOption[];
  /** Where the choice is saved, for display (~/.pairspective/config.json). */
  configPath: string;
}

/** POST /api/agent/test and /api/agent: the navigator's choice. `apiKey` empty keeps the current key. */
export interface AgentChoice {
  agent: AgentKind;
  provider: ProviderId;
  model?: string;
  fields?: Partial<Record<ProviderFieldKey, string>>;
  /** Save the entered key to the config file (otherwise it stays in server memory for this run). */
  rememberKey?: boolean;
}

export interface AgentTestResult {
  ok: boolean;
  models: { id: string; name: string }[];
  error?: string;
  note?: string;
}

/** "••••" + the last 4 characters (nothing at all for short keys). */
export function maskKey(key: string | undefined): string | undefined {
  if (!key) return undefined;
  return key.length >= 12 ? `••••${key.slice(-4)}` : "••••";
}

/** The setup guide for a provider as `agent` uses it. */
export function providerDocs(agent: AgentKind, provider: ProviderId): string {
  return agent === "api" ? API_DOCS : PROVIDER_DOCS[provider];
}

export function isAgentKind(v: unknown): v is AgentKind {
  return v === "api" || v === "copilot" || v === "claude" || v === "openai" || v === "fake";
}

export function isProviderFor(agent: AgentKind, provider: unknown): provider is ProviderId {
  return (AGENT_PROVIDERS[agent] as unknown[]).includes(provider);
}
