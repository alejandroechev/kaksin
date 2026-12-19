import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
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

export const FAKE_TEST = `const test = require("node:test");
const assert = require("node:assert");
const { fizzbuzz } = require("./fizzbuzz");

test("15 is FizzBuzz", () => {
  assert.equal(fizzbuzz(15)[14], "FizzBuzz");
});
`;

/** The plan the fake driver types on a Notes board. */
export const FAKE_PLAN = `# Login plan

- Email field
- Password field
- Sign in button

\`\`\`mermaid
flowchart TD
  A[Login form] --> B{Valid?}
  B -->|yes| C[Home]
  B -->|no| A
\`\`\`
`;
export const FAKE_PLAN_V2 = `# Login plan v2

- Email field
- Sign in button
`;

/** The flowchart the fake driver draws on a Sketch board (four nodes). */
export const FAKE_FLOW = `flowchart TD
  A[Login] --> B{Valid?}
  B -->|yes| C[Home]
  B -->|no| D[Error]`;

/** A long file (for scrolling): 140 numbered constants. */
export const FAKE_LONG = Array.from({ length: 140 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n") + "\n";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * What the scripted driver says after the navigator hands back the wheel (a NOT RUN result
 * or the hand-back prompt): the files they changed and their note. Undefined: not a hand back.
 */
export function wheelAck(text: string): string | undefined {
  if (!/^(NOT RUN: the navigator took the wheel|The navigator drove and changed)/.test(text)) return undefined;
  const files = [...text.matchAll(/^- (\S+) \((?:edited|created)/gm)].map((m) => m[1]);
  const note = /Their note: "([\s\S]*?)"$/m.exec(text)?.[1] ?? /^Note: ([\s\S]*?)\. Continue\.$/m.exec(text)?.[1];
  if (files.length === 0) return "Thanks for driving. You didn't change any files. I'll carry on.";
  return `Thanks for driving. I see you changed ${files.join(", ")}${note ? `, and your note: ${note.replace(/[.!?]+$/, "")}` : ""}. I'll re-read it and carry on.`;
}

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
    return () => tools.typeCode({ path: file, code: remaining, explanation: "Picking up where I left off.", mode: "append", title: "Finish the edit" });
  }
  const full = /<<<FULL\n([\s\S]*)\nFULL>>>/.exec(result)?.[1];
  if (full !== undefined) {
    return () => tools.typeCode({ path: file, code: full, explanation: "Finishing that rewrite.", title: "Finish the rewrite" });
  }
  const region = /<<<PARTIAL\n([\s\S]*)\nPARTIAL>>>/.exec(result)?.[1];
  const replace = /<<<REPLACE\n([\s\S]*)\nREPLACE>>>/.exec(result)?.[1];
  if (region !== undefined && replace !== undefined) {
    return () => tools.replaceCode({ path: file, find: region, replace, explanation: "Finishing that change.", title: "Finish the change" });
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
      // Held while the navigator drove: acknowledge their changes, then redo the call.
      const ack = wheelAck(result);
      if (ack !== undefined) {
        await sleep(this.thinkMs);
        const said = await this.tools.say({ text: ack });
        this.log.push(`say(wheel): ${said.split("\n")[0]}`);
        if (said.startsWith("ABORTED")) return false;
        continue;
      }
      // "Take it now" cut the step: carry on from where it stopped, as after an interruption.
      if (result.startsWith("INTERRUPTED: the navigator took the wheel")) {
        const next = continuation(result, this.tools);
        if (next === "done") return result;
        if (next) call = next;
        continue;
      }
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
          title: "Write fizzbuzz",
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
          title: "Add a runner",
        }),
      )) === false
    )
      return;
    if ((await this.step("run_command", () => t.runCommand({ command: "node fizzbuzz.js", explanation: "Let's run it and check the output." }))) === false) return;
    await this.step("say", () => t.say({ text: "Done. FizzBuzz is in fizzbuzz dot js and it prints the first fifteen values." }));
  }

  private async reply(prompt: string): Promise<void> {
    // The navigator drove while it was idle: acknowledge.
    const ack = wheelAck(prompt.replace(/^\[Resumed session\][\s\S]*?\n\n/, ""));
    if (ack !== undefined) {
      await this.step("say", () => this.tools.say({ text: ack }));
      return;
    }
    const m = /"([\s\S]*)"/.exec(prompt);
    const words = stripContext(m?.[1] ?? prompt);
    // "think …" thinks for a while (with a reasoning summary), so tests can see the thinking card ("think slowly …": four times as long, for a screenshot).
    if (/^think\b/i.test(words.trim())) {
      this.opts.hooks.onReasoning?.("**Weighing options**\n\nDeciding how to cover the edge cases…");
      await sleep(Number(process.env.KAKSIN_FAKE_LONG_THINK_MS ?? 2500) * (/^think slowly\b/i.test(words.trim()) ? 4 : 1));
      if (this.aborted) return;
      await this.step("say", () => this.tools.say({ text: "I thought about it: the edge cases are covered." }));
      return;
    }
    // The backend's own tools, as an SDK would route them through Kaksin:
    // "search the web for …" (a web tool step), "use the built-in edit" (a built-in edit typed
    // in the shared editor instead), "bash <command>" (its own shell, mirrored).
    const web = /^search the web for (.+)$/i.exec(words.trim());
    if (web) {
      const id = `web-${Date.now().toString(36)}`;
      if ((await this.tools.toolStart(id, { tool: "web_search", args: { query: web[1] } })) !== "approved") return;
      await sleep(Number(process.env.KAKSIN_FAKE_TOOL_MS ?? 1500));
      const result = `3 results for "${web[1]}": FizzBuzz is a counting game where multiples of 3 say Fizz and multiples of 5 say Buzz.`;
      await this.tools.toolEnd(id, result);
      this.received.push(result);
      await this.step("say", () => this.tools.say({ text: "I searched the web: it's a counting game, which matches what we built." }));
      return;
    }
    if (/\bbuilt-in edit\b/i.test(words)) {
      const abs = path.join(this.tools.workspace, "fizzbuzz.js");
      const before = await fs.readFile(abs, "utf8").catch(() => null);
      if (before === null) return;
      const out = await this.tools.applyExternalEdit({ path: abs, before, after: before.replace("const out = [];", "const out = []; // the values, in order"), explanation: "Commenting the array, with my built-in editor." });
      this.received.push(out.message);
      await this.step("say", () => this.tools.say({ text: out.ok ? "Done with the built-in editor." : "That edit didn't go through." }));
      return;
    }
    const sh = /^bash (.+)$/i.exec(words.trim());
    if (sh) {
      const id = `sh-${Date.now().toString(36)}`;
      if ((await this.tools.shellStart(id, sh[1]!)) !== "approved") return;
      const code = await new Promise<number | null>((resolve) => {
        const child = spawn("sh", ["-c", sh[1]!], { cwd: this.tools.workspace });
        child.stdout.on("data", (d: Buffer) => this.tools.shellOutput(id, d.toString("utf8")));
        child.stderr.on("data", (d: Buffer) => this.tools.shellOutput(id, d.toString("utf8")));
        child.on("close", (c) => resolve(c));
      });
      await this.tools.shellEnd(id, { code });
      this.received.push(`bash exit ${code}`);
      await this.step("say", () => this.tools.say({ text: "The command ran." }));
      return;
    }
    // "ask me a long question" asks a question too long for two subtitle lines.
    if (/\blong question\b/i.test(words)) {
      const question = [
        "Before I go on, I want to check a few things with you, because there are several ways to take this.",
        "First, I could add input validation so that fizzbuzz throws on negative numbers, zero, fractions and anything that isn't a number at all.",
        "Second, I could make the words configurable, so you could pass your own pairs like three for Fizz and five for Buzz, or seven for Bazz.",
        "Third, I could write a proper test suite with node test, covering the edge cases one by one with clear names.",
        "Fourth, I could add a small command line entry point that reads the count from the arguments and prints the result.",
        "Which of these do you want first?",
        "Tell me which one, or say all.",
      ].join(" ");
      if ((await this.step("ask_navigator", () => this.tools.askNavigator({ question }))) === false) return;
      await this.step("say", () => this.tools.say({ text: "Thanks, I'll start with that one and keep the others for later." }));
      return;
    }
    // "add a test" types a test file (another file: the file-switch interstitial).
    if (/\btest\b/i.test(words) && /\badd\b/i.test(words)) {
      await this.step("type_code", () => this.tools.typeCode({ path: "fizzbuzz.test.js", code: FAKE_TEST, explanation: "Now a small test so we can prove it works.", title: "A first test" }));
      return;
    }
    // "rename n" renames fizzbuzz's parameter: one replacement touching several lines.
    if (/^rename\b/i.test(words.trim())) {
      await this.step("replace_code", () =>
        this.tools.replaceCode({
          path: "fizzbuzz.js",
          find: "function fizzbuzz(n) {\n  const out = [];\n  for (let i = 1; i <= n; i++) {",
          replace: "function fizzbuzz(count) {\n  const out = [];\n  for (let i = 1; i <= count; i++) {",
          explanation: "Renaming n to count so the loop reads better.",
          title: "Rename n to count",
        }),
      );
      return;
    }
    // "change the top of the long file": a small replacement near the top of long.js (no jump to its end first).
    if (/\btop of the long file\b/i.test(words)) {
      await this.step("replace_code", () => this.tools.replaceCode({ path: "long.js", find: "const line2 = 2;", replace: "const line2 = 22;", explanation: "Bumping line two.", title: "Bump line two" }));
      return;
    }
    // "write a long file" types a 140-line file (so the editor has something to scroll).
    if (/\blong file\b/i.test(words)) {
      await this.step("type_code", () => this.tools.typeCode({ path: "long.js", code: FAKE_LONG, explanation: "A long file of constants.", title: "A long file" }));
      return;
    }
    // "remove the runner" deletes the main block again: lines removed.
    if (/\bremove\b.*\brunner\b/i.test(words)) {
      await this.step("replace_code", () =>
        this.tools.replaceCode({ path: "fizzbuzz.js", find: FAKE_MAIN, replace: "module.exports = { fizzbuzz };\n", explanation: "Removing the runner again, as you asked.", title: "Remove the runner" }),
      );
      return;
    }
    // "show me <path> [lines A-B]" points at code with show_file.
    const show = /^show me (\S+)(?: lines? (\d+)(?:\s*[-–]\s*(\d+))?)?$/i.exec(words.trim());
    if (show) {
      const result = await this.step("show_file", () =>
        this.tools.showFile({ path: show[1]!, ...(show[2] ? { start_line: Number(show[2]) } : {}), ...(show[3] ? { end_line: Number(show[3]) } : {}), explanation: "Here, these lines are the heart of it." }),
      );
      if (result === false) return;
      await this.step("say", () => this.tools.say({ text: result.startsWith("showing") ? "That's what I meant." : "I couldn't show that." }));
      return;
    }
    // "delete <path>" deletes a file or folder with delete_file.
    const del = /^delete (.+)$/i.exec(words.trim());
    if (del) {
      const result = await this.step("delete_file", () => this.tools.deleteFile({ path: del[1]!.trim(), explanation: "Deleting that, as you asked." }));
      if (result === false) return;
      await this.step("say", () => this.tools.say({ text: result.startsWith("deleted") ? "Done, it's deleted." : "I couldn't delete that." }));
      return;
    }
    // Design boards: "write the plan on board <name>" types Markdown (a list and a Mermaid flowchart) into a Notes board.
    const plan = /^write the plan on board (.+)$/i.exec(words.trim());
    if (plan) {
      await this.step("type_code", () => this.tools.typeCode({ path: `board:${plan[1]!.trim()}`, code: FAKE_PLAN, explanation: "I'm writing the plan on the board, with a little flowchart.", title: "The login plan" }));
      return;
    }
    // "rewrite the plan on board <name>": a second version (a second chapter).
    const plan2 = /^rewrite the plan on board (.+)$/i.exec(words.trim());
    if (plan2) {
      await this.step("type_code", () => this.tools.typeCode({ path: `board:${plan2[1]!.trim()}`, code: FAKE_PLAN_V2, explanation: "A second version of the plan.", title: "Plan, version two" }));
      return;
    }
    // "draw the login flow on board <name>": a four-node Mermaid flowchart (a page converts it).
    const flow = /^draw the login flow on board (.+)$/i.exec(words.trim());
    if (flow) {
      await this.step("draw_on_board", () => this.tools.drawOnBoard({ board: flow[1]!.trim(), explanation: "Here's the login flow, step by step.", title: "Draw the login flow", mermaid: FAKE_FLOW }));
      return;
    }
    // "draw boxes A B C on board <name>": a box per label, joined by arrows when "joined" is said.
    const boxes = /^draw (joined )?boxes (.+) on board (.+)$/i.exec(words.trim());
    if (boxes) {
      const labels = boxes[2]!.split(/[\s,]+/).filter(Boolean);
      const elements = labels.map((l) => ({ type: "rectangle" as const, id: `box-${l.toLowerCase()}`, label: l }));
      const arrows = boxes[1] ? labels.slice(1).map((l, i) => ({ type: "arrow" as const, from: `box-${labels[i]!.toLowerCase()}`, to: `box-${l.toLowerCase()}`, label: "next" })) : [];
      await this.step("draw_on_board", () => this.tools.drawOnBoard({ board: boxes[3]!.trim(), explanation: `Drawing ${labels.length} boxes.`, title: `Boxes ${labels.join(" ")}`, elements: [...elements, ...arrows] }));
      return;
    }
    // "sketch a login screen on board <name>": the wireframe kit.
    const screen = /^sketch a login screen on board (.+)$/i.exec(words.trim());
    if (screen) {
      await this.step("draw_on_board", () =>
        this.tools.drawOnBoard({
          board: screen[1]!.trim(),
          explanation: "A simple login screen: a navbar, the two fields, remember me and the button.",
          title: "Login screen wireframe",
          components: [
            { component: "navbar", label: "Acme", items: ["Docs", "Sign up"] },
            { component: "text_input", id: "email", label: "Email", items: ["you@example.com"] },
            { component: "text_input", id: "password", label: "Password" },
            { component: "checkbox", id: "remember", label: "Remember me" },
            { component: "button", id: "sign-in", label: "Sign in" },
          ],
        }),
      );
      return;
    }
    // Changing a sketch by id: "draw a sidebar and a button on board X", then "make the sidebar narrower on board X",
    // "erase the third box on board X", "change a missing element on board X".
    const seedUi = /^draw a sidebar and a button on board (.+)$/i.exec(words.trim());
    if (seedUi) {
      await this.step("draw_on_board", () =>
        this.tools.drawOnBoard({
          board: seedUi[1]!.trim(),
          explanation: "A sidebar, a button and a box.",
          title: "Sidebar and button",
          elements: [
            { type: "rectangle", id: "sidebar", label: "Sidebar", x: 0, y: 0, width: 300, height: 400 },
            { type: "rectangle", id: "btn", label: "Old", x: 360, y: 0, width: 140, height: 48 },
            { type: "rectangle", id: "third", label: "Extra", x: 360, y: 120, width: 140, height: 60 },
          ],
        }),
      );
      return;
    }
    const narrower = /^make the sidebar narrower on board (.+)$/i.exec(words.trim());
    if (narrower) {
      await this.step("update_board_elements", () => this.tools.updateBoardElements({ board: narrower[1]!.trim(), explanation: "Making the sidebar narrower and renaming the button to Save.", title: "Narrower sidebar", changes: [{ id: "sidebar", width: 200 }, { id: "btn", label: "Save" }] }));
      return;
    }
    const erase = /^erase the third box on board (.+)$/i.exec(words.trim());
    if (erase) {
      await this.step("delete_board_elements", () => this.tools.deleteBoardElements({ board: erase[1]!.trim(), explanation: "Erasing the extra box.", title: "Erase the extra box", ids: ["third"] }));
      return;
    }
    const missing = /^change a missing element on board (.+)$/i.exec(words.trim());
    if (missing) {
      const result = await this.step("update_board_elements", () => this.tools.updateBoardElements({ board: missing[1]!.trim(), explanation: "Changing an element.", changes: [{ id: "no-such-element", width: 10 }] }));
      if (result === false) return;
      await this.step("say", () => this.tools.say({ text: result.startsWith("ERROR") ? "That element isn't on the board, so nothing changed." : "Changed it." }));
      return;
    }
    // "create the sketch board X" (create_board), "list the boards" (list_boards).
    const create = /^create the (notes|sketch) board (.+)$/i.exec(words.trim());
    if (create) {
      const r = await this.step("create_board", () => this.tools.createBoard({ name: create[2]!.trim(), type: create[1]!.toLowerCase() as "notes" | "sketch", explanation: "Let me sketch that." }));
      if (r === false) return;
      await this.step("say", () => this.tools.say({ text: r.startsWith("created") ? "The board is ready." : "I couldn't create it." }));
      return;
    }
    if (/^list the boards$/i.test(words.trim())) {
      const r = await this.step("list_boards", () => this.tools.listBoards());
      if (r === false) return;
      await this.step("say", () => this.tools.say({ text: "I've listed the boards." }));
      return;
    }
    // "draw far boxes on board X" (two far apart, off-screen), "point at the far boxes on board X" (show_board).
    const far = /^draw far boxes on board (.+)$/i.exec(words.trim());
    if (far) {
      await this.step("draw_on_board", () =>
        this.tools.drawOnBoard({
          board: far[1]!.trim(),
          explanation: "Three boxes, two of them far away.",
          title: "Far boxes",
          elements: [
            { type: "rectangle", id: "near", label: "Near", x: 0, y: 0, width: 160, height: 60 },
            { type: "rectangle", id: "far-1", label: "Far one", x: 3200, y: 2200, width: 160, height: 60 },
            { type: "rectangle", id: "far-2", label: "Far two", x: 3600, y: 2600, width: 160, height: 60 },
          ],
        }),
      );
      return;
    }
    const point = /^point at the far boxes on board (.+)$/i.exec(words.trim());
    if (point) {
      const r = await this.step("show_board", () => this.tools.showBoard({ board: point[1]!.trim(), ids: ["far-1", "far-2"], explanation: "These two boxes, over here, are the ones I mean." }));
      if (r === false) return;
      await this.step("say", () => this.tools.say({ text: "That's where they are." }));
      return;
    }
    // "put the X sketch in the repo": export_board (the navigator asked).
    const put = /^put the (.+) sketch in the repo$/i.exec(words.trim());
    if (put) {
      const r = await this.step("export_board", () => this.tools.exportBoard({ board: put[1]!.trim(), format: "excalidraw", explanation: "Putting the sketch in the repo, as you asked." }));
      if (r === false) return;
      await this.step("say", () => this.tools.say({ text: r.startsWith("exported") ? "It's in the design folder." : "I couldn't export it." }));
      return;
    }
    // "read board X" reads it as the Copilot backend would (text and a snapshot); the E2E checks what was received.
    const read = /^read board (.+)$/i.exec(words.trim());
    if (read) {
      if (this.aborted) return;
      await sleep(this.thinkMs);
      const out = await this.tools.readBoardRich({ board: read[1]!.trim() });
      this.received.push(out.text);
      this.received.push(out.image ? `IMAGE ${out.image.mimeType} ${out.image.data}` : "NO IMAGE");
      this.log.push(`read_board: ${out.text.split("\n")[0]}`);
      await this.step("say", () => this.tools.say({ text: out.text.startsWith("ERROR") ? "I couldn't read that board." : "I've read the board." }));
      return;
    }
    // "run <command>" runs it, so tests can exercise run_command's guard and file check.
    const run = /^run (.+)$/i.exec(words.trim());
    if (run) {
      const result = await this.step("run_command", () => this.tools.runCommand({ command: run[1]!, explanation: "Running that now." }));
      if (result === false) return;
      const outcome = result.startsWith("REFUSED") ? "That command was refused: I only change files by typing them." : result.includes("Files it changed") ? "Done — it changed some files; you can see each one." : "Done.";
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
    const thinkMs = Number(process.env.KAKSIN_FAKE_THINK_MS ?? 250);
    return new FakeAgent(opts, thinkMs);
  },
  async shutdown() {},
  debugLog: () => ({ received: lastFakeAgent?.received ?? [], log: lastFakeAgent?.log ?? [] }),
};
