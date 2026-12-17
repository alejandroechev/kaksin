import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  AGENT_LABELS,
  AGENT_PROVIDERS,
  PROVIDER_FIELDS,
  PROVIDER_LABELS,
  isAgentKind,
  isProviderFor,
  maskKey,
  providerDocs,
  type AgentChoice,
  type AgentKind,
  type AgentSelection,
  type AgentSetupState,
  type KeySource,
  type ProviderFieldKey,
  type ProviderId,
  type ProviderStatus,
} from "../../shared/agents";
import { providerReadiness, type Detection } from "./detect";

export type ProviderSettings = Partial<Record<ProviderFieldKey, string>>;

/** ~/.pairspective/config.json. `apiKey` is present only for providers whose key the navigator chose to remember. */
export interface StoredConfig {
  agent?: AgentKind;
  provider?: ProviderId;
  model?: string;
  providers?: Partial<Record<ProviderId, ProviderSettings>>;
}

/** Everything a backend needs, including the key. Server-side only: never serialised to a client. */
export interface ResolvedAgent {
  agent: AgentKind;
  provider: ProviderId;
  model: string;
  settings: ProviderSettings;
}

type Env = Record<string, string | undefined>;

export function defaultConfigDir(env: Env = process.env): string {
  return env.PAIRSPECTIVE_CONFIG_DIR ? path.resolve(env.PAIRSPECTIVE_CONFIG_DIR) : path.join(os.homedir(), ".pairspective");
}

/** The config file: directory 0700, file 0600 (it may hold API keys). */
export class ConfigStore {
  constructor(readonly dir: string = defaultConfigDir()) {}

  get file(): string {
    return path.join(this.dir, "config.json");
  }

  async load(): Promise<StoredConfig | undefined> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, "utf8")) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as StoredConfig) : undefined;
    } catch {
      return undefined;
    }
  }

  async save(cfg: StoredConfig): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.dir, 0o700);
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, this.file);
  }

  async clear(): Promise<void> {
    await fs.rm(this.file, { force: true });
  }
}

