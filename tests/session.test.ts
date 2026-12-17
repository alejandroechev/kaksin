import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PauseGate, realClock, type Clock } from "../src/server/core/clock";

/** Real time, but 20x faster, so reading-time delays don't slow the tests down. */
const fastClock: Clock = { now: () => Date.now(), sleep: (ms, signal) => realClock.sleep(ms / 20, signal) };
import { PairSession, navigatorPrompt, transcriptSummary } from "../src/server/session";
import { FAKE_FIZZBUZZ, FakeAgent, interruptionWords } from "../src/server/agent/fakeAgent";
import { ResumeUnavailable, type AgentFactory } from "../src/server/agent/types";
import type { AgentStatus, ServerMessage, Settings, TranscriptRole } from "../src/shared/protocol";

const ROOT = path.resolve(".test-workspaces");
let ws: string;
let n = 0;

beforeEach(async () => {
  ws = path.join(ROOT, `session-${process.pid}-${++n}`);
  await fs.mkdir(ws, { recursive: true });
  // The project's package.json is "type": "module"; keep the fake driver's CommonJS working.
  await fs.writeFile(path.join(ws, "package.json"), '{ "type": "commonjs" }\n');
});
afterEach(async () => {
  await fs.rm(ws, { recursive: true, force: true });
});

function harness(settings: Settings) {
  const messages: ServerMessage[] = [];
  const transcript: Array<{ role: TranscriptRole; text: string }> = [];
  const statuses: AgentStatus[] = [];
  let agent: FakeAgent | undefined;
  const factory: AgentFactory = {
    kind: "fake",
    defaultModel: "fake",
    listModels: async () => [],
    create: async (opts) => (agent = new FakeAgent(opts, 0)),
    shutdown: async () => {},
  };
  const session = new PairSession({
    info: { id: "test-session", title: "test", workspace: ws, workspaceLabel: ws, model: "fake", task: "fizzbuzz", agentKind: "fake" },
    factory,
    gate: new PauseGate(),
    settings: () => settings,
    hasListeners: () => false,
    clock: fastClock,
    ui: {
      broadcast: (m) => messages.push(m),
      setStatus: (s) => statuses.push(s),
      transcript: (role, text) => transcript.push({ role, text }),
      filesChanged: () => {},
    },
  });
  return { session, messages, transcript, statuses, agent: () => agent! };
}

