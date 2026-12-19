import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { BoardStore, workspaceKey } from "../src/server/boards";
import { boardListNote, boardNameOf, boardNameProblem, exportPath, isBoardPath } from "../src/shared/boards";

const ROOT = path.resolve(".test-workspaces", `boards-${process.pid}`);
let root: string;
let ws: string;
beforeEach(async () => {
  await fs.mkdir(ROOT, { recursive: true });
  const base = await fs.mkdtemp(path.join(ROOT, "t-"));
  root = path.join(base, "config", "boards");
  ws = path.join(base, "ws");
  await fs.mkdir(ws, { recursive: true });
});

async function listing(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string, rel: string) {
    for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      out.push(`${rel}${e.name}`);
      if (e.isDirectory()) await walk(path.join(d, e.name), `${rel}${e.name}/`);
    }
  }
  await walk(dir, "");
  return out.sort();
}

describe("board paths", () => {
  it("recognises board:<name> paths", () => {
    expect(isBoardPath("board:plan")).toBe(true);
    expect(isBoardPath("src/board:plan")).toBe(false);
    expect(boardNameOf("board: Login sketch ")).toBe("Login sketch");
    expect(boardNameOf("a.ts")).toBeNull();
  });
  it("checks names", () => {
    expect(boardNameProblem("plan")).toBeNull();
    expect(boardNameProblem("")).toMatch(/needs a name/);
    expect(boardNameProblem("a/b")).toMatch(/can't contain/);
    expect(boardNameProblem("x".repeat(61))).toMatch(/at most 60/);
  });
  it("lists boards for a prompt", () => {
    expect(boardListNote([], 0)).toBe("");
    expect(boardListNote([{ id: "1", name: "checkout", type: "sketch", createdAt: 0, updatedAt: 0 }], 120_000)).toBe("[Boards] checkout (sketch, changed 2 min ago). Address one as board:<name>.");
  });
  it("builds safe export paths", () => {
    expect(exportPath("Login sketch", "svg")).toBe("design/login-sketch.svg");
    expect(exportPath("plan", "md", "docs/")).toBe("docs/plan.md");
    expect(exportPath("plan", "md", ".")).toBe("plan.md");
    expect(exportPath("plan", "md", "../x")).toBeNull();
    expect(exportPath("plan", "md", "/etc")).toBeNull();
    expect(exportPath("plan", "md", ".git/hooks")).toBeNull();
  });
});

describe("BoardStore", () => {
  it("creates, lists and reads boards under the config dir, writing nothing in the workspace", async () => {
    const store = new BoardStore(root);
    const boards = store.forWorkspace(ws);
    await boards.create("plan", "notes");
    await boards.create("login", "sketch");
    const list = await boards.list();
    expect(list.map((b) => [b.name, b.type])).toEqual([
      ["login", "sketch"],
      ["plan", "notes"],
    ]);
    expect(await boards.read("plan")).toMatchObject({ type: "notes", content: "" });
    expect(JSON.parse((await boards.read("login"))!.content)).toMatchObject({ type: "excalidraw", elements: [] });
    expect(await listing(ws)).toEqual([]);
    const files = await listing(root);
    expect(files.some((f) => f.endsWith(".json"))).toBe(true);
    const st = await fs.stat(path.join(root, files.find((f) => f.endsWith(".json") && !f.endsWith("workspace.json"))!));
    expect(st.mode & 0o777).toBe(0o600);
  });

  it("refuses a duplicate name (any case) and a bad name", async () => {
    const boards = new BoardStore(root).forWorkspace(ws);
    await boards.create("Plan", "notes");
    await expect(boards.create("plan", "sketch")).rejects.toThrow(/already exists/);
    await expect(boards.create("a/b", "notes")).rejects.toThrow(/can't contain/);
  });

  it("shares boards across sessions on the same folder, not another", async () => {
    const other = path.join(path.dirname(ws), "other");
    await fs.mkdir(other);
    const store = new BoardStore(root);
    await store.forWorkspace(ws).create("plan", "notes");
    expect((await new BoardStore(root).forWorkspace(ws).list()).map((b) => b.name)).toEqual(["plan"]);
    expect(await store.forWorkspace(other).list()).toEqual([]);
    expect(workspaceKey(ws)).not.toBe(workspaceKey(other));
  });

  it("survives a restart", async () => {
    await new BoardStore(root).forWorkspace(ws).create("plan", "notes");
    await new BoardStore(root).forWorkspace(ws).write("plan", "# Plan\n", "");
    const again = new BoardStore(root).forWorkspace(ws);
    expect((await again.read("plan"))!.content).toBe("# Plan\n");
  });

  it("renames and deletes", async () => {
    const store = new BoardStore(root);
    const boards = store.forWorkspace(ws);
    await boards.create("plan", "notes");
    await boards.write("plan", "x", "");
    await boards.rename("plan", "roadmap");
    expect((await boards.list()).map((b) => b.name)).toEqual(["roadmap"]);
    expect((await boards.read("roadmap"))!.content).toBe("x");
    expect(await boards.read("plan")).toBeNull();
    await boards.delete("roadmap");
    expect(await boards.list()).toEqual([]);
    expect(await new BoardStore(root).forWorkspace(ws).list()).toEqual([]);
  });

  it("writes notes only if they are still what the writer last saw", async () => {
    const boards = new BoardStore(root).forWorkspace(ws);
    await boards.create("plan", "notes");
    expect(await boards.write("plan", "a", "")).toMatchObject({ ok: true, before: "", content: "a" });
    const out = await boards.write("plan", "b", "");
    expect(out).toMatchObject({ ok: false, reason: "conflict", disk: "a" });
    expect((await boards.read("plan"))!.content).toBe("a");
  });

  it("writes a missing board as a conflict (null: must not exist)", async () => {
    const boards = new BoardStore(root).forWorkspace(ws);
    expect(await boards.write("nope", "a", "")).toMatchObject({ ok: false, reason: "missing" });
  });

  it("merges sketches per element (last write wins) when the scene changed meanwhile", async () => {
    const boards = new BoardStore(root).forWorkspace(ws);
    await boards.create("s", "sketch");
    const base = (await boards.read("s"))!.content;
    const el = (id: string, x: number) => ({ id, type: "rectangle", x, y: 0, width: 10, height: 10, version: 1, isDeleted: false });
    const scene = (els: unknown[]) => JSON.stringify({ ...JSON.parse(base), elements: els });
    // Another session adds A; this one (from the base) adds B: both stay.
    expect((await boards.write("s", scene([el("A", 0)]), base)).ok).toBe(true);
    const out = await boards.write("s", scene([el("B", 50)]), base);
    expect(out.ok).toBe(true);
    const ids = JSON.parse((await boards.read("s"))!.content).elements.map((e: { id: string }) => e.id).sort();
    expect(ids).toEqual(["A", "B"]);
  });

  it("tells listeners when a workspace's boards change", async () => {
    const store = new BoardStore(root);
    const seen: string[] = [];
    store.onChange((key) => seen.push(key));
    await store.forWorkspace(ws).create("plan", "notes");
    expect(seen).toEqual([workspaceKey(ws)]);
  });
});

describe("review r1: board identity, other processes, clashes", () => {
  it("f2: a sketch save adding an id another save added meanwhile is a conflict, nothing dropped", async () => {
    const boards = new BoardStore(root).forWorkspace(ws);
    await boards.create("s", "sketch");
    const base = (await boards.read("s"))!.content;
    const scene = (id: string, x: number) => JSON.stringify({ ...JSON.parse(base), elements: [{ id, type: "rectangle", x, y: 0, width: 10, height: 10, version: 1 }] });
    expect((await boards.write("s", scene("email", 0), base)).ok).toBe(true);
    const out = await boards.write("s", scene("email", 99), base);
    expect(out).toMatchObject({ ok: false, reason: "conflict" });
    expect(JSON.parse((await boards.read("s"))!.content).elements[0].x).toBe(0);
  });

  it("f7: a write meant for a board that was deleted and re-created under the same name is refused", async () => {
    const boards = new BoardStore(root).forWorkspace(ws);
    const first = await boards.create("plan", "notes");
    await boards.delete("plan");
    await boards.create("plan", "sketch");
    const out = await boards.write("plan", "# x", "", { id: first.id });
    expect(out).toMatchObject({ ok: false, reason: "missing" });
    expect((await boards.read("plan"))!.type).toBe("sketch");
    const now = (await boards.read("plan"))!;
    expect((await boards.write("plan", now.content, now.content, { id: now.id })).ok).toBe(true);
  });

  it("f7: a write naming the wrong type is refused", async () => {
    const boards = new BoardStore(root).forWorkspace(ws);
    await boards.create("plan", "notes");
    expect(await boards.write("plan", "{}", "", { type: "sketch" })).toMatchObject({ ok: false, reason: "missing" });
  });

  it("f8: another server on the same config dir changed a note: the conflict check sees it", async () => {
    const a = new BoardStore(root).forWorkspace(ws);
    await a.create("plan", "notes");
    expect((await a.read("plan"))!.content).toBe("");
    const b = new BoardStore(root).forWorkspace(ws);
    expect((await b.write("plan", "from b", "")).ok).toBe(true);
    expect(await a.write("plan", "from a", "")).toMatchObject({ ok: false, reason: "conflict", disk: "from b" });
    expect((await a.read("plan"))!.content).toBe("from b");
  });
});

describe("review r2 f4: one writer at a time across processes", () => {
  it("two Kaksin processes saving a note from the same version: exactly one wins", async () => {
    const a = new BoardStore(root).forWorkspace(ws);
    await a.create("plan", "notes");
    const b = new BoardStore(root).forWorkspace(ws);
    await b.read("plan");
    for (let i = 0; i < 10; i++) {
      const base = (await a.read("plan"))!.content;
      const outs = await Promise.all([a.write("plan", `a${i}`, base), b.write("plan", `b${i}`, base)]);
      expect(outs.filter((o) => o.ok).length).toBe(1);
    }
  });

  it("a rename in one process keeps the content another process wrote", async () => {
    const a = new BoardStore(root).forWorkspace(ws);
    await a.create("plan", "notes");
    const b = new BoardStore(root).forWorkspace(ws);
    expect((await b.write("plan", "from b", "")).ok).toBe(true);
    await a.rename("plan", "roadmap");
    expect((await new BoardStore(root).forWorkspace(ws).read("roadmap"))!.content).toBe("from b");
  });

  it("a stale lock (a crashed process) doesn't block forever", async () => {
    const a = new BoardStore(root).forWorkspace(ws);
    await a.create("plan", "notes");
    const lock = path.join(a.dir, ".lock");
    await fs.writeFile(lock, "999999");
    const old = new Date(Date.now() - 60_000);
    await fs.utimes(lock, old, old);
    expect((await a.write("plan", "x", "")).ok).toBe(true);
  });
});

describe("review r3 f9: the size limit is on what gets committed", () => {
  it("a merge that would grow the board over the limit is refused, and the disk stays as it was", async () => {
    const { serializeScene, emptyScene, shapeElement } = await import("../src/shared/sketch");
    const { MAX_BOARD_BYTES } = await import("../src/shared/boards");
    const s = new BoardStore(root).forWorkspace(ws);
    await s.create("ui", "sketch");
    const base = (await s.read("ui"))!.content;
    const big = "x".repeat(Math.floor(MAX_BOARD_BYTES * 0.6));
    const img = (id: string) => ({ ...shapeElement("rectangle", id, 0, 0, 10, 10), type: "image", fileId: `f-${id}` });
    const theirs = serializeScene({ ...emptyScene(), elements: [img("a")], files: { "f-a": { id: "f-a", dataURL: big } } });
    expect((await s.write("ui", theirs, base)).ok).toBe(true);
    const mine = serializeScene({ ...emptyScene(), elements: [img("b")], files: { "f-b": { id: "f-b", dataURL: big } } });
    const out = await s.write("ui", mine, base);
    expect(out.ok).toBe(false);
    expect((await s.read("ui"))!.content).toBe(theirs);
  });
});
