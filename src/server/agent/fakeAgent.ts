import { ResumeUnavailable, type AgentCreateOptions, type AgentFactory, type DriverAgent } from "./types";
import type { ToolHost } from "../tools/toolHost";
import { stripContext } from "../../shared/context";

export const FAKE_FIZZBUZZ = `function fizzbuzz(n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    if (i % 15 === 0) out.push("FizzBuzz");
    else if (i % 3 === 0) out.push("Fizz");
    else if (i % 5 === 0) out.push("Buzz");
    else out.push(String(i));
  }
  return out;
}

module.exports = { fizzbuzz };
`;

export const FAKE_MAIN = `module.exports = { fizzbuzz };

if (require.main === module) {
  console.log(fizzbuzz(15).join("\\n"));
}
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The latest FakeAgent, so the E2E tests can check what the driver received. */
let lastFakeAgent: FakeAgent | undefined;

/** Extract the navigator's words (without any context block) from an INTERRUPTED tool result. */
export function interruptionWords(result: string): string | undefined {
  if (!result.startsWith("INTERRUPTED")) return undefined;
  const m = /Their words: "([\s\S]*?)"\. /.exec(result);
  return stripContext(m?.[1] ?? "");
}

/**
 * How to finish an edit an interruption left partly applied, from the tool result's
 * instructions: "done" when it was fully applied, undefined when it should be redone.
 */
export function continuation(result: string, tools: ToolHost): (() => Promise<string>) | "done" | undefined {
  if (/was fully (typed|applied) and saved/.test(result)) return "done";
  const file = /The edit to (\S+) was PARTLY applied/.exec(result)?.[1];
  if (!file) return undefined;
  const remaining = /<<<REMAINING\n([\s\S]*)\nREMAINING>>>/.exec(result)?.[1];
  if (remaining !== undefined) {
    return () => tools.typeCode({ path: file, code: remaining, explanation: "Picking up where I left off.", mode: "append" });
  }
  const region = /<<<PARTIAL\n([\s\S]*)\nPARTIAL>>>/.exec(result)?.[1];
  const replace = /<<<REPLACE\n([\s\S]*)\nREPLACE>>>/.exec(result)?.[1];
  if (region !== undefined && replace !== undefined) {
    return () => tools.replaceCode({ path: file, find: region, replace, explanation: "Finishing that change." });
  }
  return undefined;
}

/**
 * Scripted driver for UI development and E2E tests. Exercises every tool the real
 * agent has (say → type_code → ask_navigator → replace_code → run_command) and reacts
 * to interruptions like the real agent is instructed to: answer, then redo the step.
 */
export class FakeAgent implements DriverAgent {
  readonly kind = "fake" as const;
  private turns = 0;
  private aborted = false;
  private running = false;
  readonly log: string[] = [];
  /** Everything the driver received, in full: prompts and tool results (for E2E checks). */
  readonly received: string[] = [];

  constructor(private readonly opts: AgentCreateOptions, private readonly thinkMs = 250) {
    lastFakeAgent = this;
    // Resumed: the scripted first turn already happened; it replies from now on.
    if (opts.resume !== undefined) {
      const turns = (opts.resume as { turns?: unknown } | null)?.turns;
      if (typeof turns !== "number") throw new ResumeUnavailable("The stored fake driver state isn't usable.");
      this.turns = Math.max(1, turns);
    }
  }

  private get tools(): ToolHost {
    return this.opts.hooks.tools;
  }

  async send(prompt: string): Promise<void> {
    if (this.running) throw new Error("FakeAgent: turn already running");
    this.running = true;
    this.aborted = false;
    this.received.push(prompt);
    const first = this.turns++ === 0;
    void (async () => {
      try {
        if (first) await this.script(prompt);
        else await this.reply(prompt);
      } catch (e) {
        this.opts.hooks.onError((e as Error).message);
      } finally {
        this.running = false;
        this.opts.hooks.onTurnEnd();
      }
    })();
  }

  async abort(): Promise<void> {
    this.aborted = true;
  }

  resumeHandle(): { turns: number } {
    return { turns: this.turns };
  }

  async dispose(): Promise<void> {
    this.aborted = true;
  }

  /** Run a tool; on interruption answer briefly and redo. Returns false when aborted. */
  private async step(name: string, first: () => Promise<string>): Promise<string | false> {
    let call = first;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (this.aborted) return false;
      await sleep(this.thinkMs);
      if (this.aborted) return false;
      const result = await call();
      this.received.push(result);
      this.log.push(`${name}: ${result.split("\n")[0]}`);
      if (result.startsWith("ABORTED")) return false;
      const words = interruptionWords(result);
      if (words === undefined) return result;
      await sleep(this.thinkMs);
      const answer = await this.tools.say({ text: `Good point. You said: ${words}. Let me keep that in mind and continue where I was.` });
      this.log.push(`say(answer): ${answer.split("\n")[0]}`);
      if (answer.startsWith("ABORTED")) return false;
      // Follow the result's instructions, as the real driver is told to: a partly applied
      // edit is finished from where it stopped; a fully applied one needs nothing more.
      const next = continuation(result, this.tools);
      if (next === "done") return result;
      if (next) call = next;
    }
    return false;
  }

  private async script(prompt: string): Promise<void> {
    const t = this.tools;
    const task = /"([\s\S]*)"/.exec(prompt)?.[1] ?? prompt;
    if ((await this.step("say", () => t.say({ text: `Hi! I'll drive. You asked: ${task.slice(0, 80)}. Let's start with a FizzBuzz function.` }))) === false) return;
    if (
      (await this.step("type_code", () =>
        t.typeCode({
          path: "fizzbuzz.js",
          code: FAKE_FIZZBUZZ,
          explanation: "I'm writing the fizzbuzz function. It loops from one to n and checks fifteen first, so FizzBuzz wins over Fizz and Buzz.",
        }),
      )) === false
    )
      return;
    const answer = await this.step("ask_navigator", () => t.askNavigator({ question: "Should I add a little runner that prints the first fifteen values?" }));
    if (answer === false) return;
    if (
      (await this.step("replace_code", () =>
        t.replaceCode({
          path: "fizzbuzz.js",
          find: "module.exports = { fizzbuzz };\n",
          replace: FAKE_MAIN,
          explanation: "Okay. I'm adding a main block so running the file prints the first fifteen values.",
        }),
      )) === false
    )
      return;
    if ((await this.step("run_command", () => t.runCommand({ command: "node fizzbuzz.js", explanation: "Let's run it and check the output." }))) === false) return;
    await this.step("say", () => t.say({ text: "Done. FizzBuzz is in fizzbuzz dot js and it prints the first fifteen values." }));
  }

  private async reply(prompt: string): Promise<void> {
    const m = /"([\s\S]*)"/.exec(prompt);
    const words = stripContext(m?.[1] ?? prompt);
    // "run <command>" runs it, so tests can exercise run_command's guard and file check.
    const run = /^run (.+)$/i.exec(words.trim());
    if (run) {
      const result = await this.step("run_command", () => this.tools.runCommand({ command: run[1]!, explanation: "Running that now." }));
      if (result === false) return;
      const outcome = result.startsWith("REFUSED") ? "That command was refused: I only change files by typing them." : result.includes("WARNING") ? "Careful: that command changed files." : "Done.";
      await this.step("say", () => this.tools.say({ text: outcome }));
      return;
    }
    await this.step("say", () => this.tools.say({ text: `You said: ${words}. Got it, thanks.` }));
  }
}

export const fakeAgentFactory: AgentFactory = {
  kind: "fake",
  defaultModel: "fake-driver",
  async listModels() {
    return [
      { id: "fake-driver", name: "Fake scripted driver" },
      { id: "fake-driver-2", name: "Fake scripted driver (alt)" },
    ];
  },
  async create(opts) {
    const thinkMs = Number(process.env.PAIRPILOT_FAKE_THINK_MS ?? 250);
    return new FakeAgent(opts, thinkMs);
  },
  async shutdown() {},
  debugLog: () => ({ received: lastFakeAgent?.received ?? [], log: lastFakeAgent?.log ?? [] }),
};
