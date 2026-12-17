import type { APIRequestContext } from "@playwright/test";

/** The E2E server's local token (playwright.config.ts). */
export const E2E_TOKEN = "e2e-local-token";

/** The settings are global on the server: each test starts from the defaults. */
export async function resetSettings(request: APIRequestContext): Promise<void> {
  const res = await request.post("/api/settings", { headers: { "content-type": "application/json", "x-pairspective-token": E2E_TOKEN }, data: { reset: true } });
  if (!res.ok()) throw new Error(`settings reset: ${res.status()}`);
}
