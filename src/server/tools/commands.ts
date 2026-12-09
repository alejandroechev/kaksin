import { spawn } from "node:child_process";

export interface CommandResult {
  code: number | null;
  output: string;
  timedOut: boolean;
  killed: boolean;
}

export interface RunOptions {
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onData?: (data: string) => void;
  tailBytes?: number;
}

/** Run a shell command in its own process group; kill the whole group on abort/timeout. */
export function runShell(command: string, opts: RunOptions): Promise<CommandResult> {
  const tailBytes = opts.tailBytes ?? 4096;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let killed = false;
    const child = spawn("/bin/sh", ["-c", command], {
      cwd: opts.cwd,
      detached: true,
      env: { ...process.env, FORCE_COLOR: "0", CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const append = (buf: Buffer) => {
      const s = buf.toString("utf8");
      output += s;
      if (output.length > tailBytes * 4) output = output.slice(-tailBytes * 2);
      opts.onData?.(s);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    const killGroup = () => {
      if (child.pid === undefined || child.exitCode !== null) return;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
      setTimeout(() => {
        try {
          if (child.pid !== undefined && child.exitCode === null) process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      }, 2000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    const onAbort = () => {
      killed = true;
      killGroup();
    };
    if (opts.signal?.aborted) onAbort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (code: number | null) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ code, output: output.slice(-tailBytes), timedOut, killed });
    };
    child.on("error", (err) => {
      append(Buffer.from(`\n[spawn error] ${err.message}\n`));
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}
