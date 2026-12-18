import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentChanges, diffSnapshots, findRenames, snapshotContents, snapshotWorkspace } from "../src/server/tools/snapshot";
import { listFiles } from "../src/server/files";

let dirs: string[] = [];
async function tmp(): Promise<string> {
  await fs.mkdir(path.resolve(".test-workspaces"), { recursive: true });
  const dir = await fs.mkdtemp(path.resolve(".test-workspaces", "snap-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const d of dirs) await fs.rm(d, { recursive: true, force: true });
  dirs = [];
});

describe("workspace snapshots", () => {
  it("hashes every file by relative path, skipping vendor dirs", async () => {
    const dir = await tmp();
    await fs.mkdir(path.join(dir, "src"));
    await fs.mkdir(path.join(dir, "node_modules/x"), { recursive: true });
    await fs.writeFile(path.join(dir, "a.js"), "a");
    await fs.writeFile(path.join(dir, "src/b.js"), "b");
    await fs.writeFile(path.join(dir, "node_modules/x/i.js"), "i");
    const snap = await snapshotWorkspace(dir);
    expect(Object.keys(snap).sort()).toEqual(["a.js", "src/b.js"]);
    await fs.writeFile(path.join(dir, "a.js"), "changed");
    expect((await snapshotWorkspace(dir))["a.js"]).not.toBe(snap["a.js"]);
  });

  it("names added, modified and deleted files, sorted", () => {
    expect(diffSnapshots({ "a.js": "1", "b.js": "2", "c.js": "3" }, { "a.js": "1", "b.js": "9", "d.txt": "4" })).toEqual([
      { path: "b.js", change: "modified" },
      { path: "c.js", change: "deleted" },
      { path: "d.txt", change: "added" },
    ]);
    expect(diffSnapshots({ a: "1" }, { a: "1" })).toEqual([]);
  });
});

describe("renames (git mv) in a snapshot diff", () => {
  it("a file deleted and another added with the same content is a rename; the rest stay as they are", () => {
    const changes = diffSnapshots({ "a.js": "h1", "b.js": "h2", "c.js": "h3" }, { "src/a.js": "h1", "b.js": "h9", "c.js": "h3", "d.js": "h4" });
    expect(findRenames(changes, { "a.js": "h1", "b.js": "h2", "c.js": "h3" }, { "src/a.js": "h1", "b.js": "h9", "c.js": "h3", "d.js": "h4" })).toEqual({
      renames: [{ from: "a.js", to: "src/a.js" }],
      rest: [
        { path: "b.js", change: "modified" },
        { path: "d.js", change: "added" },
      ],
    });
  });
});

describe("what a command can change: never build output, never what .gitignore ignores", () => {
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  async function write(dir: string, files: Record<string, string>) {
    for (const [p, c] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true });
      await fs.writeFile(path.join(dir, p), c);
    }
  }

  it("a git repository: .gitignore (nested too) and .git/info/exclude are honoured; build dirs always skipped", async () => {
    const dir = await tmp();
    sh(dir, "init", "-q");
    await write(dir, { ".gitignore": "*.log\nsecret/\n", "src/.gitignore": "gen.rs\n", "src/main.rs": "fn main() {}\n", "Cargo.toml": "[package]\n" });
    await fs.appendFile(path.join(dir, ".git", "info", "exclude"), "local.txt\n");
    const before = await snapshotContents(dir);
    await write(dir, {
      "target/debug/x": "bin",
      "target/.rustc_info.json": "{}",
      "build/out.o": "o",
      "dist/app.js": "d",
      "app.log": "log",
      "secret/key": "k",
      "src/gen.rs": "// generated",
      "local.txt": "mine",
      "src/main.rs": "fn main() { println!(); }\n",
      "src/lib.rs": "pub fn f() {}\n",
    });
    const after = await snapshotContents(dir);
    expect(contentChanges(before, after).map((c) => c.path)).toEqual(["src/lib.rs", "src/main.rs"]);
    expect(Object.keys(await snapshotWorkspace(dir)).sort()).toEqual([".gitignore", "Cargo.toml", "src/.gitignore", "src/lib.rs", "src/main.rs"]);
  });

  it("no git (a fresh `cargo new` without a repository): build dirs still skipped, and a .gitignore is still read", async () => {
    const dir = await tmp();
    await write(dir, { ".gitignore": "*.tmp\n/out/\n", "src/main.rs": "fn main() {}\n" });
    const before = await snapshotContents(dir);
    await write(dir, { "target/debug/.cargo-lock": "", "target/debug/.fingerprint/a/b": "x", "x.tmp": "t", "out/o.txt": "o", "src/out/kept.rs": "k", "src/main.rs": "fn main() { 1; }\n" });
    const after = await snapshotContents(dir);
    expect(contentChanges(before, after).map((c) => c.path)).toEqual(["src/main.rs", "src/out/kept.rs"]);
  });

  it("the file list skips build output and ignored files too", async () => {
    const dir = await tmp();
    sh(dir, "init", "-q");
    await write(dir, { ".gitignore": "*.log\n", "a.rs": "a", "target/debug/x": "b", "b.log": "l" });
    expect(await listFiles(dir)).toEqual([".gitignore", "a.rs"]);
  });
});
