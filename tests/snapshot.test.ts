import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diffSnapshots, findRenames, snapshotWorkspace } from "../src/server/tools/snapshot";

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
