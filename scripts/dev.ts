/**
 * `npm run dev`: API/WebSocket server with reload (tsx watch, port 4317) plus the Vite
 * dev server (http://localhost:5173, proxies /ws and /api to the server).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";

// One local token for both: the server checks it, Vite puts it in the page it serves.
const env: NodeJS.ProcessEnv = { ...process.env, PAIRSPECTIVE_NO_OPEN: "1", PAIRSPECTIVE_TOKEN: process.env.PAIRSPECTIVE_TOKEN || randomBytes(24).toString("hex") };
delete env.COPILOT_CLI_PATH;

const children: ChildProcess[] = [
  spawn("npx", ["tsx", "watch", "src/server/main.ts"], { stdio: "inherit", env }),
  spawn("npx", ["vite", "--open"], { stdio: "inherit", env }),
];

let exiting = false;
function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  for (const c of children) if (c.pid !== undefined && c.exitCode === null) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 500);
}
for (const c of children) c.on("exit", (code) => shutdown(code ?? 0));
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
