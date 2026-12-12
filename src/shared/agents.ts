/** Which SDK drives the session, and through which provider (shared by the server and the start screen). */

export type AgentKind = "copilot" | "claude" | "openai" | "fake";

export type ProviderId = "github" | "anthropic" | "bedrock" | "vertex" | "openai" | "azure" | "compatible" | "fake";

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
  fake: "Built in (no model, no account)",
};

export const AGENT_PROVIDERS: Record<AgentKind, ProviderId[]> = {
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
    { key: "baseUrl", label: "Base URL", placeholder: "http://localhost:11434/v1", env: "PAIRPILOT_BASE_URL" },
    { key: "apiKey", label: "API key", placeholder: "optional for local servers", optional: true, env: "PAIRPILOT_API_KEY" },
  ],
  fake: [],
};

/** README sections with the setup for each provider. */
export const DOCS_BASE = "https://github.com/alejandroechev/pairpilot#";
export const PROVIDER_DOCS: Record<ProviderId, string> = {
  github: `${DOCS_BASE}github-copilot`,
  anthropic: `${DOCS_BASE}claude-agent-sdk`,
  bedrock: `${DOCS_BASE}claude-agent-sdk`,
  vertex: `${DOCS_BASE}claude-agent-sdk`,
  openai: `${DOCS_BASE}openai-agents-sdk`,
  azure: `${DOCS_BASE}openai-agents-sdk`,
  compatible: `${DOCS_BASE}openai-agents-sdk`,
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
  /** True when nothing was chosen yet (no saved config, no PAIRPILOT_AGENT): the start screen opens the Agent step. */
  firstRun: boolean;
  options: AgentOption[];
  /** Where the choice is saved, for display (~/.pairpilot/config.json). */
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

export function isAgentKind(v: unknown): v is AgentKind {
  return v === "copilot" || v === "claude" || v === "openai" || v === "fake";
}

export function isProviderFor(agent: AgentKind, provider: unknown): provider is ProviderId {
  return (AGENT_PROVIDERS[agent] as unknown[]).includes(provider);
}
