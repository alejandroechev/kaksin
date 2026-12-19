import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { acquireInstanceLock, INSTANCE_LOCK_FILE } from "../src/server/singleInstance";

const BASE = path.resolve(".test-workspaces/single-instance");
let dir: string;

beforeEach(async () => {
  dir = path.join(BASE, `t-${process.pid}-${Math.random().toString(36).slice(2)}`);
  await fs.rm(dir, { recursive: true, force: true });
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const lockFile = () => path.join(dir, INSTANCE_LOCK_FILE);

describe("one Kaksin server per config folder", () => {
  it("takes the folder (made if missing) with its pid; released, the lock file is gone", async () => {
    const lock = await acquireInstanceLock(dir, { pid: 4242, alive: () => false });
    expect(await fs.readFile(lockFile(), "utf8")).toBe("4242");
    lock.release();
    await expect(fs.stat(lockFile())).rejects.toThrow();
  });

  it("refuses while the pid in the lock is alive, saying which pid and what to do", async () => {
    const first = await acquireInstanceLock(dir, { pid: 1111, alive: () => false });
    await expect(acquireInstanceLock(dir, { pid: 2222, alive: (p) => p === 1111 })).rejects.toThrow(
      "Another Kaksin is already running with this settings folder (pid 1111). Stop it or set KAKSIN_CONFIG_DIR.",
    );
    expect(await fs.readFile(lockFile(), "utf8")).toBe("1111");
    first.release();
  });

  it("takes over a lock left by a pid that's dead (or unreadable)", async () => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(lockFile(), "999999");
    const lock = await acquireInstanceLock(dir, { pid: 3333, alive: () => false });
    expect(await fs.readFile(lockFile(), "utf8")).toBe("3333");
    lock.release();
    await fs.writeFile(lockFile(), "garbage");
    (await acquireInstanceLock(dir, { pid: 3334, alive: () => true })).release();
  });

  it("a release never removes a lock another server took meanwhile", async () => {
    const mine = await acquireInstanceLock(dir, { pid: 5555, alive: () => false });
    await fs.writeFile(lockFile(), "6666");
    mine.release();
    expect(await fs.readFile(lockFile(), "utf8")).toBe("6666");
  });
});

describe("the server takes the folder's lock at startup", () => {
  const children: ChildProcess[] = [];
  afterEach(async () => {
    for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) {
      const exited = new Promise((r) => c.once("exit", r));
      c.kill("SIGKILL");
      await exited;
    }
  });

  function server(port: number) {
    const env: NodeJS.ProcessEnv = { ...process.env, KAKSIN_CONFIG_DIR: dir, KAKSIN_PORT: String(port), KAKSIN_NO_OPEN: "1", KAKSIN_AGENT: "fake", KAKSIN_SKIP_COPILOT_DETECT: "1", KAKSIN_DETECT_LOCAL: "0", KAKSIN_WORKSPACE_ROOT: path.join(dir, "ws") };
    const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let out = "";
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => (out += d));
    const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
    return { child, exited, output: () => out };
  }

  async function healthy(port: number): Promise<void> {
    const end = Date.now() + 30_000;
    for (;;) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return;
      } catch {
        /* not yet */
      }
      if (Date.now() > end) throw new Error("the server did not start");
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  it("a second server on the same folder refuses to start; the first releases the lock when stopped", async () => {
    const first = server(4381);
    await healthy(4381);
    expect(await fs.readFile(lockFile(), "utf8")).toBe(String(first.child.pid));
    const second = server(4382);
    expect(await second.exited).not.toBe(0);
    expect(second.output()).toContain(`Another Kaksin is already running with this settings folder (pid ${first.child.pid}). Stop it or set KAKSIN_CONFIG_DIR.`);
    first.child.kill("SIGTERM");
    await first.exited;
    await expect(fs.stat(lockFile())).rejects.toThrow();
  }, 60_000);

  it("a lock left by a dead server is taken over", async () => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(lockFile(), "999999");
    const s = server(4383);
    await healthy(4383);
    expect(await fs.readFile(lockFile(), "utf8")).toBe(String(s.child.pid));
    s.child.kill("SIGINT");
    await s.exited;
    await expect(fs.stat(lockFile())).rejects.toThrow();
  }, 60_000);
});
