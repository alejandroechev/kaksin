import { defineConfig, devices } from "@playwright/test";

const PORT = 4318;
/** The E2E server's local token (see e2e/settings.ts). */
const E2E_TOKEN = "e2e-local-token";
/** e2e/agentServer.ts: first run, with fake OpenAI / Anthropic servers (see AGENT_E2E). */
const AGENT_PORT = 4319;
const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 860 } };

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    viewport: { width: 1440, height: 860 },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", testIgnore: /(agent|sessions)\.spec\.ts/, use: { ...desktop, baseURL: `http://localhost:${PORT}` } },
    // Starts (and restarts) its own server on :4320 with an isolated HOME.
    { name: "sessions", testMatch: /sessions\.spec\.ts/, use: desktop },
    { name: "agent", testMatch: /agent\.spec\.ts/, use: { ...desktop, baseURL: `http://localhost:${AGENT_PORT}` } },
  ],
  webServer: [
    {
      // A fresh config (and so no stored sessions) per run.
      command: "node -e \"require('fs').rmSync('.test-workspaces/e2e-config',{recursive:true,force:true})\" && tsx src/server/main.ts",
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        PAIRSPECTIVE_AGENT: "fake",
        PAIRSPECTIVE_NO_OPEN: "1",
        PAIRSPECTIVE_PORT: String(PORT),
        PAIRSPECTIVE_WORKSPACE_ROOT: ".test-workspaces/e2e-root",
        // Never the user's ~/.pairspective.
        PAIRSPECTIVE_CONFIG_DIR: ".test-workspaces/e2e-config",
        PAIRSPECTIVE_SKIP_COPILOT_DETECT: "1",
        PAIRSPECTIVE_DETECT_LOCAL: "0",
        // Each test leaves a session behind (some waiting for an answer): don't hit the limit.
        PAIRSPECTIVE_MAX_RUNNING: "50",
        // A driving tab that closes gets the wheel handed back for it after this long.
        PAIRSPECTIVE_WHEEL_GRACE_MS: "3000",
        // The specs reset the (global) settings before each test through the local API.
        PAIRSPECTIVE_TOKEN: E2E_TOKEN,
        // The test folders are inside this project's repository: git mustn't look above them.
        GIT_CEILING_DIRECTORIES: `${process.cwd()}/.test-workspaces`,
      },
    },
    {
      command: "tsx e2e/agentServer.ts",
      url: `http://localhost:${AGENT_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
