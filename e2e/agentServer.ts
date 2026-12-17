/**
 * The second E2E server: Pairspective on first run (no saved choice, no PAIRSPECTIVE_AGENT),
 * with ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL pointing at a fake Anthropic API (:4392, so
 * the Claude Agent SDK is detected and drives a session), a fake OpenAI-compatible server
 * (:4391) and a fake Gemini API (:4394) for "Test connection" and sessions.
 */
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { startFakeOpenAI } from "../tests/fakes/fakeOpenAI";
import { startFakeAnthropic, type FakeStep } from "../tests/fakes/fakeAnthropic";
import { startFakeGemini } from "../tests/fakes/fakeGemini";

export const AGENT_E2E = {
  port: 4319,
  openaiPort: 4391,
  anthropicPort: 4392,
  /** POST /reset: back to first run (so the spec can repeat against one server). */
  controlPort: 4393,
  geminiPort: 4394,
  /** An isolated HOME: the config lands in <home>/.pairspective, never the user's real one. */
  home: path.resolve(".test-workspaces/e2e-agent-home"),
  /** The OpenAI-compatible fake only accepts this key. */
  /** Obviously fake keys (only the local fake servers know them). */
  openaiKey: "sk-e2e-FAKE-openai-key-123456",
  envAnthropicKey: "sk-ant-e2e-FAKE-envkey-000111",
  geminiKey: "AIza-e2e-FAKE-gemini-key-424242",
  adder: "module.exports = (a, b) => a + b;\n",
};

/** What every fake model does: greet, type the adder, run it, finish. */
export const ADDER_SCRIPT: FakeStep[] = [
  { text: "Starting.", tool: { name: "say", input: { text: "Hi! Let's build a tiny adder." } } },
  { tool: { name: "type_code", input: { path: "add.js", code: AGENT_E2E.adder, explanation: "A one-line adder." } } },
  { tool: { name: "run_command", input: { command: `node -e "console.log(require('./add.js')(2, 3))"`, explanation: "Let's check it." } } },
  { text: "Done: add.js adds two numbers." },
];

async function main() {
  await fs.rm(AGENT_E2E.home, { recursive: true, force: true });
  await fs.mkdir(path.join(AGENT_E2E.home, "PairspectiveWorkspace"), { recursive: true });
  // The repo's package.json is ESM; sessions' workspaces live below this one.
  await fs.writeFile(path.join(AGENT_E2E.home, "PairspectiveWorkspace", "package.json"), '{ "type": "commonjs" }\n');
  for (const k of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|OPENAI_|AZURE_OPENAI_|AWS_|CLAUDE_CODE_|CLOUD_ML_|GOOGLE_|GCLOUD_|GEMINI_|OPENROUTER_|GROQ_|PAIRSPECTIVE_)/.test(k)) delete process.env[k];
  }
  Object.assign(process.env, {
    PAIRSPECTIVE_PORT: String(AGENT_E2E.port),
    PAIRSPECTIVE_NO_OPEN: "1",
    HOME: AGENT_E2E.home,
    PAIRSPECTIVE_SKIP_COPILOT_DETECT: "1",
    PAIRSPECTIVE_DETECT_LOCAL: "0",
    PAIRSPECTIVE_WORKSPACE_ROOT: path.join(AGENT_E2E.home, "PairspectiveWorkspace"),
    // The isolated home is inside this project's repository: git mustn't look above it.
    GIT_CEILING_DIRECTORIES: AGENT_E2E.home,
    ANTHROPIC_API_KEY: AGENT_E2E.envAnthropicKey,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${AGENT_E2E.anthropicPort}`,
  });
  await startFakeOpenAI({ port: AGENT_E2E.openaiPort, requireKey: AGENT_E2E.openaiKey, script: ADDER_SCRIPT });
  await startFakeAnthropic({ port: AGENT_E2E.anthropicPort, requireKey: AGENT_E2E.envAnthropicKey, script: ADDER_SCRIPT });
  await startFakeGemini({ port: AGENT_E2E.geminiPort, requireKey: AGENT_E2E.geminiKey, script: ADDER_SCRIPT });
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
