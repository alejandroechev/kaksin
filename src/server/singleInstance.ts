/**
 * One Kaksin server per config (settings) folder: its sessions, settings and boards are
 * written by that server alone, so changes need no cross-process locking. At startup the
 * server takes `<config>/kaksin.pid` (created exclusively, holding its pid); a lock whose
 * pid is still alive refuses the start, one left by a process that died is taken over.
 */
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export const INSTANCE_LOCK_FILE = "kaksin.pid";

export interface InstanceLock {
  readonly file: string;
  /** Removes the lock (only if it is still this server's). Synchronous: safe in an exit handler. */
  release(): void;
}

/** A process with this pid exists (EPERM: it does, owned by someone else). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function acquireInstanceLock(dir: string, opts: { pid?: number; alive?: (pid: number) => boolean } = {}): Promise<InstanceLock> {
  const pid = opts.pid ?? process.pid;
  const alive = opts.alive ?? pidAlive;
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, INSTANCE_LOCK_FILE);
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.writeFile(file, String(pid), { flag: "wx", mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 5) throw e;
      const holder = Number((await fs.readFile(file, "utf8").catch(() => "")).trim());
      if (Number.isInteger(holder) && holder > 0 && holder !== pid && alive(holder)) {
        throw new Error(`Another Kaksin is already running with this settings folder (pid ${holder}). Stop it or set KAKSIN_CONFIG_DIR.`);
      }
      // Left by a server that's gone: taken over.
      await fs.rm(file, { force: true });
      continue;
    }
    // Two servers taking over the same stale lock at once: only the one whose pid stayed runs.
    if ((await fs.readFile(file, "utf8").catch(() => "")).trim() !== String(pid)) continue;
    return {
      file,
      release: () => {
        try {
          if (fsSync.readFileSync(file, "utf8").trim() === String(pid)) fsSync.rmSync(file, { force: true });
        } catch {
          // Already gone.
        }
      },
    };
  }
}
