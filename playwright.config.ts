import { defineConfig, devices } from "@playwright/test";

const PORT = 4318;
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
    { name: "chromium", testIgnore: /agent\.spec\.ts/, use: { ...desktop, baseURL: `http://localhost:${PORT}` } },
    { name: "agent", testMatch: /agent\.spec\.ts/, use: { ...desktop, baseURL: `http://localhost:${AGENT_PORT}` } },
  ],
  webServer: [
    {
      command: "tsx src/server/main.ts",
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        PAIRPILOT_AGENT: "fake",
        PAIRPILOT_NO_OPEN: "1",
        PAIRPILOT_PORT: String(PORT),
        PAIRPILOT_WORKSPACE_ROOT: ".test-workspaces/e2e-root",
        // Never the user's ~/.pairpilot.
        PAIRPILOT_CONFIG_DIR: ".test-workspaces/e2e-config",
        PAIRPILOT_SKIP_COPILOT_DETECT: "1",
        PAIRPILOT_DETECT_LOCAL: "0",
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