/** Where each provider setting comes from in the environment. */
export function envValue(provider: ProviderId, key: ProviderFieldKey, env: Env): string | undefined {
  const pick = (...names: string[]) => names.map((n) => env[n]?.trim()).find((v) => v);
  switch (`${provider}.${key}`) {
    case "anthropic.apiKey":
      return pick("ANTHROPIC_API_KEY");
    case "anthropic.baseUrl":
      return pick("ANTHROPIC_BASE_URL");
    case "bedrock.region":
      return pick("AWS_REGION", "AWS_DEFAULT_REGION");
    case "vertex.project":
      return pick("ANTHROPIC_VERTEX_PROJECT_ID", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT");
    case "vertex.region":
      return pick("CLOUD_ML_REGION");
    case "openai.apiKey":
      return pick("OPENAI_API_KEY");
    case "openai.baseUrl":
      return pick("OPENAI_BASE_URL");
    case "azure.apiKey":
      return pick("AZURE_OPENAI_API_KEY");
    case "azure.endpoint":
      return pick("AZURE_OPENAI_ENDPOINT");
    case "azure.apiVersion":
      return pick("OPENAI_API_VERSION", "AZURE_OPENAI_API_VERSION");
    case "compatible.baseUrl":
      return pick("PAIRSPECTIVE_BASE_URL");
    case "compatible.apiKey":
      return pick("PAIRSPECTIVE_API_KEY");
    case "gemini.apiKey":
      return pick("GEMINI_API_KEY", "GOOGLE_API_KEY");
    case "openrouter.apiKey":
      return pick("OPENROUTER_API_KEY");
    case "groq.apiKey":
      return pick("GROQ_API_KEY");
    default:
      return undefined;
  }
}

/** LLM API providers that only need a key, in pre-selection order. */
const API_KEY_PROVIDERS: ProviderId[] = ["anthropic", "openai", "gemini", "openrouter", "groq", "azure"];
/** Providers PAIRSPECTIVE_BASE_URL applies to. */
const BASE_URL_PROVIDERS = new Set<ProviderId>(["anthropic", "openai", "compatible", "gemini", "ollama", "lmstudio", "openrouter", "groq"]);

/** The provider the environment points at for `agent`. */
function envProvider(agent: AgentKind, env: Env): ProviderId {
  if (agent === "claude") return env.CLAUDE_CODE_USE_BEDROCK === "1" ? "bedrock" : env.CLAUDE_CODE_USE_VERTEX === "1" ? "vertex" : "anthropic";
  if (agent === "openai") return env.OPENAI_API_KEY ? "openai" : env.AZURE_OPENAI_ENDPOINT ? "azure" : env.PAIRSPECTIVE_BASE_URL ? "compatible" : "openai";
  if (agent === "api") return API_KEY_PROVIDERS.find((p) => envValue(p, "apiKey", env)) ?? (env.AZURE_OPENAI_ENDPOINT ? "azure" : env.PAIRSPECTIVE_BASE_URL ? "compatible" : "ollama");
  return AGENT_PROVIDERS[agent][0]!;
}

/**
 * The driver choice: which SDK, which provider, which model, and each provider's
 * settings. Seeded from the environment (PAIRSPECTIVE_AGENT / _PROVIDER / _MODEL /
 * _BASE_URL override the saved choice at startup), changed from the start screen
 * (taking effect for the next session) and saved to ~/.pairspective/config.json.
 * Keys come from, in order: one entered this run (memory), a remembered one (file), the env.
 */
export class AgentSettings {
  private sessionKeys = new Map<ProviderId, string>();
  /** Startup-only overrides from PAIRSPECTIVE_BASE_URL (not saved). */
  private overrides = new Map<ProviderId, ProviderSettings>();

  private constructor(
    private readonly store: ConfigStore,
    private readonly env: Env,
    private stored: StoredConfig,
    private sel: AgentSelection,
    private _firstRun: boolean,
  ) {}

  static async open(store: ConfigStore, env: Env = process.env): Promise<AgentSettings> {
    const stored = (await store.load()) ?? {};
    const hasFile = Object.keys(stored).length > 0;
    const envAgent = isAgentKind(env.PAIRSPECTIVE_AGENT) ? env.PAIRSPECTIVE_AGENT : undefined;
    const agent: AgentKind = envAgent ?? (isAgentKind(stored.agent) ? stored.agent : "copilot");
    const provider: ProviderId = isProviderFor(agent, env.PAIRSPECTIVE_PROVIDER)
      ? env.PAIRSPECTIVE_PROVIDER
      : agent === stored.agent && isProviderFor(agent, stored.provider)
        ? stored.provider
        : envProvider(agent, env);
    const model = env.PAIRSPECTIVE_MODEL?.trim() || (agent === stored.agent ? (stored.model ?? "") : "");
    // The scripted demo is a stand-in: while it's the saved choice, the start screen keeps offering the Agent step.
    const s = new AgentSettings(store, env, stored, { agent, provider, model }, !envAgent && (!hasFile || stored.agent === "fake"));
    const base = env.PAIRSPECTIVE_BASE_URL?.trim();
    if (base && BASE_URL_PROVIDERS.has(provider)) s.overrides.set(provider, { baseUrl: base });
    return s;
  }

  get firstRun(): boolean {
    return this._firstRun;
  }

  get configPath(): string {
    return this.store.file;
  }

  selection(): AgentSelection {
    return { ...this.sel };
  }

  /** The settings `provider` runs with: entered/saved values over the environment. */
  settingsFor(provider: ProviderId): ProviderSettings {
    const out: ProviderSettings = {};
    const saved = this.stored.providers?.[provider] ?? {};
    const over = this.overrides.get(provider) ?? {};
    for (const f of PROVIDER_FIELDS[provider]) {
      if (f.key === "apiKey") continue;
      const v = over[f.key] ?? saved[f.key] ?? envValue(provider, f.key, this.env);
      if (v) out[f.key] = v;
    }
    const key = this.sessionKeys.get(provider) ?? saved.apiKey ?? envValue(provider, "apiKey", this.env);
    if (key) out.apiKey = key;
    return out;
  }

  keySource(provider: ProviderId): KeySource {
    if (this.sessionKeys.has(provider)) return "session";
    if (this.stored.providers?.[provider]?.apiKey) return "saved";
    return envValue(provider, "apiKey", this.env) ? "env" : null;
  }

  /** The current choice, with its settings (and key). */
  resolved(): ResolvedAgent {
    return { ...this.sel, settings: this.settingsFor(this.sel.provider) };
  }

  /** A candidate choice merged over the current settings, without saving it (Test connection). */
  preview(choice: AgentChoice): ResolvedAgent {
    const settings = this.settingsFor(choice.provider);
    for (const [k, v] of Object.entries(choice.fields ?? {}) as [ProviderFieldKey, string | undefined][]) {
      if (!PROVIDER_FIELDS[choice.provider].some((f) => f.key === k)) continue;
      const t = v?.trim();
      if (k === "apiKey") {
        if (t) settings.apiKey = t;
      } else if (t) settings[k] = t;
      else delete settings[k];
    }
    return { agent: choice.agent, provider: choice.provider, model: choice.model?.trim() ?? "", settings };
  }

  /** The navigator's choice: applied for the next session and saved. */
  async choose(choice: AgentChoice): Promise<void> {
    if (!isAgentKind(choice.agent) || !isProviderFor(choice.agent, choice.provider)) throw new Error("Unknown agent or provider.");
    const p = choice.provider;
    const providers = { ...(this.stored.providers ?? {}) };
    const saved: ProviderSettings = { ...(providers[p] ?? {}) };
    const over = this.overrides.get(p);
    for (const f of PROVIDER_FIELDS[p]) {
      if (!(f.key in (choice.fields ?? {}))) continue;
      const v = choice.fields?.[f.key]?.trim() ?? "";
      if (f.key === "apiKey") {
        if (!v) continue;
        this.sessionKeys.delete(p);
        delete saved.apiKey;
        if (choice.rememberKey) saved.apiKey = v;
        else this.sessionKeys.set(p, v);
        continue;
      }
      if (over) delete over[f.key];
      // Values the env already supplies aren't copied into the file.
      if (v && v !== envValue(p, f.key, this.env)) saved[f.key] = v;
      else delete saved[f.key];
    }
    // Remembering an already-entered key moves it to the file; unticking it forgets the saved one.
    if (choice.rememberKey === true && this.sessionKeys.has(p) && !choice.fields?.apiKey) {
      saved.apiKey = this.sessionKeys.get(p);
      this.sessionKeys.delete(p);
    } else if (choice.rememberKey === false && saved.apiKey && !choice.fields?.apiKey) {
      this.sessionKeys.set(p, saved.apiKey);
      delete saved.apiKey;
    }
    if (Object.keys(saved).length) providers[p] = saved;
    else delete providers[p];
    this.sel = { agent: choice.agent, provider: p, model: choice.model?.trim() ?? "" };
    this.stored = { agent: this.sel.agent, provider: p, model: this.sel.model, providers };
    this._firstRun = false;
    await this.store.save(this.stored);
  }

  /** Forgets the saved choice and every entered or saved key: back to first run (env values still apply). */
  async reset(): Promise<void> {
    this.sessionKeys.clear();
    this.overrides.clear();
    this.stored = {};
    this.sel = { agent: "copilot", provider: "github", model: "" };
    this._firstRun = true;
    await this.store.clear();
  }

  /** What the start screen shows: options, readiness, masked keys. Never a key. */
  publicState(det: Detection): AgentSetupState {
    // The scripted demo is always offered last: it works with nothing set up.
    const kinds: AgentKind[] = ["api", "copilot", "claude", "openai", "fake"];
    const options = kinds.map((kind) => {
      const providers: ProviderStatus[] = AGENT_PROVIDERS[kind].map((id) => {
        const s = this.settingsFor(id);
        const r = providerReadiness(id, s, this.env, det);
        const { apiKey, ...values } = s;
        return {
          id,
          // The LLM API mode has presets for Ollama, LM Studio, OpenRouter and Groq: "compatible" is for the rest.
          label: kind === "api" && id === "compatible" ? "Other OpenAI-compatible server" : PROVIDER_LABELS[id],
          ready: r.ready,
          detail: r.detail,
          ...(r.fix ? { fix: r.fix } : {}),
          docs: providerDocs(kind, id),
          fields: PROVIDER_FIELDS[id],
          values,
          ...(apiKey ? { maskedKey: maskKey(apiKey) } : {}),
          keySource: this.keySource(id),
          ...(r.suggestedBaseUrl ? { suggestedBaseUrl: r.suggestedBaseUrl } : {}),
        };
      });
      return { kind, label: AGENT_LABELS[kind], ready: providers.some((p) => p.ready), providers };
    });
    let current = this.selection();
    // Nothing chosen yet: pre-select the best option that is ready, else the scripted demo.
    if (this._firstRun) current = preselect(options);
    return { current, firstRun: this._firstRun, options, configPath: tildify(this.store.file) };
  }
}

/**
 * The first-run pick: a Copilot login that already works, then the Claude Agent SDK (an
 * Anthropic key, Bedrock or Vertex credentials), then an API key in the environment (LLM
 * API mode), then a running Ollama / LM Studio (or a configured compatible server), then any
 * other ready option, else the demo.
 */
export function preselect(options: AgentSetupState["options"]): AgentSelection {
  const ready = (agent: AgentKind, provider: ProviderId) => options.find((o) => o.kind === agent)?.providers.find((p) => p.id === provider)?.ready;
  const env = (agent: AgentKind, provider: ProviderId) => options.find((o) => o.kind === agent)?.providers.find((p) => p.id === provider)?.keySource === "env";
  const pick = (agent: AgentKind, provider: ProviderId): AgentSelection => ({ agent, provider, model: "" });
  if (ready("copilot", "github")) return pick("copilot", "github");
  for (const p of ["anthropic", "bedrock", "vertex"] as ProviderId[]) if (ready("claude", p)) return pick("claude", p);
  for (const p of API_KEY_PROVIDERS) if (ready("api", p) && env("api", p)) return pick("api", p);
  for (const p of ["ollama", "lmstudio", "compatible"] as ProviderId[]) if (ready("api", p)) return pick("api", p);
  for (const o of options) {
    const p = o.kind === "fake" ? undefined : o.providers.find((x) => x.ready);
    if (p) return pick(o.kind, p.id);
  }
  return pick("fake", "fake");
}

function tildify(p: string): string {
  const home = os.homedir();
  return p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}
