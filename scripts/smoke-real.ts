/**
 * Real-SDK smoke run (`npm run smoke:real`).
 *
 * Starts the PairPilot server with the real Copilot driver and drives it over the
 * WebSocket exactly like the browser does: simulated TTS (reports speech_done after a
 * short delay), a spoken question injected mid-edit, a rewind (hold) in the middle of a
 * later edit during which nothing may happen, and a voice answer to any ask_navigator.
 * Asserts the core behaviours and writes docs/smoke-real-transcript.md.
 *
 * The model is the server's default (claude-opus-5.5 if the account has it, else the
 * first available one) unless SMOKE_MODEL is set.
 */
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol";
import { timestampName } from "../src/server/hub";
import { diffSnapshots, snapshotWorkspace } from "../src/server/tools/snapshot";

const PORT = Number(process.env.SMOKE_PORT ?? 4319);
/** The local credential the server checks (the smoke run is a script: no page to read it from). */
const TOKEN = randomBytes(24).toString("hex");
let MODEL = process.env.SMOKE_MODEL ?? "";
const HOLD_MS = 6000;
const SPEED = 120;
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 8 * 60_000);
const TASK =
  "Create fizzbuzz.js exporting fizzbuzz(n) (CommonJS, returns an array of strings) and a tiny test in fizzbuzz.test.js using node:test and node:assert, then run the test with `node --test`. Finally, use replace_code to rename fizzbuzz's parameter n to count (only that), and run the test again.";
const QUESTION = "Quick question: why did you pick that approach for the fizzbuzz checks?";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const workspace = path.join(os.homedir(), "PairPilotWorkspace", `smoke-${timestampName()}`);

type Logged = { t: number; kind: string; text: string };
const log: Logged[] = [];
const t0 = Date.now();
const note = (kind: string, text: string) => {
  log.push({ t: Date.now() - t0, kind, text });
  const line = `[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${kind.padEnd(12)} ${text.replace(/\n/g, "⏎").slice(0, 200)}`;
  console.log(line);
};

async function waitForHealth(): Promise<void> {
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://localhost:${PORT}/api/health`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("server did not start");
}

