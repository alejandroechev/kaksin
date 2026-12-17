import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentSettings, ConfigStore } from "../src/server/agent/agentSettings";
import { detectEnvironment, providerReadiness } from "../src/server/agent/detect";

const ROOT = path.resolve(".test-workspaces");
let dir: string;
let n = 0;
const SECRET = "sk-ant-FAKE-SECRET-abcdefghijklmnop-9z8y";

beforeEach(async () => {
  dir = path.join(ROOT, `config-${process.pid}-${++n}`, ".pairspective");
});
afterEach(async () => {
  await fs.rm(path.dirname(dir), { recursive: true, force: true });
});

const mode = async (p: string) => (await fs.stat(p)).mode & 0o777;

describe("the config store", () => {
  it("creates ~/.pairspective with mode 0700 and config.json with mode 0600", async () => {
    const store = new ConfigStore(dir);
    await store.save({ agent: "claude", provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(await mode(dir)).toBe(0o700);
    expect(await mode(store.file)).toBe(0o600);
    expect(await store.load()).toEqual({ agent: "claude", provider: "anthropic", model: "claude-sonnet-5-5" });
  });

  it("tightens the mode of an existing, too-open file", async () => {
    await fs.mkdir(dir, { recursive: true, mode: 0o755 });
    await fs.writeFile(path.join(dir, "config.json"), "{}", { mode: 0o644 });
    const store = new ConfigStore(dir);
    await store.save({ agent: "openai" });
    expect(await mode(store.file)).toBe(0o600);
    expect(await mode(dir)).toBe(0o700);
  });

  it("a missing or broken file loads as nothing", async () => {
    expect(await new ConfigStore(dir).load()).toBeUndefined();
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "config.json"), "{nope");
    expect(await new ConfigStore(dir).load()).toBeUndefined();
  });
});