async function waitFor(cond: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("PairSession with the FakeAgent", () => {
  it("runs the whole scripted session: say → type → ask → replace → run", async () => {
    const h = harness({ speed: 0, muted: true });
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking");
    h.session.utterance("yes, add it");
    await waitFor(() => h.statuses[h.statuses.length - 1] === "idle", 15_000);
    const log = h.agent().log;
    expect(log[0]).toBe("say: said");
    expect(log[1]).toMatch(/^type_code: typed/);
    expect(log[2]).toBe('ask_navigator: The navigator answered: "yes, add it"');
    expect(log[3]).toMatch(/^replace_code: replaced/);
    expect(log[4]).toMatch(/^run_command: Command `node fizzbuzz.js` finished: exit code 0/);
    const file = await fs.readFile(path.join(ws, "fizzbuzz.js"), "utf8");
    expect(file).toContain("require.main === module");
    expect(h.messages.filter((m) => m.type === "term_data").map((m) => (m as { data: string }).data).join("")).toContain("FizzBuzz");
  });

  it("interrupting mid-typing keeps the partial edit; the driver answers and finishes it", async () => {
    const h = harness({ speed: 18, muted: true });
    await h.session.start();
    await waitFor(() => h.messages.filter((m) => m.type === "editor_insert").length > 3);
    h.session.utterance("why check fifteen first?");
    await waitFor(() => h.session.router.state === "asking");
    const log = h.agent().log;
    expect(log[1]).toMatch(/^type_code: INTERRUPTED.*PARTLY applied and saved/);
    expect(log[2]).toBe("say(answer): said");
    // It finishes from where it stopped: appends only the remaining code.
    expect(log[3]).toMatch(/^type_code: typed \d+ chars into fizzbuzz\.js/);
    expect(Number(/typed (\d+)/.exec(log[3] ?? "")?.[1])).toBeLessThan(FAKE_FIZZBUZZ.length);
    expect(h.transcript.some((t) => t.role === "agent" && t.text.includes("why check fifteen first?"))).toBe(true);
    expect(h.messages.some((m) => m.type === "editor_rollback")).toBe(false);
    expect(await fs.readFile(path.join(ws, "fizzbuzz.js"), "utf8")).toBe(FAKE_FIZZBUZZ);
    await h.session.stop();
  });

  it("an utterance while idle starts a new turn", async () => {
    const h = harness({ speed: 0, muted: true });
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking");
    await h.session.stop();
    await waitFor(() => h.session.router.state === "idle");
    h.session.utterance("what next?");
    try {
      await waitFor(() => h.transcript.some((t) => t.text.includes("You said: what next?")));
    } catch (e) {
      process.stderr.write(JSON.stringify({ log: h.agent().log, t: h.transcript, st: h.statuses }, null, 1));
      throw e;
    }
  });

  it("an utterance right after Stop is queued until the turn winds down, then sent", async () => {
    const h = harness({ speed: 0, muted: true });
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking");
    await h.session.stop();
    h.session.utterance("actually, one thing");
    await waitFor(() => h.transcript.some((t) => t.text.includes("You said: actually, one thing")));
    expect(h.transcript.some((t) => t.text.startsWith("Failed to reach"))).toBe(false);
  });

  it("Stop aborts the running tool", async () => {
    const h = harness({ speed: 20, muted: true });
    await h.session.start();
    await waitFor(() => h.messages.filter((m) => m.type === "editor_insert").length > 2);
    await h.session.stop();
    await waitFor(() => h.agent().log.some((l) => l.startsWith("type_code: ABORTED")));
    await expect(fs.stat(path.join(ws, "fizzbuzz.js"))).rejects.toThrow();
  });
});

describe("navigator messages with context", () => {
  it("the transcript shows the label; the driver receives the words and the context block", async () => {
    const h = harness({ speed: 0, muted: true });
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking");
    await h.session.stop();
    await waitFor(() => h.session.router.state === "idle");
    const message = "why here?\n\n[Navigator context]\nThey selected a.js line 2:\n<<<SELECTION a.js:2\nx\nSELECTION>>>";
    h.session.utterance("why here?", message, "why here? — with a.js:2");
    await waitFor(() => h.transcript.some((t) => t.text.includes("You said: why here?. Got it")));
    expect(h.transcript).toContainEqual({ role: "navigator", text: "why here? — with a.js:2" });
    expect(h.agent().received.some((r) => r.includes("<<<SELECTION a.js:2"))).toBe(true);
  });

  it("the fake driver runs a command it's asked to, and a file-writing one is refused", async () => {
    const h = harness({ speed: 0, muted: true });
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking");
    await h.session.stop();
    await waitFor(() => h.session.router.state === "idle");
    h.session.utterance("run touch notes.txt");
    await waitFor(() => h.transcript.some((t) => t.text.startsWith("That command was refused")));
    expect(h.agent().log.some((l) => l.startsWith("run_command: REFUSED"))).toBe(true);
    await expect(fs.stat(path.join(ws, "notes.txt"))).rejects.toThrow();
  });
});

describe("helpers", () => {
  it("interruptionWords extracts the navigator's words", () => {
    expect(interruptionWords('INTERRUPTED by the navigator. Their words: "a "quoted" b". The edit')).toBe('a "quoted" b');
    expect(interruptionWords("typed 3 chars")).toBeUndefined();
    expect(interruptionWords('INTERRUPTED by the navigator. Their words: "why?\n\n[Navigator context]\nThey selected x". The edit')).toBe("why?");
  });
  it("navigatorPrompt quotes the utterance", () => {
    expect(navigatorPrompt("hi")).toBe('The navigator says: "hi"');
  });
});

describe("resuming a stored session", () => {
  function resumable(opts: { resumeFails?: boolean } = {}) {
    const prompts: string[] = [];
    const created: unknown[] = [];
    const transcript: Array<{ role: TranscriptRole; text: string }> = [];
    const statuses: AgentStatus[] = [];
    const factory: AgentFactory = {
      kind: "api",
      defaultModel: "m",
      listModels: async () => [],
      create: async (o) => {
        if (o.resume !== undefined && opts.resumeFails) throw new ResumeUnavailable("session expired");
        created.push(o.resume);
        return {
          kind: "api",
          send: async (p: string) => {
            prompts.push(p);
            setTimeout(() => o.hooks.onTurnEnd(), 5);
          },
          abort: async () => {},
          dispose: async () => {},
          resumeHandle: () => ({ history: prompts.length }),
        };
      },
      shutdown: async () => {},
    };
    const session = new PairSession({
      info: { id: "test-session", title: "test", workspace: ws, workspaceLabel: ws, model: "m", task: "an adder", agentKind: "api" },
      factory,
      gate: new PauseGate(),
      settings: () => ({ speed: 0, muted: true }),
      hasListeners: () => false,
      clock: fastClock,
      ui: { broadcast: () => {}, setStatus: (s) => statuses.push(s), transcript: (role, text) => transcript.push({ role, text }), filesChanged: () => {} },
    });
    return { session, prompts, created, transcript, statuses };
  }

  it("continues the backend's conversation: no task prompt is re-sent; the next words go straight to it", async () => {
    const r = resumable();
    expect(r.session.live).toBe(false);
    expect(await r.session.resume({ history: 3 }, "SUMMARY")).toBe("resumed");
    expect(r.session.live).toBe(true);
    expect(r.created).toEqual([{ history: 3 }]);
    expect(r.prompts).toEqual([]);
    r.session.utterance("what was the task?");
    await waitFor(() => r.prompts.length === 1);
    expect(r.prompts[0]).toBe(navigatorPrompt("what was the task?"));
    expect(r.session.resumeHandle()).toEqual({ history: 1 });
  });

  it("when the backend can't resume: a fresh one, told the summary with the next words, and Chat says so", async () => {
    const r = resumable({ resumeFails: true });
    expect(await r.session.resume({ id: "x" }, "SUMMARY OF EARLIER")).toBe("fresh");
    expect(r.created).toEqual([undefined]);
    expect(r.transcript.at(-1)!.text).toMatch(/couldn't continue the earlier .*session expired.*summary/i);
    r.session.utterance("keep going");
    r.session.utterance("and then?");
    await waitFor(() => r.prompts.length === 2);
    expect(r.prompts[0]).toContain("SUMMARY OF EARLIER");
    expect(r.prompts[0]).toContain(navigatorPrompt("keep going"));
    expect(r.prompts[1]).not.toContain("SUMMARY OF EARLIER");
  });

  it("no handle at all (e.g. the session never got going): fresh, with the summary", async () => {
    const r = resumable();
    expect(await r.session.resume(undefined, "S")).toBe("fresh");
  });

  it("the summary carries the task, the conversation's gist (most recent last) and is capped", () => {
    const entries = [
      { id: 1, role: "navigator" as const, text: "Build an adder", ts: 1 },
      { id: 2, role: "agent" as const, text: "Hi! Let's build it.", ts: 2 },
      { id: 3, role: "tool" as const, text: "🔍 view add.js", ts: 3 },
      { id: 4, role: "system" as const, text: "Session started in ~/x", ts: 4 },
      ...Array.from({ length: 400 }, (_, i) => ({ id: 10 + i, role: "agent" as const, text: `sentence ${i} ${"z".repeat(50)}`, ts: 10 + i })),
    ];
    const s = transcriptSummary("Build an adder", entries, ["add.js"]);
    expect(s).toContain('The task was: "Build an adder"');
    expect(s).toContain("Workspace files: add.js");
    expect(s).toContain("sentence 399");
    expect(s).not.toContain("Session started");
    expect(s.length).toBeLessThan(10_000);
  });

  it("the fake driver resumes as a conversation that already began", async () => {
    const { session, messages } = harness({ speed: 0, muted: true });
    expect(await session.resume({ turns: 1 }, "S")).toBe("resumed");
    session.utterance("hello again");
    await waitFor(() => messages.some((m) => m.type === "tool_result" && m.result.startsWith("said")));
    expect(session.resumeHandle()).toEqual({ turns: 2 });
  });
});

describe("the command time limit reaches the driver", () => {
  it("told with the first prompt when it isn't the default, and again with the next prompt after it changes", async () => {
    const settings: Settings = { speed: 0, muted: true, commandTimeoutSec: 300 };
    const h = harness(settings);
    await h.session.start();
    await waitFor(() => h.session.router.state === "asking");
    expect(h.agent().received[0]).toContain("The command time limit (run_command) is 300 s.");
    h.session.utterance("yes, add it");
    await waitFor(() => h.statuses[h.statuses.length - 1] === "idle", 15_000);
    settings.commandTimeoutSec = 60;
    h.session.utterance("and a test");
    await waitFor(() => h.agent().received.some((x) => x.includes("and a test")));
    expect(h.agent().received.find((x) => x.includes("and a test"))).toContain("The command time limit (run_command) is 60 s.");
    expect(h.agent().received.filter((x) => x.includes("time limit (run_command)"))).toHaveLength(2);
  });
});
