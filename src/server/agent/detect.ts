import os from "node:os";
import path from "node:path";
import type { ProviderId, ProviderFieldKey } from "../../shared/agents";

/** What the environment offers, probed once at startup and on "Detect again". */
export interface Detection {
  copilot: { ok: boolean; models?: number; error?: string };
  /** Local OpenAI-compatible servers that answered. */
  local: { name: string; baseUrl: string }[];
  awsCredentials: boolean;
  gcpCredentials: boolean;
}

export interface DetectDeps {
  env: NodeJS.ProcessEnv | Record<string, string | undefined>;
  /** Does `url` answer (2xx) quickly? */
  probe(url: string): Promise<boolean>;
  /** Can the Copilot SDK list models (installed and logged in)? */
  copilot(): Promise<{ ok: boolean; models?: number; error?: string }>;
  exists(file: string): Promise<boolean>;
}

const LOCAL_SERVERS = [
  { name: "Ollama", baseUrl: "http://localhost:11434/v1" },
  { name: "LM Studio", baseUrl: "http://localhost:1234/v1" },
];

export async function detectEnvironment(deps: DetectDeps): Promise<Detection> {
  const env = deps.env;
  const home = os.homedir();
  const [copilot, local, awsFiles, adc] = await Promise.all([
    deps.copilot().catch((e: Error) => ({ ok: false, error: e.message })),
    Promise.all(LOCAL_SERVERS.map(async (s) => ((await deps.probe(`${s.baseUrl}/models`).catch(() => false)) ? s : undefined))),
    Promise.all([path.join(home, ".aws", "credentials"), path.join(home, ".aws", "config")].map((f) => deps.exists(f))),
    env.GOOGLE_APPLICATION_CREDENTIALS ? Promise.resolve(true) : deps.exists(path.join(home, ".config", "gcloud", "application_default_credentials.json")),
  ]);
  return {
    copilot,
    local: local.filter((s): s is { name: string; baseUrl: string } => !!s),
    awsCredentials: !!(env.AWS_ACCESS_KEY_ID || env.AWS_PROFILE || env.AWS_BEARER_TOKEN_BEDROCK || env.AWS_WEB_IDENTITY_TOKEN_FILE || awsFiles.some(Boolean)),
    gcpCredentials: !!adc,
  };
}

/** A GET that must answer 2xx within `ms`. */
export async function httpProbe(url: string, ms = 800): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return res.ok;
  } catch {
    return false;
  }
}

export interface Readiness {
  ready: boolean;
  detail: string;
  fix?: string;
  suggestedBaseUrl?: string;
}

type Values = Partial<Record<ProviderFieldKey, string>>;