describe("agent settings: env seeds, the navigator chooses", () => {
  it("first run: nothing saved and no PAIRSPECTIVE_AGENT → Copilot, flagged first run", async () => {
    const s = await AgentSettings.open(new ConfigStore(dir), {});
    expect(s.selection()).toEqual({ agent: "copilot", provider: "github", model: "" });
    expect(s.firstRun).toBe(true);
  });

  it("nothing ready on first run: the scripted demo is offered and pre-selected; a saved demo keeps the Agent step open", async () => {
    const det = await detectEnvironment({ env: {}, probe: async () => false, copilot: async () => ({ ok: false, error: "no" }), exists: async () => false });
    const store = new ConfigStore(dir);
    const s = await AgentSettings.open(store, {});
    const state = s.publicState(det);
    expect(state.options.map((o) => o.kind)).toEqual(["api", "copilot", "claude", "openai", "fake"]);
    expect(state.current).toEqual({ agent: "fake", provider: "fake", model: "" });
    await s.choose({ agent: "fake", provider: "fake" });
    expect((await AgentSettings.open(store, {})).firstRun).toBe(true);
    expect((await AgentSettings.open(store, { PAIRSPECTIVE_AGENT: "fake" })).firstRun).toBe(false);
  });

  it("reset() forgets the choice and the keys (back to first run)", async () => {
    const store = new ConfigStore(dir);
    const s = await AgentSettings.open(store, {});
    await s.choose({ agent: "openai", provider: "openai", fields: { apiKey: SECRET }, rememberKey: true });
    await s.reset();
    expect(s.firstRun).toBe(true);
    expect(s.selection()).toEqual({ agent: "copilot", provider: "github", model: "" });
    expect(s.resolved().settings.apiKey).toBeUndefined();
    expect(await store.load()).toBeUndefined();
  });

  it("PAIRSPECTIVE_AGENT / PROVIDER / MODEL / BASE_URL override the saved choice (headless use)", async () => {
    const store = new ConfigStore(dir);
    await store.save({ agent: "claude", provider: "anthropic", model: "claude-opus-5-5" });
    const s = await AgentSettings.open(store, { PAIRSPECTIVE_AGENT: "openai", PAIRSPECTIVE_PROVIDER: "compatible", PAIRSPECTIVE_MODEL: "llama3.2", PAIRSPECTIVE_BASE_URL: "http://localhost:11434/v1" });
    expect(s.selection()).toEqual({ agent: "openai", provider: "compatible", model: "llama3.2" });
    expect(s.firstRun).toBe(false);
    expect(s.resolved().settings.baseUrl).toBe("http://localhost:11434/v1");
  });

  it("picks the provider the env points at (Bedrock / Vertex flags, Azure endpoint)", async () => {
    expect((await AgentSettings.open(new ConfigStore(dir), { PAIRSPECTIVE_AGENT: "claude", CLAUDE_CODE_USE_BEDROCK: "1" })).selection().provider).toBe("bedrock");
    expect((await AgentSettings.open(new ConfigStore(dir), { PAIRSPECTIVE_AGENT: "claude", CLAUDE_CODE_USE_VERTEX: "1" })).selection().provider).toBe("vertex");
    expect((await AgentSettings.open(new ConfigStore(dir), { PAIRSPECTIVE_AGENT: "openai", AZURE_OPENAI_ENDPOINT: "https://x.openai.azure.com" })).selection().provider).toBe("azure");
    expect((await AgentSettings.open(new ConfigStore(dir), { PAIRSPECTIVE_AGENT: "claude" })).selection().provider).toBe("anthropic");
  });

  it("a key entered without 'Remember key' stays in memory, never in the file", async () => {
    const store = new ConfigStore(dir);
    const s = await AgentSettings.open(store, {});
    await s.choose({ agent: "claude", provider: "anthropic", model: "claude-sonnet-5-5", fields: { apiKey: SECRET } });
    expect(s.resolved().settings.apiKey).toBe(SECRET);
    expect(s.keySource("anthropic")).toBe("session");
    const raw = await fs.readFile(store.file, "utf8");
    expect(raw).not.toContain(SECRET);
    expect(JSON.parse(raw)).toMatchObject({ agent: "claude", provider: "anthropic", model: "claude-sonnet-5-5" });
    // A restart doesn't have it.
    const again = await AgentSettings.open(store, {});
    expect(again.resolved().settings.apiKey).toBeUndefined();
    expect(again.firstRun).toBe(false);
  });

  it("'Remember key' saves it (0600); an empty key field keeps the current one", async () => {
    const store = new ConfigStore(dir);
    const s = await AgentSettings.open(store, {});
    await s.choose({ agent: "claude", provider: "anthropic", fields: { apiKey: SECRET, baseUrl: "http://127.0.0.1:9" }, rememberKey: true });
    expect(await fs.readFile(store.file, "utf8")).toContain(SECRET);
    expect(await mode(store.file)).toBe(0o600);
    await s.choose({ agent: "claude", provider: "anthropic", fields: { apiKey: "", baseUrl: "http://127.0.0.1:10" }, rememberKey: true });
    const again = await AgentSettings.open(store, {});
    expect(again.resolved().settings).toMatchObject({ apiKey: SECRET, baseUrl: "http://127.0.0.1:10" });
    expect(again.keySource("anthropic")).toBe("saved");
  });

  it("unticking 'Remember key' for an entered key removes a saved one", async () => {
    const store = new ConfigStore(dir);
    const s = await AgentSettings.open(store, {});
    await s.choose({ agent: "openai", provider: "openai", fields: { apiKey: SECRET }, rememberKey: true });
    await s.choose({ agent: "openai", provider: "openai", fields: { apiKey: `${SECRET}-2` }, rememberKey: false });
    expect(await fs.readFile(store.file, "utf8")).not.toContain(SECRET);
    expect(s.resolved().settings.apiKey).toBe(`${SECRET}-2`);
  });

  it("the env key is used when nothing else is set, and reported as env", async () => {
    const s = await AgentSettings.open(new ConfigStore(dir), { PAIRSPECTIVE_AGENT: "openai", OPENAI_API_KEY: SECRET });
    expect(s.resolved().settings.apiKey).toBe(SECRET);
    expect(s.keySource("openai")).toBe("env");
  });

  it("the public state carries masked keys only", async () => {
    const s = await AgentSettings.open(new ConfigStore(dir), { ANTHROPIC_API_KEY: SECRET, OPENAI_API_KEY: `${SECRET}-o`, AZURE_OPENAI_API_KEY: `${SECRET}-az` });
    await s.choose({ agent: "openai", provider: "compatible", fields: { apiKey: `${SECRET}-c`, baseUrl: "http://127.0.0.1:1/v1" } });
    const state = s.publicState(await detectEnvironment({ env: {}, probe: async () => false, copilot: async () => ({ ok: false, error: "not checked" }), exists: async () => false }));
    const json = JSON.stringify(state);
    expect(json).not.toContain(SECRET);
    expect(json).not.toContain("SECRET");
    const anthropic = state.options.find((o) => o.kind === "claude")!.providers.find((p) => p.id === "anthropic")!;
    expect(anthropic.maskedKey).toBe(`••••${SECRET.slice(-4)}`);
    expect(anthropic.keySource).toBe("env");
    expect(anthropic.ready).toBe(true);
  });
});