async function main(): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env, PAIRPILOT_TOKEN: TOKEN, PAIRPILOT_PORT: String(PORT), PAIRPILOT_NO_OPEN: "1", PAIRPILOT_AGENT: "copilot", PAIRPILOT_DEBUG_GATE: "1", PAIRPILOT_CONFIG_DIR: path.join(ROOT, ".smoke-workspace", "config") };
  delete env.COPILOT_CLI_PATH;
  const server = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let gateLines = 0;
  server.stdout.on("data", (d) => {
    const text = String(d);
    for (const line of text.split("\n")) {
      if (!/^\[gate\] (preToolUse (view|glob|grep)|permission read)/.test(line)) continue;
      gateLines++;
      note("gate", line.slice(7));
    }
    process.stdout.write(`[server] ${text}`);
  });
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  note("server", `spawned pid ${server.pid} (real Copilot driver)`);

  const stats = {
    says: [] as string[],
    typeResults: [] as Array<{ target?: string; result: string; inserts: number }>,
    interrupted: [] as string[],
    answerAfterInterrupt: undefined as string | undefined,
    runResults: [] as Array<{ target?: string; result: string }>,
    terminal: "",
    insertsTotal: 0,
    maxInsertsInOneEdit: 0,
    questionSent: false,
    asks: 0,
    errors: [] as string[],
    /** Each edit's chapter card: its title (from the model's title parameter?) and how much it typed against a full retype. */
    cards: [] as Array<{ path: string; op: string; title: string; titled: boolean; typeChars: number; eraseChars: number; fullChars: number }>,
    /** The rewind: requested mid-edit, ready once nothing was in flight, held HOLD_MS. */
    hold: { phase: "idle" as "idle" | "requested" | "holding" | "done", pending: "", during: [] as string[], diskChanges: [] as string[], readsDuring: 0, readyAfterMs: 0 },
  };
  let currentInserts = 0;
  let openEdit: string | undefined;
  let overlaps = 0;
  let speechDone = 0;
  let finished = false;
  let sawWork = false;
  let lastStatus = "idle";

  try {
    await waitForHealth();
    const ws = new WebSocket(`ws://localhost:${PORT}/ws?token=${TOKEN}`);
    const send = (m: ClientMessage) => ws.send(JSON.stringify(m));
    await new Promise<void>((res, rej) => {
      ws.once("open", () => res());
      ws.once("error", rej);
    });

    let started = false;
    const start = (model: string) => {
      if (started) return;
      started = true;
      MODEL = model;
      send({ type: "settings", speed: SPEED, muted: false });
      note("navigator→", `(start, ${MODEL}) ${TASK}`);
      send({ type: "start", task: TASK, workspace, model: MODEL });
    };
    let holdRequestedAt = 0;
    const startHold = () => {
      stats.hold.phase = "requested";
      holdRequestedAt = Date.now();
      note("navigator→", "(rewind) step back: hold the driver");
      send({ type: "hold", hold: true, rewind: 1 });
    };
    const done = new Promise<void>((resolve) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as ServerMessage;
        if (stats.hold.phase === "holding" && ["editor_open", "editor_insert", "editor_delete", "editor_saved", "sentence_start", "speak", "term_start", "tool_result", "file_switch", "edit_card", "edit_countdown", "edit_go", "reasoning"].includes(msg.type)) {
          stats.hold.during.push(msg.type);
        }
        switch (msg.type) {
          case "models":
            note("models", `${msg.models.length} models; server default ${msg.defaultModel}`);
            start(MODEL || msg.defaultModel);
            break;
          case "rewind_pending":
            stats.hold.pending = msg.kind;
            note("rewind", `pending: a ${msg.kind} is in flight`);
            break;
          case "rewind_ready":
            if (stats.hold.phase !== "requested") break;
            stats.hold.phase = "holding";
            stats.hold.readyAfterMs = Date.now() - holdRequestedAt;
            note("rewind", `ready after ${stats.hold.readyAfterMs} ms — behind live for ${HOLD_MS / 1000} s`);
            void (async () => {
              const before = await snapshotWorkspace(workspace);
              await new Promise((r) => setTimeout(r, HOLD_MS));
              stats.hold.diskChanges = diffSnapshots(before, await snapshotWorkspace(workspace)).map((c) => `${c.path} (${c.change})`);
              stats.hold.phase = "done";
              note("rewind", `back to live; while behind: ${stats.hold.during.length} frames/results, ${stats.hold.diskChanges.length} disk changes, ${stats.hold.readsDuring} reads`);
              send({ type: "hold", hold: false });
            })();
            break;
          case "status":
            note("status", msg.status);
            if (msg.status === "idle" && sawWork) {
              // Give a queued follow-up a moment to start before declaring the session over.
              setTimeout(() => {
                if (!finished && lastStatus === "idle") {
                  finished = true;
                  resolve();
                }
              }, 3000);
            }
            lastStatus = msg.status;
            break;
          case "transcript":
            note(msg.entry.role, msg.entry.text);
            if (stats.hold.phase === "holding" && msg.entry.role === "tool" && msg.entry.text.startsWith("🔍")) stats.hold.readsDuring++;
            break;
          case "speak": {
            // Simulated browser TTS: "speak" quickly, then report completion.
            const words = msg.text.split(/\s+/).length;
            setTimeout(() => {
              speechDone++;
              send({ type: "speech_done", id: msg.id });
            }, Math.min(1200, 150 + words * 40));
            if (stats.interrupted.length > 0 && stats.answerAfterInterrupt === undefined) stats.answerAfterInterrupt = msg.text;
            break;
          }
          case "edit_card": {
            const c = msg.card;
            stats.cards.push({ path: c.path, op: c.op, title: c.title, titled: c.titled, typeChars: c.typeChars, eraseChars: c.eraseChars, fullChars: c.fullChars });
            note("card", `${c.op} ${c.path} lines ${c.fromLine}–${c.toLine} · "${c.title}"${c.titled ? "" : " (from the explanation)"} · types ${c.typeChars} + erases ${c.eraseChars} of ${c.fullChars}`);
            break;
          }
          case "editor_open":
            if (openEdit !== undefined) overlaps++;
            openEdit = msg.path;
            currentInserts = 0;
            note("editor", `open ${msg.path} (${msg.content.length} chars)`);
            break;
          case "editor_insert":
            currentInserts++;
            stats.insertsTotal++;
            stats.maxInsertsInOneEdit = Math.max(stats.maxInsertsInOneEdit, currentInserts);
            sawWork = true;
            if (!stats.questionSent && currentInserts === 12) {
              stats.questionSent = true;
              note("navigator→", `(voice, mid-edit) ${QUESTION}`);
              send({ type: "utterance", text: QUESTION, via: "voice" });
            } else if (stats.hold.phase === "idle" && stats.answerAfterInterrupt !== undefined && currentInserts === 8) startHold();
            break;
          case "editor_rollback":
            openEdit = undefined;
            note("editor", `ROLLBACK ${msg.path} → ${msg.content.length} chars (after ${currentInserts} incremental inserts)`);
            break;
          case "editor_saved":
            openEdit = undefined;
            note("editor", `saved ${msg.path} (${msg.content.length} chars, ${currentInserts} incremental inserts)`);
            break;
          case "waiting_for_navigator":
            stats.asks++;
            setTimeout(() => {
              const answer = "Yes, sounds good — go ahead.";
              note("navigator→", `(voice answer) ${answer}`);
              send({ type: "utterance", text: answer, via: "voice" });
            }, 500);
            break;
          case "term_start":
            note("term", `$ ${msg.command}`);
            break;
          case "term_data":
            stats.terminal += msg.data;
            break;
          case "term_exit":
            note("term", `exit ${msg.code}${msg.timedOut ? " (timed out)" : ""}${msg.killed ? " (killed)" : ""}`);
            break;
          case "tool_result":
            note("tool_result", `${msg.tool}${msg.target ? ` [${msg.target}]` : ""} → ${msg.result.split("\n")[0]}`);
            if (msg.tool === "say" && msg.result === "said") stats.says.push(msg.result);
            if (msg.tool === "type_code" || msg.tool === "replace_code") stats.typeResults.push({ target: msg.target, result: msg.result, inserts: currentInserts });
            if (msg.result.startsWith("INTERRUPTED")) stats.interrupted.push(`${msg.tool}: ${msg.result}`);
            if (msg.tool === "run_command") stats.runResults.push({ target: msg.target, result: msg.result });
            break;
          case "error":
            stats.errors.push(msg.message);
            note("error", msg.message);
            break;
          default:
            break;
        }
      });
    });

    const timedOut = await Promise.race([done.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), TIMEOUT_MS))]);
    if (timedOut) note("smoke", "TIMED OUT waiting for the session to finish");
    ws.close();

    // ---- assertions ----
    const exists = async (f: string) => !!(await fs.stat(path.join(workspace, f)).catch(() => null));
    const testRun = stats.runResults.find((r) => /--test|test/.test(r.target ?? "") && /exit code 0/.test(r.result));
    const typedOk = stats.typeResults.filter((r) => r.result.startsWith("typed") || r.result.startsWith("replaced"));
    const checks: Array<[string, boolean, string]> = [
      ["at least one say", stats.says.length >= 1, `${stats.says.length} say calls completed`],
      [
        "paced type_code streamed many incremental editor updates",
        typedOk.some((r) => r.inserts >= 20),
        `${stats.insertsTotal} editor_insert events in total; max ${stats.maxInsertsInOneEdit} in one edit; completed edits: ${typedOk.map((r) => `${r.target}(${r.inserts})`).join(", ")}`,
      ],
      ["edits ran one at a time (no overlapping live edits)", overlaps === 0, `${overlaps} overlapping edit(s)`],
      ["mid-edit interruption produced an INTERRUPTED tool result", stats.interrupted.length >= 1, stats.interrupted[0]?.slice(0, 200) ?? "none"],
      ["agent answered the interruption by voice", stats.answerAfterInterrupt !== undefined, stats.answerAfterInterrupt ?? "none"],
      ["fizzbuzz.js exists", await exists("fizzbuzz.js"), path.join(workspace, "fizzbuzz.js")],
      ["fizzbuzz.test.js exists", await exists("fizzbuzz.test.js"), path.join(workspace, "fizzbuzz.test.js")],
      ["test command ran with exit code 0", !!testRun, testRun ? `${testRun.target} → ${testRun.result.split("\n")[0]}` : JSON.stringify(stats.runResults.map((r) => r.result.split("\n")[0]))],
      [
        "a rewind mid-edit held the driver: nothing shown, returned, run or written while behind",
        stats.hold.phase === "done" && stats.hold.during.length === 0 && stats.hold.diskChanges.length === 0,
        stats.hold.phase === "done"
          ? `ready after ${stats.hold.readyAfterMs} ms${stats.hold.pending ? ` (waited for a ${stats.hold.pending})` : ""}; during ${HOLD_MS / 1000} s behind: ${stats.hold.during.length} frames/results [${stats.hold.during.join(", ")}], disk changes [${stats.hold.diskChanges.join(", ")}], built-in reads ${stats.hold.readsDuring}`
          : `never reached (phase ${stats.hold.phase})`,
      ],
      [
        "edits came with chapter titles from the model's title parameter",
        stats.cards.length > 0 && stats.cards.some((c) => c.titled),
        `${stats.cards.filter((c) => c.titled).length} of ${stats.cards.length} edit cards titled by the model: ${stats.cards.map((c) => `"${c.title}"`).join(", ")}`,
      ],
      [
        "replacements typed only what differs",
        stats.cards.some((c) => (c.op === "replace" || c.op === "overwrite") && c.typeChars + c.eraseChars < c.fullChars),
        stats.cards
          .filter((c) => c.op === "replace" || c.op === "overwrite")
          .map((c) => `${c.op} ${c.path}: typed ${c.typeChars} + erased ${c.eraseChars} instead of ${c.fullChars}`)
          .join("; ") || "no replacement happened",
      ],
      ["built-in reads went through the live gate", gateLines > 0 || !log.some((e) => e.kind === "tool" && e.text.startsWith("🔍")), `${gateLines} gated read decision(s) logged`],
      ["session finished (idle) before timeout", !timedOut, timedOut ? "timed out" : "idle"],
    ];
    const ok = checks.every(([, pass]) => pass);
    console.log("\n==== SMOKE RESULTS ====");
    for (const [name, pass, detail] of checks) console.log(`${pass ? "PASS" : "FAIL"}  ${name} — ${detail}`);

    const files: Record<string, string> = {};
    for (const f of ["fizzbuzz.js", "fizzbuzz.test.js"]) files[f] = await fs.readFile(path.join(workspace, f), "utf8").catch(() => "(missing)");
    await writeReport(ok, checks, files, stats.terminal, speechDone);
    return ok ? 0 : 1;
  } finally {
    if (server.pid !== undefined && server.exitCode === null) {
      server.kill("SIGTERM");
      await new Promise((r) => {
        const t = setTimeout(() => {
          if (server.exitCode === null) server.kill("SIGKILL");
          r(undefined);
        }, 8000);
        server.once("exit", () => {
          clearTimeout(t);
          r(undefined);
        });
      });
    }
  }
}

