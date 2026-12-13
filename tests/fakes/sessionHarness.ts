import fs from "node:fs/promises";
import path from "node:path";
import { PauseGate, realClock, type Clock } from "../../src/server/core/clock";
import { PairSession } from "../../src/server/session";
import type { AgentFactory } from "../../src/server/agent/types";
import type { AgentStatus, ServerMessage, TranscriptRole } from "../../src/shared/protocol";

/** Real time, 20× faster, so spoken text (read-time delays when muted) doesn't slow tests down. */
export const fastClock: Clock = { now: () => Date.now(), sleep: (ms, signal) => realClock.sleep(ms / 20, signal) };

export async function makeWorkspace(name: string): Promise<string> {
  const ws = path.resolve(".test-workspaces", `${name}-${process.pid}-${Date.now()}`);
  await fs.mkdir(ws, { recursive: true });
  await fs.writeFile(path.join(ws, "package.json"), '{ "type": "commonjs" }\n');
  return ws;
}

/** A real PairSession (ToolHost, router, gate) driven by `factory`, recording what the UI would see. */
export function sessionHarness(ws: string, factory: AgentFactory, model: string, opts: { speed?: number } = {}) {
  const messages: ServerMessage[] = [];
  const transcript: Array<{ role: TranscriptRole; text: string }> = [];
  const statuses: AgentStatus[] = [];
  const gate = new PauseGate();
  const session = new PairSession({
    info: { id: "test-session", title: "test", workspace: ws, workspaceLabel: ws, model, task: "an adder", agentKind: factory.kind },
    factory,
    gate,
    settings: () => ({ speed: opts.speed ?? 0, muted: true }),
    hasListeners: () => false,
    clock: fastClock,
    ui: {
      broadcast: (m) => messages.push(m),
      setStatus: (s) => statuses.push(s),
      transcript: (role, text) => transcript.push({ role, text }),
      filesChanged: () => {},
    },
  });
  const toolResults = () => messages.filter((m): m is Extract<ServerMessage, { type: "tool_result" }> => m.type === "tool_result");
  return { session, gate, messages, transcript, statuses, toolResults };
}

export async function waitFor(cond: () => boolean | Promise<boolean>, ms = 30_000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function exists(p: string): Promise<boolean> {
  return fs
    .access(p)
    .then(() => true)
    .catch(() => false);
}