/** Is `provider` usable with these settings, and if not, the one-line fix. */
export function providerReadiness(provider: ProviderId, s: Values, _env: Record<string, string | undefined>, det: Detection, keyLabel = "key"): Readiness {
  switch (provider) {
    case "github":
      return det.copilot.ok
        ? { ready: true, detail: `Copilot CLI logged in${det.copilot.models ? ` (${det.copilot.models} models)` : ""}.` }
        : { ready: false, detail: det.copilot.error ? `Copilot not available: ${oneLine(det.copilot.error)}` : "Copilot not available.", fix: "Install the GitHub Copilot CLI, run `copilot` and /login (needs a Copilot subscription)." };
    case "anthropic":
      return s.apiKey
        ? { ready: true, detail: `Anthropic API ${keyLabel} set${s.baseUrl ? ` · base URL ${s.baseUrl}` : ""}.` }
        : { ready: false, detail: "No Anthropic API key.", fix: "Set ANTHROPIC_API_KEY, or paste a key from console.anthropic.com → API keys." };
    case "bedrock":
      if (!det.awsCredentials) return { ready: false, detail: "No AWS credentials found.", fix: "Configure AWS credentials (aws configure, AWS_PROFILE or AWS_ACCESS_KEY_ID) with Bedrock access to Claude." };
      return s.region ? { ready: true, detail: `AWS credentials found · region ${s.region}.` } : { ready: false, detail: "AWS credentials found, but no region.", fix: "Set AWS_REGION (e.g. us-east-1) or enter it here." };
    case "vertex":
      if (!det.gcpCredentials) return { ready: false, detail: "No Google Cloud credentials found.", fix: "Run `gcloud auth application-default login` (or set GOOGLE_APPLICATION_CREDENTIALS)." };
      if (!s.project) return { ready: false, detail: "Google Cloud credentials found, but no project.", fix: "Set ANTHROPIC_VERTEX_PROJECT_ID or enter the project here." };
      return s.region ? { ready: true, detail: `Google Cloud credentials found · ${s.project} · ${s.region}.` } : { ready: false, detail: "No Vertex AI region.", fix: "Set CLOUD_ML_REGION (e.g. us-east5 or global) or enter it here." };
    case "openai":
      return s.apiKey
        ? { ready: true, detail: `OpenAI API ${keyLabel} set${s.baseUrl ? ` · base URL ${s.baseUrl}` : ""}.` }
        : { ready: false, detail: "No OpenAI API key.", fix: "Set OPENAI_API_KEY, or paste a key from platform.openai.com → API keys." };
    case "azure":
      if (!s.endpoint) return { ready: false, detail: "No Azure OpenAI endpoint.", fix: "Set AZURE_OPENAI_ENDPOINT and AZURE_OPENAI_API_KEY, or enter them here (Azure portal → your resource → Keys and Endpoint)." };
      return s.apiKey ? { ready: true, detail: `Azure OpenAI at ${s.endpoint}.` } : { ready: false, detail: "No Azure OpenAI API key.", fix: "Set AZURE_OPENAI_API_KEY or paste the key (Azure portal → Keys and Endpoint)." };
    case "compatible": {
      if (s.baseUrl) return { ready: true, detail: `Base URL ${s.baseUrl}.` };
      const found = det.local[0];
      if (found) return { ready: true, detail: `Found ${found.name} at ${found.baseUrl.replace(/\/v1$/, "")}.`, suggestedBaseUrl: found.baseUrl };
      return { ready: false, detail: "No base URL, and no local Ollama (:11434) or LM Studio (:1234) answered.", fix: "Start Ollama or LM Studio, or enter the base URL of an OpenAI-compatible server." };
    }
    case "gemini":
      return s.apiKey
        ? { ready: true, detail: `Gemini API ${keyLabel} set${s.baseUrl ? ` · base URL ${s.baseUrl}` : ""}.` }
        : { ready: false, detail: "No Gemini API key.", fix: "Set GEMINI_API_KEY (or GOOGLE_API_KEY), or paste a free key from aistudio.google.com → Get API key." };
    case "openrouter":
      return s.apiKey ? { ready: true, detail: `OpenRouter ${keyLabel} set.` } : { ready: false, detail: "No OpenRouter API key.", fix: "Set OPENROUTER_API_KEY, or paste a key from openrouter.ai → Keys." };
    case "groq":
      return s.apiKey ? { ready: true, detail: `Groq ${keyLabel} set.` } : { ready: false, detail: "No Groq API key.", fix: "Set GROQ_API_KEY, or paste a key from console.groq.com → API Keys." };
    case "ollama":
    case "lmstudio": {
      const name = provider === "ollama" ? "Ollama" : "LM Studio";
      if (s.baseUrl) return { ready: true, detail: `${name} at ${s.baseUrl}.` };
      const found = det.local.find((l) => l.name === name);
      if (found) return { ready: true, detail: `${name} is running at ${found.baseUrl.replace(/\/v1$/, "")}.` };
      return provider === "ollama"
        ? { ready: false, detail: "Ollama isn't running on localhost:11434.", fix: "Install Ollama (ollama.com), run `ollama pull qwen2.5-coder:14b` (or another model with tool calling) and keep it running." }
        : { ready: false, detail: "LM Studio's server isn't running on localhost:1234.", fix: "In LM Studio, load a model with tool calling and start the local server (Developer → Start server)." };
    }
    case "fake":
      return { ready: true, detail: "Scripted driver for demos and tests (no model)." };
  }
}

function oneLine(s: string): string {
  const line = s.split("\n").find((l) => l.trim()) ?? s;
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
}
