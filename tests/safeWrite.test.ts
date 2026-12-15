import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { conditionalWrite } from "../src/server/core/safeWrite";

const ROOT = path.resolve(".test-workspaces", `safe-write-${process.pid}`);
let n = 0;
let ws: string;
let outside: string;

beforeEach(async () => {
  ws = path.join(ROOT, `w${++n}`, "workspace");
  outside = path.join(ROOT, `w${n}`, "outside");
  await fs.mkdir(ws, { recursive: true });
  await fs.mkdir(outside, { recursive: true });
});
afterAll(async () => {
  await fs.rm(ROOT, { recursive: true, force: true });
});

describe("the navigator's save stays in the workspace (review #1)", () => {
  it("refuses a path through a symlinked parent folder, and writes nothing outside", async () => {
    await fs.symlink(outside, path.join(ws, "linked"));
    const out = await conditionalWrite(ws, "linked/evil.js", "x", null);
    expect(out).toMatchObject({ ok: false, reason: "path" });
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("refuses a symlinked target file (its target is never written)", async () => {
    await fs.writeFile(path.join(outside, "secret.txt"), "keep\n");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(ws, "secret.txt"));
    const out = await conditionalWrite(ws, "secret.txt", "pwned\n", "keep\n");
    expect(out).toMatchObject({ ok: false, reason: "path" });
    expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe("keep\n");
    expect(await fs.readdir(outside)).toEqual(["secret.txt"]);
  });

  it("refuses a path that escapes lexically", async () => {
    expect(await conditionalWrite(ws, "../outside/x.js", "x", null)).toMatchObject({ ok: false, reason: "path" });
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("works when the workspace itself is reached through a symlink (the root is trusted)", async () => {
    const alias = path.join(ROOT, `w${n}`, "alias");
    await fs.symlink(ws, alias);
    expect(await conditionalWrite(alias, "src/a.js", "a\n", null)).toMatchObject({ ok: true, before: null });
    expect(await fs.readFile(path.join(ws, "src/a.js"), "utf8")).toBe("a\n");
  });

  it("creates missing folders inside the workspace and leaves no temp file behind", async () => {
    expect(await conditionalWrite(ws, "deep/er/new.md", "hi\n", null)).toEqual({ ok: true, before: null });
    expect(await fs.readdir(path.join(ws, "deep/er"))).toEqual(["new.md"]);
  });
});

describe("conditional, atomic writes (review #7)", () => {
  it("an update applies only if the file is still what the navigator last saw", async () => {
    await fs.writeFile(path.join(ws, "a.js"), "one\n");
    expect(await conditionalWrite(ws, "a.js", "two\n", "one\n")).toEqual({ ok: true, before: "one\n" });
    expect(await conditionalWrite(ws, "a.js", "three\n", "one\n")).toEqual({ ok: false, reason: "conflict", disk: "two\n", message: expect.stringContaining("changed on disk") });
    expect(await fs.readFile(path.join(ws, "a.js"), "utf8")).toBe("two\n");
    expect(await fs.readdir(ws)).toEqual(["a.js"]);
  });

  it("a create never replaces a file that appeared meanwhile — even one created between the check and the write", async () => {
    await fs.writeFile(path.join(ws, "b.js"), "theirs\n");
    expect(await conditionalWrite(ws, "b.js", "mine\n", null)).toMatchObject({ ok: false, reason: "conflict", disk: "theirs\n" });
    // A file that appears after the check: the no-replace link still refuses it.
    const racing = conditionalWrite(ws, "c.js", "mine\n", null, { beforeCommit: () => fs.writeFile(path.join(ws, "c.js"), "raced\n") });
    expect(await racing).toMatchObject({ ok: false, reason: "conflict", disk: "raced\n" });
    expect(await fs.readFile(path.join(ws, "c.js"), "utf8")).toBe("raced\n");
    expect((await fs.readdir(ws)).sort()).toEqual(["b.js", "c.js"]);
  });

  it("an update re-checks the file right before it replaces it", async () => {
    await fs.writeFile(path.join(ws, "d.js"), "one\n");
    const out = await conditionalWrite(ws, "d.js", "mine\n", "one\n", { beforeCommit: () => fs.writeFile(path.join(ws, "d.js"), "external\n") });
    expect(out).toMatchObject({ ok: false, reason: "conflict", disk: "external\n" });
    expect(await fs.readFile(path.join(ws, "d.js"), "utf8")).toBe("external\n");
    expect(await fs.readdir(ws)).toEqual(["d.js"]);
  });

  it("a parent folder swapped for a symlink before the commit is caught", async () => {
    await fs.mkdir(path.join(ws, "sub"));
    const out = await conditionalWrite(ws, "sub/e.js", "e\n", null, {
      beforeCommit: async () => {
        await fs.rm(path.join(ws, "sub"), { recursive: true, force: true });
        await fs.symlink(outside, path.join(ws, "sub"));
      },
    });
    expect(out).toMatchObject({ ok: false });
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("keeps an existing file's mode", async () => {
    await fs.writeFile(path.join(ws, "run.sh"), "echo 1\n", { mode: 0o755 });
    await fs.chmod(path.join(ws, "run.sh"), 0o755);
    expect(await conditionalWrite(ws, "run.sh", "echo 2\n", "echo 1\n")).toMatchObject({ ok: true });
    expect((await fs.stat(path.join(ws, "run.sh"))).mode & 0o777).toBe(0o755);
  });
});
