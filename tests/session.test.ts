import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PauseGate, realClock, type Clock } from "../src/server/core/clock";

/** Real time, but 20x faster, so reading-time delays don't slow the tests down. */
const fastClock: Clock = { now: () => Date.now(), sleep: (ms, signal) => realClock.sleep(ms / 20, signal) };
import { PairSession, navigatorPrompt } from "../src/server/session";
import { FAKE_FIZZBUZZ, FakeAgent, interruptionWords } from "../src/server/agent/fakeAgent";
import type { AgentFactory } from "../src/server/agent/types";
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
    info: { workspace: ws, workspaceLabel: ws, model: "fake", task: "fizzbuzz", agentKind: "fake" },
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