async function writeReport(ok: boolean, checks: Array<[string, boolean, string]>, files: Record<string, string>, terminal: string, speechDone: number) {
  const lines: string[] = [];
  lines.push("# Real Copilot SDK smoke run");
  lines.push("");
  lines.push(`Generated by \`npm run smoke:real\` on ${new Date().toISOString()}.`);
  lines.push("");
  lines.push(`- Model: \`${MODEL}\`  ·  typing speed: ${SPEED} cps  ·  workspace: \`${workspace.replace(os.homedir(), "~")}\``);
  lines.push(`- Task: ${TASK}`);
  lines.push(`- Mid-edit question (injected as voice after 12 incremental editor updates): "${QUESTION}"`);
  lines.push(`- Rewind: after the driver answered, a step back (hold) 8 updates into the next edit, kept behind live for ${HOLD_MS / 1000} s`);
  lines.push(`- Edit transitions: the server's defaults (narration before typing, a 1.2 s pause between edits); every beat went through the gate`);
  lines.push(`- Simulated TTS completions reported: ${speechDone}`);
  lines.push(`- Overall: **${ok ? "PASS" : "FAIL"}**`);
  lines.push("");
  lines.push("## Assertions");
  lines.push("");
  lines.push("| Result | Check | Detail |");
  lines.push("| --- | --- | --- |");
  for (const [name, pass, detail] of checks) lines.push(`| ${pass ? "✅ PASS" : "❌ FAIL"} | ${name} | ${detail.replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 300)} |`);
  lines.push("");
  lines.push("## Event log");
  lines.push("");
  lines.push("Transcript entries, editor milestones, tool results returned to the driver, and terminal events, in order (time since start).");
  lines.push("");
  lines.push("```text");
  for (const e of log) lines.push(`${(e.t / 1000).toFixed(1).padStart(6)}s  ${e.kind.padEnd(12)} ${e.text.replace(/\n/g, "⏎ ").slice(0, 400)}`);
  lines.push("```");
  lines.push("");
  lines.push("## Terminal output");
  lines.push("");
  lines.push("```text");
  lines.push(terminal.trim().slice(-3000));
  lines.push("```");
  for (const [f, content] of Object.entries(files)) {
    lines.push("");
    lines.push(`## ${f} (final)`);
    lines.push("");
    lines.push("```js");
    lines.push(content.trimEnd());
    lines.push("```");
  }
  await fs.mkdir(path.join(ROOT, "docs"), { recursive: true });
  // No personal paths in the committed report.
  await fs.writeFile(path.join(ROOT, "docs/smoke-real-transcript.md"), lines.join("\n").split(os.homedir()).join("~") + "\n");
  console.log(`\nReport written to docs/smoke-real-transcript.md`);
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