describe("the LLM API mode: env, presets and pre-selection", () => {
  const det = (over: Partial<import("../src/server/agent/detect").Detection> = {}) => ({ copilot: { ok: false, error: "no" }, local: [], awsCredentials: false, gcpCredentials: false, ...over });

  it("PAIRSPECTIVE_AGENT=api picks the provider whose key is set, and takes Gemini, OpenRouter and Groq keys from their env vars", async () => {
    const open = (env: Record<string, string>) => AgentSettings.open(new ConfigStore(dir), { PAIRSPECTIVE_AGENT: "api", ...env });
    expect((await open({ GEMINI_API_KEY: "g" })).selection()).toEqual({ agent: "api", provider: "gemini", model: "" });
    expect((await open({ GOOGLE_API_KEY: "g2" })).resolved().settings.apiKey).toBe("g2");
    expect((await open({ OPENROUTER_API_KEY: "o" })).selection().provider).toBe("openrouter");
    expect((await open({ GROQ_API_KEY: "q" })).resolved().settings.apiKey).toBe("q");
    expect((await open({})).selection().provider).toBe("ollama");
    const s = await open({ PAIRSPECTIVE_PROVIDER: "lmstudio", PAIRSPECTIVE_MODEL: "qwen", PAIRSPECTIVE_BASE_URL: "http://box:1234/v1" });
    expect(s.selection()).toEqual({ agent: "api", provider: "lmstudio", model: "qwen" });
    expect(s.resolved().settings.baseUrl).toBe("http://box:1234/v1");
  });

  it("the two modes come first: LLM API, then the agent SDKs, then the demo; LLM API docs link to their own section", async () => {
    const s = await AgentSettings.open(new ConfigStore(dir), {});
    const state = s.publicState(det());
    expect(state.options.map((o) => o.kind)).toEqual(["api", "copilot", "claude", "openai", "fake"]);
    expect(state.options[0]!.providers.map((p) => p.id)).toEqual(["anthropic", "openai", "gemini", "ollama", "lmstudio", "openrouter", "groq", "azure", "compatible"]);
    expect(state.options[0]!.providers[0]!.docs).toMatch(/#llm-api$/);
    expect(state.options[0]!.providers.at(-1)!.label).toBe("Other OpenAI-compatible server");
    expect(state.options[2]!.providers[0]!.docs).toMatch(/#claude-agent-sdk$/);
  });

  it("first run pre-selects the best ready option: a working Copilot login, then Claude, then an env key (LLM API), then a local server, else the demo", async () => {
    const first = async (env: Record<string, string>, d = det()) => (await AgentSettings.open(new ConfigStore(dir), env)).publicState(d).current;
    expect(await first({ OPENAI_API_KEY: "k" }, det({ copilot: { ok: true, models: 3 } }))).toEqual({ agent: "copilot", provider: "github", model: "" });
    expect(await first({ OPENAI_API_KEY: "k" })).toEqual({ agent: "api", provider: "openai", model: "" });
    expect(await first({ ANTHROPIC_API_KEY: "k", GEMINI_API_KEY: "g" })).toEqual({ agent: "claude", provider: "anthropic", model: "" });
    expect(await first({ ANTHROPIC_API_KEY: "k" }, det({ copilot: { ok: true, models: 3 } }))).toEqual({ agent: "copilot", provider: "github", model: "" });
    expect(await first({ GEMINI_API_KEY: "g" })).toEqual({ agent: "api", provider: "gemini", model: "" });
    expect(await first({ GROQ_API_KEY: "k" }, det({ local: [{ name: "Ollama", baseUrl: "http://localhost:11434/v1" }] }))).toEqual({ agent: "api", provider: "groq", model: "" });
    expect(await first({}, det({ local: [{ name: "Ollama", baseUrl: "http://localhost:11434/v1" }] }))).toEqual({ agent: "api", provider: "ollama", model: "" });
    expect(await first({}, det({ local: [{ name: "LM Studio", baseUrl: "http://localhost:1234/v1" }] }))).toEqual({ agent: "api", provider: "lmstudio", model: "" });
    expect(await first({ AWS_REGION: "us-east-1" }, det({ awsCredentials: true }))).toEqual({ agent: "claude", provider: "bedrock", model: "" });
    expect(await first({ AWS_REGION: "us-east-1", OPENAI_API_KEY: "k" }, det({ awsCredentials: true }))).toEqual({ agent: "claude", provider: "bedrock", model: "" });
    expect(await first({})).toEqual({ agent: "fake", provider: "fake", model: "" });
  });
});

describe("readiness detection", () => {
  const none = { env: {}, probe: async () => false, copilot: async () => ({ ok: false, error: "copilot: not logged in" }), exists: async () => false };

  it("Copilot is ready when listing its models works", async () => {
    const ok = await detectEnvironment({ ...none, copilot: async () => ({ ok: true, models: 3 }) });
    expect(providerReadiness("github", {}, {}, ok).ready).toBe(true);
    const bad = providerReadiness("github", {}, {}, await detectEnvironment(none));
    expect(bad.ready).toBe(false);
    expect(bad.detail).toContain("not logged in");
    expect(bad.fix).toMatch(/copilot/i);
  });

  it("finds a local Ollama or LM Studio and suggests its base URL", async () => {
    const det = await detectEnvironment({ ...none, probe: async (url: string) => url.includes("11434") });
    expect(det.local).toEqual([{ name: "Ollama", baseUrl: "http://localhost:11434/v1" }]);
    const r = providerReadiness("compatible", {}, {}, det);
    expect(r.ready).toBe(true);
    expect(r.suggestedBaseUrl).toBe("http://localhost:11434/v1");
    expect(r.detail).toContain("Ollama");
  });

  it("key-based providers need a key; Azure also an endpoint", () => {
    const det = { copilot: { ok: false }, local: [], awsCredentials: false, gcpCredentials: false };
    expect(providerReadiness("anthropic", {}, {}, det).ready).toBe(false);
    expect(providerReadiness("anthropic", { apiKey: "k" }, {}, det).ready).toBe(true);
    expect(providerReadiness("openai", {}, {}, det).fix).toMatch(/OPENAI_API_KEY/);
    expect(providerReadiness("azure", { apiKey: "k" }, {}, det).ready).toBe(false);
    expect(providerReadiness("azure", { apiKey: "k", endpoint: "https://x" }, {}, det).ready).toBe(true);
  });

  it("LLM API presets: key providers need a key; Ollama and LM Studio must be running (or have a base URL)", () => {
    const none = { copilot: { ok: false }, local: [], awsCredentials: false, gcpCredentials: false };
    for (const p of ["gemini", "openrouter", "groq"] as const) {
      expect(providerReadiness(p, {}, {}, none).ready).toBe(false);
      expect(providerReadiness(p, { apiKey: "k" }, {}, none).ready).toBe(true);
    }
    expect(providerReadiness("gemini", {}, {}, none).fix).toMatch(/GEMINI_API_KEY.*aistudio/);
    expect(providerReadiness("ollama", {}, {}, none)).toMatchObject({ ready: false, fix: expect.stringMatching(/ollama pull/) });
    const withOllama = { ...none, local: [{ name: "Ollama", baseUrl: "http://localhost:11434/v1" }] };
    expect(providerReadiness("ollama", {}, {}, withOllama)).toMatchObject({ ready: true, detail: expect.stringContaining("running") });
    expect(providerReadiness("lmstudio", {}, {}, withOllama).ready).toBe(false);
    expect(providerReadiness("lmstudio", { baseUrl: "http://box:1234/v1" }, {}, none).ready).toBe(true);
  });

  it("Bedrock needs AWS credentials and a region; Vertex ADC, a project and a region", async () => {
    const det = await detectEnvironment({ ...none, env: { AWS_PROFILE: "dev" }, exists: async (p: string) => p.endsWith("application_default_credentials.json") });
    expect(det.awsCredentials).toBe(true);
    expect(det.gcpCredentials).toBe(true);
    expect(providerReadiness("bedrock", {}, {}, det).ready).toBe(false);
    expect(providerReadiness("bedrock", { region: "us-east-1" }, {}, det).ready).toBe(true);
    expect(providerReadiness("vertex", { project: "p" }, {}, det).ready).toBe(false);
    expect(providerReadiness("vertex", { project: "p", region: "us-east5" }, {}, det).ready).toBe(true);
  });
});
