import { defineConfig, devices } from "@playwright/test";

const PORT = 4318;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 860 },
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 860 } } }],
  webServer: {
    command: "tsx src/server/main.ts",
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PAIRPILOT_AGENT: "fake",
      PAIRPILOT_NO_OPEN: "1",
      PAIRPILOT_PORT: String(PORT),
      PAIRPILOT_WORKSPACE_ROOT: ".test-workspaces/e2e-root",
    },
  },
});
