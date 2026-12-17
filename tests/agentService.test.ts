import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startApp, type RunningApp } from "../src/server/app";
import { AgentSettings, ConfigStore } from "../src/server/agent/agentSettings";
import { AgentService } from "../src/server/agent/service";
import type { AgentFactory } from "../src/server/agent/types";
import type { Detection } from "../src/server/agent/detect";
import type { AgentSetupState, AgentTestResult } from "../src/shared/agents";
import { startFakeOpenAI, type FakeOpenAI } from "./fakes/fakeOpenAI";

const ROOT = path.resolve(".test-workspaces");
const SECRET = "sk-test-SECRET-0123456789abcdef";
const det: Detection = { copilot: { ok: false, error: "not checked" }, local: [], awsCredentials: false, gcpCredentials: false };
let dir: string;
let n = 0;
let app: RunningApp | undefined;
let fake: FakeOpenAI | undefined;

beforeEach(() => {
  dir = path.join(ROOT, `svc-${process.pid}-${++n}`);
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await fake?.close();
  fake = undefined;
  await fs.rm(dir, { recursive: true, force: true });
});

const fakeFactory = (kind: AgentFactory["kind"], models: string[]): AgentFactory => ({
  kind,
  defaultModel: models[0] ?? "",
  listModels: async () => models.map((id) => ({ id, name: id })),
  create: async () => {
    throw new Error("not used");
  },
  shutdown: async () => {},
});

