// The user's shell may point COPILOT_CLI_PATH at a newer Copilot CLI whose protocol this
// SDK version doesn't speak; always use the SDK's bundled runtime instead.
delete process.env.COPILOT_CLI_PATH;

import fs from "node:fs/promises";
import path from "node:path";
import { SessionStore } from "./sessionStore";
import { GlobalSettings } from "./globalSettings";
import { startApp } from "./app";
import { copilotAgentFactory } from "./agent/copilotAgent";
import { AgentSettings, ConfigStore, defaultConfigDir } from "./agent/agentSettings";
import { AgentService } from "./agent/service";
import { detectEnvironment, httpProbe } from "./agent/detect";

const port = Number(process.env.PAIRPILOT_PORT ?? 4317);

// The driver: PAIRPILOT_AGENT / _PROVIDER / _MODEL / _BASE_URL, else the choice saved in
// ~/.pairpilot/config.json (made on the start screen), else GitHub Copilot.
const settings = await AgentSettings.open(new ConfigStore(defaultConfigDir()), process.env);
const agents = new AgentService(settings, {
  detect: () =>
    detectEnvironment({
      env: process.env,
      // PAIRPILOT_DETECT_LOCAL=0: don't probe for a local Ollama / LM Studio.
      probe: (url) => (process.env.PAIRPILOT_DETECT_LOCAL === "0" ? Promise.resolve(false) : httpProbe(url)),
      exists: (f) =>
        fs
          .access(f)
          .then(() => true)
          .catch(() => false),
      copilot: async () => {
        if (process.env.PAIRPILOT_SKIP_COPILOT_DETECT === "1") return { ok: false, error: "not checked (PAIRPILOT_SKIP_COPILOT_DETECT=1)" };
        let timer: NodeJS.Timeout | undefined;
        try {
          const models = await Promise.race([
            copilotAgentFactory.listModels(),
            new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("no answer within 20 s")), 20_000))),
          ]);
          return { ok: models.length > 0, models: models.length, ...(models.length ? {} : { error: "no models available" }) };
        } finally {
          clearTimeout(timer);
        }
      },
    }),
});

// Stored sessions: ~/.pairpilot/sessions/<id>.json (dir 0700, files 0600).
const store = new SessionStore(path.join(defaultConfigDir(), "sessions"));
const maxRunning = Number(process.env.PAIRPILOT_MAX_RUNNING);

// The settings, global for now (every session and tab): ~/.pairpilot/settings.json (0600);
// the first time, from the most recently used stored session's.
const settingsStore = await GlobalSettings.open(path.join(defaultConfigDir(), "settings.json"), {
  seed: async () => (await store.list()).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.settings,
});

const app = await startApp({
  port,
  agents,
  store,
  settings: settingsStore,
  ...(Number.isFinite(maxRunning) && maxRunning > 0 ? { maxRunning } : {}),
  workspaceRoot: process.env.PAIRPILOT_WORKSPACE_ROOT || undefined,
  // The local credential scripts send (x-pairpilot-token, /ws?token=); random per start unless given.
  token: process.env.PAIRPILOT_TOKEN || undefined,
  allowedHosts: (process.env.PAIRPILOT_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
});
const sel = settings.selection();
console.log(`PairPilot (${sel.agent} driver${sel.agent === "copilot" || sel.agent === "fake" ? "" : `, ${sel.provider}`}) listening on ${app.url}`);
if (!process.env.PAIRPILOT_TOKEN) console.log(`Local API token (scripts send it as x-pairpilot-token, or /ws?token=): ${app.token}`);

if (!process.env.PAIRPILOT_NO_OPEN) {
  const { default: open } = await import("open");
  open(app.url).catch(() => console.log(`Open ${app.url} in Chrome.`));
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  console.log("Shutting down…");
  const t = setTimeout(() => process.exit(0), 5000);
  t.unref();
  await app.close().catch(() => undefined);
  // Detection may have started the Copilot runtime even when another backend drives.
  await copilotAgentFactory.shutdown().catch(() => undefined);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

/** For e2e/agentServer.ts (which imports this entry point). */
export { agents };
