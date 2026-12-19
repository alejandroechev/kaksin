import { CUSTOM_TOOLS } from "../src/server/agent/gating";
import { describe, expect, it } from "vitest";
import { createCopilotAgentFactory, type CopilotClientLike } from "../src/server/agent/copilotAgent";
import { ResumeUnavailable, type AgentHooks } from "../src/server/agent/types";

/** A stand-in Copilot client: records the session configs; `resumeSession` knows only `known` ids. */
function fakeClient(known: string[] = []) {
  const created: any[] = [];
  const resumed: { id: string; config: any }[] = [];
  const session = (id: string) => ({
    sessionId: id,
    on: () => () => {},
    send: async () => "msg",
    abort: async () => {},
    disconnect: async () => {},
  });
  const client: CopilotClientLike = {
    listModels: async () => [],
    createSession: (async (config: any) => (created.push(config), session("new-1"))) as any,
    resumeSession: (async (id: string, config: any) => {
      if (!known.includes(id)) throw new Error(`Session not found: ${id}`);
      resumed.push({ id, config });
      return session(id);
    }) as any,
    stop: async () => {},
  };
  return { client, created, resumed };
}

const hooks: AgentHooks = { tools: {} as never, onTurnEnd() {}, onText() {}, onToolNote() {}, onError() {} };

describe("Copilot backend: resume", () => {
  it("the handle is the Copilot session id; resuming passes it with the same config (the driver rules re-supplied)", async () => {
    const f = fakeClient(["new-1"]);
    const factory = createCopilotAgentFactory({ client: async () => f.client });
    const agent = await factory.create({ workspace: "/ws", model: "gpt-x", hooks });
    expect(agent.resumeHandle!()).toEqual({ sessionId: "new-1" });
    const again = await factory.create({ workspace: "/ws", model: "gpt-x", hooks, resume: { sessionId: "new-1" } });
    expect(again.resumeHandle!()).toEqual({ sessionId: "new-1" });
    const cfg = f.resumed[0]!.config;
    expect(f.resumed[0]!.id).toBe("new-1");
    expect(cfg.systemMessage.content).toContain("You are Kaksin, the DRIVER");
    expect(cfg.availableTools).toEqual(f.created[0].availableTools);
    expect(cfg.tools.map((t: any) => t.name)).toEqual([...CUSTOM_TOOLS]);
    expect(cfg.workingDirectory).toBe("/ws");
    expect(typeof cfg.hooks.onPreToolUse).toBe("function");
  });

  it("a session Copilot no longer has can't be resumed (the caller starts fresh)", async () => {
    const f = fakeClient([]);
    const factory = createCopilotAgentFactory({ client: async () => f.client });
    await expect(factory.create({ workspace: "/ws", model: "m", hooks, resume: { sessionId: "gone" } })).rejects.toThrow(ResumeUnavailable);
    await expect(factory.create({ workspace: "/ws", model: "m", hooks, resume: { sessionId: "gone" } })).rejects.toThrow(/Session not found: gone/);
    await expect(factory.create({ workspace: "/ws", model: "m", hooks, resume: null })).rejects.toThrow(ResumeUnavailable);
  });
});

describe("Copilot backend: read_board's snapshot", () => {
  it("returns the sketch's PNG as an image the model receives (binaryResultsForLlm); text alone when there's none", async () => {
    const { buildTools } = await import("../src/server/agent/copilotAgent");
    let image: { data: string; mimeType: string } | undefined = { data: "iVBORw0KGgo=", mimeType: "image/png" };
    const host = { readBoardRich: async () => ({ text: "Sketch board", ...(image ? { image } : {}) }) };
    const tools = buildTools({ workspace: "/ws", model: "m", hooks: { ...hooks, tools: host as never } });
    const read = tools.find((t: any) => t.name === "read_board") as any;
    expect(await read.handler({ board: "login" })).toEqual({ textResultForLlm: "Sketch board", binaryResultsForLlm: [{ data: "iVBORw0KGgo=", mimeType: "image/png", type: "image" }], resultType: "success" });
    image = undefined;
    expect(await read.handler({ board: "login" })).toBe("Sketch board");
  });
});