async function serve(env: Record<string, string> = {}) {
  const settings = await AgentSettings.open(new ConfigStore(path.join(dir, "cfg")), env);
  const agents = new AgentService(settings, { detect: async () => det });
  app = await startApp({ port: 0, agents, workspaceRoot: path.join(dir, "ws"), staticDir: path.join(dir, "none") });
  return { agents, settings };
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-pairspective-token": app!.token, ...headers }, body: JSON.stringify(body) });

describe("the agent API: choose and test the driver from the start screen", () => {
  it("GET /api/agent lists the three SDKs and their providers, first run flagged", async () => {
    await serve();
    const state = (await (await fetch(`${app!.url}/api/agent`, { headers: { "x-pairspective-token": app!.token } })).json()) as AgentSetupState;
    expect(state.firstRun).toBe(true);
    expect(state.options.map((o) => o.kind)).toEqual(["api", "copilot", "claude", "openai", "fake"]);
    expect(state.options[2]!.providers.map((p) => p.id)).toEqual(["anthropic", "bedrock", "vertex"]);
    expect(state.options[3]!.providers.map((p) => p.id)).toEqual(["openai", "azure", "compatible"]);
    expect(state.configPath).toContain("config.json");
  });

  it("Test connection lists the real SDK client's models from a fake server, and reports the provider's error text", async () => {
    fake = await startFakeOpenAI({ script: [], models: ["llama3.2", "qwen2.5-coder"], requireKey: SECRET });
    await serve();
    const ok = (await (await post(`${app!.url}/api/agent/test`, { agent: "openai", provider: "compatible", fields: { baseUrl: fake.url, apiKey: SECRET } })).json()) as AgentTestResult;
    expect(ok).toMatchObject({ ok: true, models: [{ id: "llama3.2" }, { id: "qwen2.5-coder" }] });
    const bad = (await (await post(`${app!.url}/api/agent/test`, { agent: "openai", provider: "compatible", fields: { baseUrl: fake.url, apiKey: "wrong" } })).json()) as AgentTestResult;
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("Incorrect API key provided");
  });

  it("saving switches the backend for the next session: clients hear the new agent and its models; keys never come back", async () => {
    const { agents } = await serve();
    const ws = new WebSocket(`${app!.url.replace("http", "ws")}/ws?token=${app!.token}`);
    const frames: string[] = [];
    ws.on("message", (d) => frames.push(String(d)));
    await new Promise((r) => ws.once("open", r));
    fake = await startFakeOpenAI({ script: [], models: ["m-one", "m-two"] });
    const res = await post(`${app!.url}/api/agent`, { agent: "openai", provider: "compatible", model: "m-two", fields: { baseUrl: fake.url, apiKey: SECRET } });
    const state = (await res.json()) as AgentSetupState;
    expect(state.current).toEqual({ agent: "openai", provider: "compatible", model: "m-two" });
    expect(agents.factory().kind).toBe("openai");
    await new Promise((r) => setTimeout(r, 300));
    const msgs = frames.map((f) => JSON.parse(f));
    expect(msgs.find((m) => m.type === "agent")).toMatchObject({ agentKind: "openai", agentLabel: expect.stringContaining("OpenAI Agents SDK") });
    expect(msgs.filter((m) => m.type === "models").at(-1)).toMatchObject({ defaultModel: "m-two", models: [{ id: "m-one" }, { id: "m-two" }] });
    const all = [...frames, JSON.stringify(state), await (await fetch(`${app!.url}/api/agent`, { headers: { "x-pairspective-token": app!.token } })).text()].join("\n");
    expect(all).not.toContain(SECRET);
    expect(JSON.stringify(state)).toContain("••••cdef");
    ws.close();
  });

  it("first run: nothing is listed (or started) for a backend nobody chose yet, and no error shows", async () => {
    const settings = await AgentSettings.open(new ConfigStore(path.join(dir, "cfg")), {});
    let listed = 0;
    const agents = new AgentService(settings, { detect: async () => det, build: (r) => ({ ...fakeFactory(r.agent, ["x"]), listModels: async () => (listed++, [{ id: "x", name: "x" }]) }) });
    app = await startApp({ port: 0, agents, workspaceRoot: path.join(dir, "ws"), staticDir: path.join(dir, "none") });
    const ws = new WebSocket(`${app.url.replace("http", "ws")}/ws?token=${app.token}`);
    const frames: string[] = [];
    ws.on("message", (d) => frames.push(String(d)));
    await new Promise((r) => ws.once("open", r));
    await new Promise((r) => setTimeout(r, 200));
    const msgs = frames.map((f) => JSON.parse(f));
    expect(msgs.find((m) => m.type === "models")).toMatchObject({ models: [] });
    expect(msgs.some((m) => m.type === "error")).toBe(false);
    expect(listed).toBe(0);
    await agents.choose({ agent: "fake", provider: "fake" });
    await new Promise((r) => setTimeout(r, 200));
    expect(listed).toBe(1);
    ws.close();
  });

  it("the LLM API mode is labelled by its provider preset (\"LLM API · Ollama\")", async () => {
    const settings = await AgentSettings.open(new ConfigStore(path.join(dir, "cfg")), {});
    const agents = new AgentService(settings, { detect: async () => det, build: (r) => fakeFactory(r.agent, ["qwen"]) });
    app = await startApp({ port: 0, agents, workspaceRoot: path.join(dir, "ws"), staticDir: path.join(dir, "none") });
    const ws = new WebSocket(`${app.url.replace("http", "ws")}/ws?token=${app.token}`);
    const frames: string[] = [];
    ws.on("message", (d) => frames.push(String(d)));
    await new Promise((r) => ws.once("open", r));
    await agents.choose({ agent: "api", provider: "ollama" });
    await new Promise((r) => setTimeout(r, 200));
    expect(frames.map((f) => JSON.parse(f)).find((m) => m.type === "agent")).toMatchObject({ agentKind: "api", agentLabel: "LLM API · Ollama" });
    ws.close();
  });

  it("a session started without a model, right after switching, uses the new backend's listed default (not a guess)", async () => {
    const settings = await AgentSettings.open(new ConfigStore(path.join(dir, "cfg")), {});
    const agents = new AgentService(settings, {
      detect: async () => det,
      build: (r) => ({ ...fakeFactory(r.agent, []), defaultModel: "recommended-but-absent", listModels: async () => (await new Promise((res) => setTimeout(res, 100)), [{ id: "listed-1", name: "listed-1" }]), pickDefault: (ms) => ms[0]!.id }),
    });
    app = await startApp({ port: 0, agents, workspaceRoot: path.join(dir, "ws"), staticDir: path.join(dir, "none") });
    await agents.choose({ agent: "api", provider: "ollama" });
    await app.hub.startSession("an adder", path.join(dir, "ws", "s1"), undefined).catch(() => undefined);
    expect(app.hub.currentSession?.info.model).toBe("listed-1");
  });

  it("refuses cross-site or non-JSON POSTs", async () => {
    await serve();
    expect((await post(`${app!.url}/api/agent`, { agent: "fake", provider: "fake" }, { origin: "https://evil.example" })).status).toBe(403);
    const form = await fetch(`${app!.url}/api/agent`, { method: "POST", headers: { "content-type": "text/plain", "x-pairspective-token": app!.token }, body: '{"agent":"openai","provider":"openai"}' });
    expect(form.status).toBe(403);
    expect((await post(`${app!.url}/api/agent`, { agent: "claude", provider: "azure" })).status).toBe(400);
  });
});

describe("AgentService", () => {
  it("builds the LLM API backend (no SDK) for agent \"api\"", async () => {
    const { buildFactory } = await import("../src/server/agent/service");
    const f = buildFactory({ agent: "api", provider: "gemini", model: "", settings: { apiKey: "k" } });
    expect(f.kind).toBe("api");
    expect(f.defaultModel).toBe("gemini-3-pro-preview");
  });


  it("builds the backend from the saved choice and swaps it on choose()", async () => {
    const settings = await AgentSettings.open(new ConfigStore(path.join(dir, "cfg")), {});
    const built: string[] = [];
    const svc = new AgentService(settings, {
      detect: async () => det,
      build: (r) => (built.push(`${r.agent}/${r.provider}/${r.settings.apiKey ?? ""}`), fakeFactory(r.agent, ["x"])),
    });
    let changed = 0;
    svc.onChange(() => changed++);
    expect(svc.factory().kind).toBe("copilot");
    await svc.choose({ agent: "claude", provider: "anthropic", fields: { apiKey: "k" } });
    expect(svc.factory().kind).toBe("claude");
    expect(changed).toBe(1);
    expect(built).toEqual(["copilot/github/", "claude/anthropic/k"]);
  });

  it("reset() goes back to the first-run backend and tells listeners", async () => {
    const settings = await AgentSettings.open(new ConfigStore(path.join(dir, "cfg")), {});
    const svc = new AgentService(settings, { detect: async () => det, build: (r) => fakeFactory(r.agent, ["x"]) });
    let changed = 0;
    svc.onChange(() => changed++);
    await svc.choose({ agent: "openai", provider: "openai", fields: { apiKey: "k" } });
    await svc.reset();
    expect(svc.factory().kind).toBe("copilot");
    expect(changed).toBe(2);
    expect((await svc.state()).firstRun).toBe(true);
  });

  it("a test that never answers times out with a message", async () => {
    const settings = await AgentSettings.open(new ConfigStore(path.join(dir, "cfg")), {});
    const svc = new AgentService(settings, {
      detect: async () => det,
      testTimeoutMs: 50,
      build: () => ({ ...fakeFactory("openai", []), listModels: () => new Promise(() => {}) }),
    });
    expect(await svc.test({ agent: "openai", provider: "openai" })).toMatchObject({ ok: false, error: expect.stringContaining("No answer") });
  });
});
