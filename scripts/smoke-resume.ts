/**
 * A real Copilot resume check: start a session with the real Copilot driver, let it do a
 * tiny task, stop the server, start it again, open the stored session and ask what the
 * task was. Passes when the driver resumed its Copilot session (not the summary fallback)
 * and its answer names the file it made. Uses your Copilot CLI login; config and
 * workspace stay under .smoke-workspace/.
 */
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import type { ClientMessage, ServerMessage } from "../src/shared/protocol";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PORT = Number(process.env.SMOKE_PORT ?? 4321);
/** The local credential the server checks (the smoke run is a script: no page to read it from). */
const TOKEN = randomBytes(24).toString("hex");
const BASE = path.join(ROOT, ".smoke-workspace", "resume");
const CONFIG = path.join(BASE, "config");
const TIMEOUT_MS = 5 * 60_000;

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

function client(session?: string) {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws?token=${TOKEN}${session ? `&session=${session}` : ""}`);
  const got: ServerMessage[] = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as ServerMessage;
    got.push(m);
    if (m.type === "transcript") console.log(`  [${m.entry.role}] ${m.entry.text.slice(0, 160)}`);
    // Simulated speech: report each utterance done at once.
    if (m.type === "speak") send({ type: "speech_done", id: m.id });
  });
  const send = (m: ClientMessage) => ws.send(JSON.stringify(m));
  return { ws, got, send, open: new Promise<void>((r, j) => (ws.once("open", () => r()), ws.once("error", j))) };
}

async function until(cond: () => boolean, what: string, ms = TIMEOUT_MS): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const idle = (got: ServerMessage[], after: number) => got.slice(after).some((m) => m.type === "status" && m.status === "idle");

async function main(): Promise<number> {
  await fs.rm(BASE, { recursive: true, force: true });
  await fs.mkdir(path.join(BASE, "ws"), { recursive: true });
  const checks: [string, boolean, string][] = [];

  console.log("1) First run: a tiny task");
  let server = serve();
  await ready();
  const a = client();
  await a.open;
  a.send({ type: "settings", speed: 0, muted: true });
  a.send({ type: "start", task: "Create greet.js that prints the words hello pairspective. One small step only, then tell me it's done.", workspace: path.join(BASE, "ws", "greet") });
  await until(() => a.got.some((m) => m.type === "session_started"), "session start", 60_000);
  const id = (a.got.find((m) => m.type === "session_started") as Extract<ServerMessage, { type: "session_started" }>).session.id;
  const startedAt = a.got.length;
  await until(() => idle(a.got, startedAt) && a.got.some((m) => m.type === "tool_result" && m.tool === "type_code"), "the first turn");
  const cards = a.got.filter((m): m is Extract<ServerMessage, { type: "edit_card" }> => m.type === "edit_card").map((m) => m.card);
  checks.push(["the edit came with a chapter title from the model", cards.some((c) => c.titled), cards.map((c) => `"${c.title}"${c.titled ? "" : " (fallback)"}`).join(", ") || "no edit card"]);
  a.ws.close();
  await stop(server);

  const stored = JSON.parse(await fs.readFile(path.join(CONFIG, "sessions", `${id}.json`), "utf8"));
  const handle = stored.resume?.handle?.sessionId;
  checks.push(["the session was stored with a Copilot session id", typeof handle === "string", String(handle)]);

  console.log("2) After a restart: resume and ask");
  server = serve();
  await ready();
  const b = client(id);
  await b.open;
  b.send({ type: "settings", speed: 0, muted: true });
  await until(() => b.got.some((m) => m.type === "hello"), "hello", 30_000);
  const hello = b.got.find((m) => m.type === "hello") as Extract<ServerMessage, { type: "hello" }>;
  checks.push(["hello: the stored session, resumed, with its transcript", hello.session?.id === id && hello.resumed && hello.transcript.length > 2, `${hello.transcript.length} entries`]);
  const askedAt = b.got.length;
  b.send({ type: "utterance", text: "What was the task I gave you at the start? Answer in one short sentence with say, and don't change any files." });
  await until(() => idle(b.got, askedAt) && b.got.slice(askedAt).some((m) => m.type === "transcript" && m.entry.role === "agent"), "the answer");
  const after = b.got.slice(askedAt).filter((m): m is Extract<ServerMessage, { type: "transcript" }> => m.type === "transcript");
  const resumedNote = after.find((m) => /^Resumed with|^Restarted the driver/.test(m.entry.text))?.entry.text ?? "";
  checks.push(["the Copilot session itself resumed (no summary fallback)", resumedNote.startsWith("Resumed with"), resumedNote]);
  const answer = after.filter((m) => m.entry.role === "agent").map((m) => m.entry.text).join(" ");
  checks.push(["the driver remembers the task", /greet/i.test(answer), answer]);
  b.ws.close();
  await stop(server);

  console.log("\n==== RESUME SMOKE ====");
  for (const [name, ok, detail] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${detail.slice(0, 200)}`);
  return checks.every(([, ok]) => ok) ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
