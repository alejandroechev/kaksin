import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_HANDLE_BYTES, MAX_TEXT_CHARS, MAX_TRANSCRIPT, SessionStore, newSessionId, type StoredSession } from "../src/server/sessionStore";
import { isSessionId, listStatus, sessionIdFromPath, titleFromTask } from "../src/shared/sessions";

const ROOT = path.resolve(".test-workspaces");
let dir: string;
let n = 0;
beforeEach(() => {
  dir = path.join(ROOT, `store-${process.pid}-${++n}`, ".pairspective", "sessions");
});
afterEach(async () => {
  await fs.rm(path.dirname(path.dirname(dir)), { recursive: true, force: true });
});

const mode = async (p: string) => (await fs.stat(p)).mode & 0o777;

function record(over: Partial<StoredSession> = {}): StoredSession {
  return {
    version: 1,
    id: newSessionId(),
    title: "FizzBuzz",
    createdAt: 1000,
    updatedAt: 2000,
    workspace: "/tmp/ws",
    agent: { kind: "fake", provider: "fake", model: "fake-driver", label: "Scripted demo" },
    task: "Build FizzBuzz",
    transcript: [{ id: 1, role: "navigator", text: "Build FizzBuzz", ts: 1000 }],
    work: { editing: null, unfinished: [] },
    files: ["fizzbuzz.js"],
    status: "idle",
    settings: { speed: 18, muted: false },
    ...over,
  };
}

describe("the session store", () => {
  it("saves each session as <id>.json: directory 0700, file 0600; lists newest first", async () => {
    const store = new SessionStore(dir);
    const a = record({ updatedAt: 10 });
    const b = record({ updatedAt: 20 });
    await store.save(a);
    await store.save(b);
    expect(await mode(dir)).toBe(0o700);
    expect(await mode(path.join(dir, `${a.id}.json`))).toBe(0o600);
    expect((await store.list()).map((s) => s.id)).toEqual([b.id, a.id]);
    expect(await store.load(a.id)).toEqual(a);
  });

  it("writes atomically: no temp files are left, and a failed write keeps the previous version", async () => {
    const store = new SessionStore(dir);
    const a = record();
    await store.save(a);
    await store.save({ ...a, title: "Renamed" });
    expect((await fs.readdir(dir)).filter((f) => f.includes(".tmp"))).toEqual([]);
    // A value that can't be serialised never replaces the file.
    const cyclic: any = { ...a, title: "Broken" };
    cyclic.self = cyclic;
    await expect(store.save(cyclic)).rejects.toThrow();
    expect((await store.load(a.id))?.title).toBe("Renamed");
  });

  it("skips (and reports) corrupt or foreign files instead of failing", async () => {
    const warnings: string[] = [];
    const store = new SessionStore(dir, { warn: (m) => warnings.push(m) });
    const ok = record();
    await store.save(ok);
    await fs.writeFile(path.join(dir, "20260101-000000-bad1.json"), "{not json", { mode: 0o600 });
    await fs.writeFile(path.join(dir, "20260101-000000-bad2.json"), JSON.stringify({ hello: 1 }), { mode: 0o600 });
    await fs.writeFile(path.join(dir, "notes.txt"), "x");
    expect((await store.list()).map((s) => s.id)).toEqual([ok.id]);
    expect(warnings.length).toBe(2);
    expect(warnings[0]).toMatch(/20260101-000000-bad1\.json/);
    expect(await store.load("20260101-000000-bad1")).toBeUndefined();
  });

  it("debounces writes per session and flushes the latest on demand", async () => {
    const store = new SessionStore(dir, { debounceMs: 10_000 });
    const a = record();
    let title = "one";
    store.schedule(a.id, () => ({ ...a, title }));
    title = "two";
    store.schedule(a.id, () => ({ ...a, title }));
    expect(await store.load(a.id)).toBeUndefined();
    await store.flush();
    expect((await store.load(a.id))?.title).toBe("two");
  });

  it("caps what it stores: the last transcript entries, long texts, and an oversized resume handle", async () => {
    const warnings: string[] = [];
    const store = new SessionStore(dir, { warn: (m) => warnings.push(m) });
    const transcript = Array.from({ length: MAX_TRANSCRIPT + 50 }, (_, i) => ({ id: i + 1, role: "agent" as const, text: i === MAX_TRANSCRIPT + 49 ? "x".repeat(MAX_TEXT_CHARS + 10) : `line ${i}`, ts: i }));
    const a = record({ transcript, resume: { kind: "api", handle: ["y".repeat(MAX_HANDLE_BYTES)] } });
    await store.save(a);
    const back = (await store.load(a.id))!;
    expect(back.transcript.length).toBe(MAX_TRANSCRIPT);
    expect(back.transcript[0]!.text).toBe("line 50");
    expect(back.transcript.at(-1)!.text.length).toBeLessThanOrEqual(MAX_TEXT_CHARS + 1);
    expect(back.resume).toBeUndefined();
    expect(warnings.join()).toMatch(/resume/i);
  });

  it("delete removes the file only; a missing one is fine", async () => {
    const store = new SessionStore(dir);
    const a = record();
    await store.save(a);
    store.schedule(a.id, () => a);
    await store.delete(a.id);
    await store.flush();
    expect(await store.list()).toEqual([]);
    await store.delete(a.id);
  });

  it("never reads or writes outside its directory", async () => {
    const store = new SessionStore(dir);
    await expect(store.save(record({ id: "../../escape" }))).rejects.toThrow(/session id/i);
    expect(await store.load("../config")).toBeUndefined();
  });
});

describe("session helpers", () => {
  it("ids are url-safe and unique", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newSessionId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(isSessionId(id)).toBe(true);
    expect(sessionIdFromPath(`/s/${[...ids][0]}`)).toBe([...ids][0]);
    expect(sessionIdFromPath("/")).toBeUndefined();
    expect(sessionIdFromPath("/s/../x")).toBeUndefined();
  });

  it("titles come from the task's first line, cut at a word", () => {
    expect(titleFromTask("Build FizzBuzz\nwith tests")).toBe("Build FizzBuzz");
    expect(titleFromTask("Create a small command line tool that converts temperatures between units and prints a table")).toBe("Create a small command line tool that converts temperatures…");
    expect(titleFromTask("   ")).toBe("Untitled session");
  });

  it("list status: running, waiting for you, idle, or ended when no backend is live", () => {
    expect(listStatus("typing", true)).toBe("running");
    expect(listStatus("waiting", true)).toBe("waiting");
    expect(listStatus("idle", true)).toBe("idle");
    expect(listStatus("typing", false)).toBe("ended");
  });
});
