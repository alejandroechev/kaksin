import { describe, expect, it } from "vitest";
import { agentSummary, initialChoice, keyPlaceholder, nothingReady } from "../src/client/agentView";
import type { AgentSetupState, ProviderStatus } from "../src/shared/agents";

const prov = (id: ProviderStatus["id"], ready: boolean, extra: Partial<ProviderStatus> = {}): ProviderStatus => ({
  id,
  label: id,
  ready,
  detail: "",
  docs: "",
  fields: [],
  values: {},
  keySource: null,
  ...extra,
});

const state = (current: AgentSetupState["current"], firstRun = false): AgentSetupState => ({
  current,
  firstRun,
  configPath: "~/.pairpilot/config.json",
  options: [
    { kind: "copilot", label: "GitHub Copilot", ready: false, providers: [prov("github", false)] },
    { kind: "claude", label: "Claude Agent SDK", ready: true, providers: [prov("anthropic", false), prov("bedrock", true, { keySource: null })] },
    { kind: "openai", label: "OpenAI Agents SDK", ready: true, providers: [prov("openai", true, { keySource: "saved", maskedKey: "••••abcd" }), prov("azure", false), prov("compatible", true)] },
  ],
});

describe("the Agent step's draft", () => {
  it("starts from the current choice", () => {
    expect(initialChoice(state({ agent: "openai", provider: "openai", model: "gpt-x" }))).toEqual({ agent: "openai", provider: "openai", model: "gpt-x", fields: {}, rememberKey: true });
  });

  it("switching SDK picks its first ready provider, with no model", () => {
    const d = initialChoice(state({ agent: "openai", provider: "openai", model: "gpt-x" }), { agent: "claude" });
    expect(d).toMatchObject({ agent: "claude", provider: "bedrock", model: "", rememberKey: false });
  });

  it("keeps an edit that still applies", () => {
    const d = initialChoice(state({ agent: "openai", provider: "openai", model: "" }), { agent: "openai", provider: "compatible", model: "llama3.2", fields: { baseUrl: "http://x" } });
    expect(d).toMatchObject({ provider: "compatible", model: "llama3.2", fields: { baseUrl: "http://x" } });
  });
});

describe("Agent step text", () => {
  it("summarises SDK, provider and model", () => {
    expect(agentSummary(state({ agent: "claude", provider: "anthropic", model: "claude-sonnet-5-5" }))).toBe("Claude Agent SDK · Anthropic API · claude-sonnet-5-5");
    expect(agentSummary(state({ agent: "copilot", provider: "github", model: "" }))).toBe("GitHub Copilot · default model");
    expect(agentSummary(state({ agent: "openai", provider: "compatible", model: "llama3.2" }))).toBe("OpenAI Agents SDK · OpenAI-compatible · llama3.2");
  });

  it("the scripted demo needs no model", () => {
    expect(agentSummary(state({ agent: "fake", provider: "fake", model: "" }))).toBe("Scripted demo · no model needed");
  });

  it("knows when no real SDK is ready (only the demo works)", () => {
    expect(nothingReady(state({ agent: "copilot", provider: "github", model: "" }))).toBe(false);
    const none = state({ agent: "fake", provider: "fake", model: "" });
    none.options = none.options.map((o) => ({ ...o, ready: false }));
    none.options.push({ kind: "fake", label: "Scripted demo", ready: true, providers: [prov("fake", true)] });
    expect(nothingReady(none)).toBe(true);
  });

  it("shows only a masked key and its source", () => {
    expect(keyPlaceholder({ maskedKey: "••••abcd", keySource: "env" }, "OPENAI_API_KEY")).toBe("••••abcd (from OPENAI_API_KEY) — type to replace");
    expect(keyPlaceholder({ maskedKey: "••••abcd", keySource: "session" })).toBe("••••abcd (this session) — type to replace");
    expect(keyPlaceholder({ keySource: null }, "ANTHROPIC_API_KEY")).toBe("paste a key, or set ANTHROPIC_API_KEY");
  });
});
