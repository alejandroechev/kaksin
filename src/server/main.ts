// The user's shell may point COPILOT_CLI_PATH at a newer Copilot CLI whose protocol this
// SDK version doesn't speak; always use the SDK's bundled runtime instead.
delete process.env.COPILOT_CLI_PATH;

import { startApp } from "./app";
import { copilotAgentFactory } from "./agent/copilotAgent";
import { fakeAgentFactory } from "./agent/fakeAgent";

const port = Number(process.env.PAIRPILOT_PORT ?? 4317);
const factory = process.env.PAIRPILOT_AGENT === "fake" ? fakeAgentFactory : copilotAgentFactory;

const app = await startApp({
  port,
  factory,
  workspaceRoot: process.env.PAIRPILOT_WORKSPACE_ROOT || undefined,
});
console.log(`PairPilot (${factory.kind} driver) listening on ${app.url}`);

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
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
