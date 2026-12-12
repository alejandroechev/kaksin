import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { Hub } from "../src/server/hub";
import { pickDefaultModel } from "../src/server/agent/models";
import type { AgentFactory } from "../src/server/agent/types";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol";

/** A stand-in for a connected browser socket. */
class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  received: ServerMessage[] = [];
  send(data: string) {
    this.received.push(JSON.parse(data) as ServerMessage);
  }
  close() {
    this.readyState = WebSocket.CLOSED;
    this.emit("close");
  }
  msg(m: ClientMessage) {
    this.emit("message", JSON.stringify(m));
  }
  of<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.received.filter((m) => m.type === type) as Extract<ServerMessage, { type: T }>[];
  }
}

const factory = (models = [{ id: "a", name: "A" }]): AgentFactory => ({
  kind: "fake",
  defaultModel: "claude-opus-5.5",
  listModels: async () => models,
  create: async () => {
    throw new Error("not used");
  },
  shutdown: async () => {},
});

const tick = () => new Promise((r) => setTimeout(r, 5));

function connect(hub: Hub): FakeSocket {
  const ws = new FakeSocket();
  hub.attach(ws as unknown as WebSocket);
  return ws;
}

describe("Hub: navigators hold the driver", () => {
  it("holds the gate while any client holds, and tells every client", async () => {
    const hub = new Hub({ factory: factory() });
    const a = connect(hub);
    const b = connect(hub);
    a.msg({ type: "hold", hold: true });
    await tick();
    expect(hub.gate.paused).toBe(true);
    expect(b.of("paused").at(-1)).toEqual({ type: "paused", paused: true });
    b.msg({ type: "hold", hold: true });
    a.msg({ type: "hold", hold: false });
    await tick();
    expect(hub.gate.paused).toBe(true);
    b.msg({ type: "hold", hold: false });
    await tick();
    expect(hub.gate.paused).toBe(false);
    expect(a.of("paused").at(-1)).toEqual({ type: "paused", paused: false });
  });

  it("a client that disconnects never leaves the driver held", async () => {
    const hub = new Hub({ factory: factory() });
    const a = connect(hub);
    a.msg({ type: "hold", hold: true });
    await tick();
    expect(hub.gate.paused).toBe(true);
    a.close();
    expect(hub.gate.paused).toBe(false);
  });

  it("a rewind is ready at once when nothing is in flight", async () => {
    const hub = new Hub({ factory: factory() });
    const a = connect(hub);
    a.msg({ type: "hold", hold: true, rewind: 7 });
    await tick();
    expect(a.of("rewind_pending")).toEqual([]);
    expect(a.of("rewind_ready")).toEqual([{ type: "rewind_ready", id: 7 }]);
  });

  it("a rewind waits for a save or a command in flight, with the gate held meanwhile", async () => {
    const hub = new Hub({ factory: factory() });
    const a = connect(hub);
    const release = hub.gate.tryEnter("command")!;
    a.msg({ type: "hold", hold: true, rewind: 3 });
    await tick();
    expect(hub.gate.paused).toBe(true);
    expect(hub.gate.tryEnter("step")).toBeNull();
    expect(a.of("rewind_pending")).toEqual([{ type: "rewind_pending", id: 3, kind: "command" }]);
    expect(a.of("rewind_ready")).toEqual([]);
    release();
    await tick();
    expect(a.of("rewind_ready")).toEqual([{ type: "rewind_ready", id: 3 }]);
  });
});

describe("default model", () => {
  it("prefers claude-opus-5.5, else the account's first model", () => {
    expect(pickDefaultModel([{ id: "gpt-x", name: "" }, { id: "claude-opus-5.5", name: "" }])).toBe("claude-opus-5.5");
    expect(pickDefaultModel([{ id: "gpt-x", name: "" }, { id: "b", name: "" }])).toBe("gpt-x");
    expect(pickDefaultModel([], "fallback")).toBe("fallback");
  });

  it("the hub tells clients the resolved default", async () => {
    const hub = new Hub({ factory: factory([{ id: "gpt-x", name: "X" }]) });
    const a = connect(hub);
    await tick();
    expect(a.of("models")[0]?.defaultModel).toBe("gpt-x");
  });
});

describe("tildify", () => {
  it("shows paths under the home folder with ~", async () => {
    const { tildify } = await import("../src/server/hub");
    const os = await import("node:os");
    expect(tildify(`${os.homedir()}/PairPilotWorkspace/x`)).toBe("~/PairPilotWorkspace/x");
    expect(tildify(os.homedir())).toBe("~");
    expect(tildify("/opt/work")).toBe("/opt/work");
  });
});
