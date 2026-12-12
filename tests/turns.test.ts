import { describe, expect, it } from "vitest";
import { InputQueue, TurnTracker } from "../src/server/agent/turns";

describe("TurnTracker", () => {
  it("reports each turn's end", () => {
    let ends = 0;
    const t = new TurnTracker(() => ends++);
    void t.beforeSend();
    t.ended();
    expect(ends).toBe(1);
    expect(t.isRunning).toBe(false);
  });

  it("a Stop waits for the aborted turn to end", async () => {
    let ends = 0;
    const t = new TurnTracker(() => ends++);
    await t.beforeSend();
    let interrupted = false;
    const stopping = t.abort(() => (interrupted = true));
    let stopped = false;
    void stopping.then(() => (stopped = true));
    await new Promise((r) => setTimeout(r, 5));
    expect(interrupted).toBe(true);
    expect(stopped).toBe(false);
    t.ended();
    await stopping;
    expect(ends).toBe(1);
  });

  it("a prompt sent during a Stop starts after the aborted turn ends, which is then not reported", async () => {
    let ends = 0;
    const t = new TurnTracker(() => ends++);
    await t.beforeSend();
    void t.abort(() => {});
    let sent = false;
    const sending = t.beforeSend().then(() => (sent = true));
    await new Promise((r) => setTimeout(r, 5));
    expect(sent).toBe(false);
    t.ended();
    await sending;
    expect(ends).toBe(0);
    expect(t.isRunning).toBe(true);
    t.ended();
    expect(ends).toBe(1);
  });

  it("a Stop gives up waiting after the settle time", async () => {
    const t = new TurnTracker(() => {}, 20);
    await t.beforeSend();
    const start = Date.now();
    await t.abort(() => {});
    expect(Date.now() - start).toBeGreaterThanOrEqual(15);
  });

  it("aborting an idle turn does nothing", async () => {
    let called = false;
    await new TurnTracker(() => {}).abort(() => (called = true));
    expect(called).toBe(false);
  });
});

describe("InputQueue", () => {
  it("yields pushed items in order, waiting for more, until closed", async () => {
    const q = new InputQueue<number>();
    const got: number[] = [];
    const done = (async () => {
      for await (const n of q) got.push(n);
    })();
    q.push(1);
    q.push(2);
    await new Promise((r) => setTimeout(r, 5));
    q.push(3);
    await new Promise((r) => setTimeout(r, 5));
    q.close();
    await done;
    expect(got).toEqual([1, 2, 3]);
  });
});
