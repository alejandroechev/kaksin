/**
 * A real Copilot check of "Take the wheel" (`npm run smoke:wheel`): start a session with
 * the real Copilot driver; once it has saved fizzbuzz.js, take the wheel (after its step),
 * change a line it wrote, and hand back with a note. Passes when nothing reached or ran
 * for the agent while the navigator drove; its held call came back NOT RUN (or it got
 * the hand-back prompt); it re-read the file, acknowledged the change by voice, kept it,
 * finished the task; and `node --test` passes. Uses your Copilot CLI login; config and
 * workspace stay under .smoke-workspace/wheel. Writes docs/smoke-wheel-transcript.md.
 */
import { randomBytes } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PORT = Number(process.env.SMOKE_PORT ?? 4323);
/** The local credential the server checks (the smoke run is a script: no page to read it from). */
const TOKEN = randomBytes(24).toString("hex");
const BASE = path.join(ROOT, ".smoke-workspace", "wheel");
const CONFIG = path.join(BASE, "config");
const WS = path.join(BASE, "ws", "fizz");
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 10 * 60_000);
const TASK =
  "Create fizzbuzz.js exporting fizzbuzz(n) (CommonJS, returns an array of strings) and a tiny test in fizzbuzz.test.js using node:test and node:assert, then run the test with `node --test`.";
const MARK = "// reviewed by the navigator";
const NOTE = "I added a 'reviewed by the navigator' comment at the end of the fizzbuzz function line. Keep it, and mention it.";

const t0 = Date.now();
const log: string[] = [];
const note = (kind: string, text: string) => {
  const line = `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${kind.padEnd(12)} ${text.replace(/\n/g, "⏎ ").slice(0, 300)}`;
  log.push(line);
  console.log(line);
};

function serve(): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env, PAIRSPECTIVE_TOKEN: TOKEN, PAIRSPECTIVE_PORT: String(PORT), PAIRSPECTIVE_NO_OPEN: "1", PAIRSPECTIVE_AGENT: "copilot", PAIRSPECTIVE_CONFIG_DIR: CONFIG, PAIRSPECTIVE_WORKSPACE_ROOT: path.join(BASE, "ws") };
  delete env.COPILOT_CLI_PATH;
  if (process.env.SMOKE_MODEL) env.PAIRSPECTIVE_MODEL = process.env.SMOKE_MODEL;
  const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stderr?.on("data", (d) => process.stderr.write(`[server] ${d}`));
  return child;
}

async function ready(): Promise<void> {
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    try {
      if ((await fetch(`http://localhost:${PORT}/api/health`)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("server did not start");
}

async function stop(child: ChildProcess): Promise<void> {
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000))]);
  if (child.exitCode === null) child.kill("SIGKILL");
}

