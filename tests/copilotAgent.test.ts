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
    expect(cfg.tools.map((t: any) => t.name)).toEqual(["say", "type_code", "replace_code", "delete_file", "show_file", "draw_on_board", "update_board_elements", "delete_board_elements", "run_command", "ask_navigator"]);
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
