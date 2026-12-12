/**
 * The second E2E server: PairPilot on first run (no saved choice, no PAIRPILOT_AGENT),
 * with a fake OpenAI-compatible server (:4391) and a fake Anthropic API (:4392) for the
 * Agent step's "Test connection" and a real OpenAI Agents SDK session.
 */
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { startFakeOpenAI } from "../tests/fakes/fakeOpenAI";
import { startFakeAnthropic } from "../tests/fakes/fakeAnthropic";

export const AGENT_E2E = {
  port: 4319,
  openaiPort: 4391,
  anthropicPort: 4392,
  /** POST /reset: back to first run (so the spec can repeat against one server). */
  controlPort: 4393,
  /** An isolated HOME: the config lands in <home>/.pairpilot, never the user's real one. */
  home: path.resolve(".test-workspaces/e2e-agent-home"),
  /** The OpenAI-compatible fake only accepts this key. */
  /** Obviously fake keys (only the local fake servers know them). */
  openaiKey: "sk-e2e-FAKE-openai-key-123456",
  envAnthropicKey: "sk-ant-e2e-FAKE-envkey-000111",
  adder: "module.exports = (a, b) => a + b;\n",
};

async function main() {
  await fs.rm(AGENT_E2E.home, { recursive: true, force: true });
  await fs.mkdir(path.join(AGENT_E2E.home, "PairPilotWorkspace"), { recursive: true });
  // The repo's package.json is ESM; sessions' workspaces live below this one.
  await fs.writeFile(path.join(AGENT_E2E.home, "PairPilotWorkspace", "package.json"), '{ "type": "commonjs" }\n');
  for (const k of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|OPENAI_|AZURE_OPENAI_|AWS_|CLAUDE_CODE_|CLOUD_ML_|GOOGLE_|GCLOUD_|PAIRPILOT_)/.test(k)) delete process.env[k];
  }
  Object.assign(process.env, {
    PAIRPILOT_PORT: String(AGENT_E2E.port),
    PAIRPILOT_NO_OPEN: "1",
    HOME: AGENT_E2E.home,
    PAIRPILOT_SKIP_COPILOT_DETECT: "1",
    PAIRPILOT_DETECT_LOCAL: "0",
    PAIRPILOT_WORKSPACE_ROOT: path.join(AGENT_E2E.home, "PairPilotWorkspace"),
    ANTHROPIC_API_KEY: AGENT_E2E.envAnthropicKey,
  });
  await startFakeOpenAI({
    port: AGENT_E2E.openaiPort,
    requireKey: AGENT_E2E.openaiKey,
    script: [
      { text: "Starting.", tool: { name: "say", input: { text: "Hi! Let's build a tiny adder." } } },
      { tool: { name: "type_code", input: { path: "add.js", code: AGENT_E2E.adder, explanation: "A one-line adder." } } },
      { tool: { name: "run_command", input: { command: `node -e "console.log(require('./add.js')(2, 3))"`, explanation: "Let's check it." } } },
      { text: "Done: add.js adds two numbers." },
    ],
  });
  await startFakeAnthropic({ port: AGENT_E2E.anthropicPort, requireKey: AGENT_E2E.envAnthropicKey, script: [] });
  const { agents } = await import("../src/server/main");
  http
    .createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/reset") {
        res.writeHead(404).end();
        return;
      }
      agents.reset().then(
        () => res.writeHead(200).end("ok"),
        (e: Error) => res.writeHead(500).end(e.message),
      );
    })
    .listen(AGENT_E2E.controlPort, "127.0.0.1");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve("e2e/agentServer.ts")) void main();