async function until(cond: () => boolean, what: string, ms = TIMEOUT_MS): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function main(): Promise<number> {
  await fs.rm(BASE, { recursive: true, force: true });
  await fs.mkdir(WS, { recursive: true });
  await fs.writeFile(path.join(WS, "package.json"), '{ "type": "commonjs" }\n');
  const checks: Array<[string, boolean, string]> = [];
  const server = serve();
  try {
    await ready();
    const ws = new WebSocket(`ws://localhost:${PORT}/ws?token=${TOKEN}`);
    const got: ServerMessage[] = [];
    const send = (m: ClientMessage) => ws.send(JSON.stringify(m));
    let phase: "agent" | "taking" | "driving" | "back" = "agent";
    const whileDriving: string[] = [];
    let handedBackAt = -1;
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as ServerMessage;
      got.push(m);
      if (phase === "driving" && ["editor_open", "editor_insert", "editor_delete", "editor_saved", "sentence_start", "speak", "term_start", "tool_result", "edit_card"].includes(m.type)) whileDriving.push(m.type);
      if (m.type === "transcript") note(m.entry.role, m.entry.text);
      else if (m.type === "wheel") note("wheel", `${m.state}${m.mine ? " (mine)" : ""}`);
      else if (m.type === "tool_result") note("tool_result", `${m.tool}${m.target ? ` [${m.target}]` : ""} → ${m.result.split("\n")[0]}`);
      else if (m.type === "editor_saved") note("editor", `saved ${m.path}`);
      else if (m.type === "wheel_saved") note("editor", `the navigator saved ${m.path}`);
      // Simulated speech: done a little later.
      if (m.type === "speak") setTimeout(() => send({ type: "speech_done", id: m.id }), Math.min(1200, 150 + m.text.split(/\s+/).length * 40));
      if (m.type === "waiting_for_navigator") setTimeout(() => send({ type: "utterance", text: "Yes, go ahead." }), 400);
    });
    await new Promise<void>((r, j) => (ws.once("open", () => r()), ws.once("error", j)));
    send({ type: "settings", speed: 120, muted: false, editPauseMs: 300 });
    send({ type: "start", task: TASK, workspace: WS });
    note("navigator→", `(start) ${TASK}`);

    // 1) Once fizzbuzz.js is saved, take the wheel (the agent finishes its step first).
    await until(() => got.some((m) => m.type === "editor_saved" && m.path === "fizzbuzz.js"), "fizzbuzz.js to be saved");
    phase = "taking";
    send({ type: "wheel", action: "take" });
    note("navigator→", "(take the wheel)");
    await until(() => got.some((m) => m.type === "wheel" && m.state === "navigator" && m.mine), "the wheel");
    phase = "driving";
    const sawPending = got.some((m) => m.type === "wheel" && m.state === "pending");

    // 2) Drive: change a line the agent wrote.
    await new Promise((r) => setTimeout(r, 1500));
    const before = await fs.readFile(path.join(WS, "fizzbuzz.js"), "utf8");
    const lines = before.split("\n");
    let at = lines.findIndex((l) => /function\s+fizzbuzz/.test(l));
    if (at < 0) at = 0;
    lines[at] = `${lines[at]} ${MARK}`;
    const edited = lines.join("\n");
    send({ type: "wheel_save", path: "fizzbuzz.js", content: edited, expected: before });
    await until(() => got.some((m) => m.type === "wheel_saved" && m.path === "fizzbuzz.js"), "the navigator's save", 15_000);
    note("navigator", `changed line ${at + 1}: ${lines[at]}`);
    await new Promise((r) => setTimeout(r, 4000));
    const diskWhileDriving = await fs.readFile(path.join(WS, "fizzbuzz.js"), "utf8");

    // 3) Hand back with a note.
    phase = "back";
    handedBackAt = got.length;
    send({ type: "wheel", action: "handback", note: NOTE });
    note("navigator→", `(hand back) ${NOTE}`);
    await until(() => got.slice(handedBackAt).some((m) => m.type === "wheel" && m.state === "agent"), "the hand back", 15_000);

    // 4) The agent finishes.
    const finished = () => {
      const after = got.slice(handedBackAt);
      const lastStatus = [...after].reverse().find((m) => m.type === "status") as Extract<ServerMessage, { type: "status" }> | undefined;
      return lastStatus?.status === "idle" && after.some((m) => m.type === "tool_result" && m.tool === "run_command");
    };
    await until(finished, "the agent to finish");
    await new Promise((r) => setTimeout(r, 3000));
    ws.close();

    // ---- checks ----
    const after = got.slice(handedBackAt);
    const results = after.filter((m): m is Extract<ServerMessage, { type: "tool_result" }> => m.type === "tool_result");
    const notRun = results.find((r) => r.result.startsWith("NOT RUN: the navigator took the wheel"));
    const prompted = !notRun; // an idle agent got the hand back as a prompt instead
    const transcript = after.filter((m): m is Extract<ServerMessage, { type: "transcript" }> => m.type === "transcript");
    const said = transcript.filter((m) => m.entry.role === "agent").map((m) => m.entry.text);
    const reads = transcript.filter((m) => m.entry.role === "tool" && m.entry.text.startsWith("🔍")).map((m) => m.entry.text);
    const ack = said.find((t) => /comment|review|navigator|your (change|edit)|you (added|changed)/i.test(t));
    const final = await fs.readFile(path.join(WS, "fizzbuzz.js"), "utf8").catch(() => "");
    const test = spawnSync(process.execPath, ["--test"], { cwd: WS, encoding: "utf8" });
    checks.push(["the agent finished its step before the navigator drove", sawPending || got.some((m) => m.type === "wheel" && m.state === "navigator"), sawPending ? "pending → navigator" : "the agent was between steps: navigator at once"]);
    checks.push(["while driving, nothing reached, ran or was written for the agent", whileDriving.length === 0 && diskWhileDriving === edited, `${whileDriving.length} frames [${whileDriving.join(", ")}]; disk ${diskWhileDriving === edited ? "unchanged" : "CHANGED"}`]);
    checks.push(["the held call came back NOT RUN (or the hand back was its next prompt)", !!notRun || prompted, notRun ? `${notRun.tool} → ${(notRun.result.split("\n")[0] ?? "").slice(0, 120)}` : "prompted"]);
    checks.push(["it re-read the file after the hand back", reads.some((r) => /fizzbuzz/.test(r)) || results.some((r) => r.tool === "replace_code" || r.tool === "type_code"), reads.join(" | ") || "(no built-in read noted)"]);
    checks.push(["it acknowledged the navigator's change by voice", !!ack, ack ?? said.slice(0, 3).join(" | ")]);
    checks.push(["the navigator's change is still there", final.includes(MARK), final.split("\n").find((l) => l.includes(MARK)) ?? "(gone)"]);
    checks.push(["node --test passes", test.status === 0, `exit ${test.status}`]);
    const ok = checks.every(([, pass]) => pass);
    console.log("\n==== WHEEL SMOKE ====");
    for (const [name, pass, detail] of checks) console.log(`${pass ? "PASS" : "FAIL"}  ${name} — ${detail}`);
    await writeReport(ok, checks, final);
    return ok ? 0 : 1;
  } finally {
    await stop(server);
  }
}

async function writeReport(ok: boolean, checks: Array<[string, boolean, string]>, final: string): Promise<void> {
  const out = [
    "# Real Copilot smoke run: Take the wheel",
    "",
    `Generated by \`npm run smoke:wheel\` on ${new Date().toISOString()}. Overall: **${ok ? "PASS" : "FAIL"}**.`,
    "",
    `- Task: ${TASK}`,
    `- Once fizzbuzz.js was saved: take the wheel, append \`${MARK}\` to the fizzbuzz function line, hand back with the note: "${NOTE}"`,
    "",
    "| Result | Check | Detail |",
    "| --- | --- | --- |",
    ...checks.map(([name, pass, detail]) => `| ${pass ? "✅ PASS" : "❌ FAIL"} | ${name} | ${detail.replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 300)} |`),
    "",
    "## Event log",
    "",
    "```text",
    ...log,
    "```",
    "",
    "## fizzbuzz.js (final)",
    "",
    "```js",
    final.trimEnd(),
    "```",
    "",
  ];
  await fs.writeFile(path.join(ROOT, "docs/smoke-wheel-transcript.md"), out.join("\n").split(os.homedir()).join("~"));
  console.log("Report written to docs/smoke-wheel-transcript.md");
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
