import { describe, expect, it } from "vitest";
import { Drafts } from "../src/client/drafts";

describe("the driving tab's drafts (Take the wheel, review #5, #11)", () => {
  it("saves a changed draft conditional on what it last confirmed on disk; one save in flight per file", () => {
    const d = new Drafts();
    d.load("a.js", "one\n");
    d.edit("a.js", "two\n");
    const [first] = d.flush();
    expect(first).toEqual({ path: "a.js", content: "two\n", expected: "one\n", rev: 1 });
    d.edit("a.js", "three\n");
    // Still in flight: the next save waits for its answer.
    expect(d.flush()).toEqual([]);
    expect(d.ack(1)).toBe(true);
    expect(d.flush()).toEqual([{ path: "a.js", content: "three\n", expected: "two\n", rev: 2 }]);
    d.ack(2);
    expect(d.settled()).toBe(true);
    expect(d.flush()).toEqual([]);
  });

  it("keeps each line's own ending when the editor's LF text comes back", () => {
    const d = new Drafts();
    d.load("w.txt", "a\r\nb\nc\r\n");
    d.edit("w.txt", "a\nB\nc\n");
    expect(d.doc("w.txt")).toBe("a\r\nB\nc\r\n");
    // Undo: byte for byte, nothing to save.
    d.edit("w.txt", "a\nb\nc\n");
    expect(d.doc("w.txt")).toBe("a\r\nb\nc\r\n");
    expect(d.flush()).toEqual([]);
  });

  it("a conflict never replaces the draft: keep mine (saved over what's there) or take disk", () => {
    const d = new Drafts();
    d.load("a.js", "one\n");
    d.edit("a.js", "mine\n");
    d.flush();
    d.error(1, { message: "a.js changed on disk", conflict: true, disk: "theirs\n" });
    expect(d.doc("a.js")).toBe("mine\n");
    expect(d.failure("a.js")).toMatchObject({ conflict: true, disk: "theirs\n" });
    expect(d.settled()).toBe(false);
    // A failed file isn't saved again behind their back.
    expect(d.flush()).toEqual([]);
    d.keepMine("a.js");
    expect(d.flush()).toEqual([{ path: "a.js", content: "mine\n", expected: "theirs\n", rev: 2 }]);
    d.ack(2);
    expect(d.settled()).toBe(true);

    const e = new Drafts();
    e.load("b.js", "one\n");
    e.edit("b.js", "mine\n");
    e.flush();
    e.error(1, { message: "changed", conflict: true, disk: "theirs\n" });
    e.takeDisk("b.js");
    expect(e.doc("b.js")).toBe("theirs\n");
    expect(e.flush()).toEqual([]);
    expect(e.settled()).toBe(true);
  });

  it("another failure keeps the draft until they retry or discard it", () => {
    const d = new Drafts();
    d.create("new.js");
    d.edit("new.js", "x\n");
    expect(d.flush()).toEqual([{ path: "new.js", content: "x\n", expected: null, rev: 1 }]);
    d.error(1, { message: "goes through a symbolic link" });
    expect(d.doc("new.js")).toBe("x\n");
    expect(d.settled()).toBe(false);
    d.retry("new.js");
    expect(d.flush()).toEqual([{ path: "new.js", content: "x\n", expected: null, rev: 2 }]);
    d.error(2, { message: "still no" });
    d.discard("new.js");
    expect(d.doc("new.js")).toBeUndefined();
    expect(d.settled()).toBe(true);
  });

  it("an answer for an unknown save is ignored; a new file is saved even when empty", () => {
    const d = new Drafts();
    expect(d.ack(7)).toBe(false);
    d.create("empty.md");
    expect(d.flush()).toEqual([{ path: "empty.md", content: "", expected: null, rev: 1 }]);
  });
});

describe("review r1 f6: a save the server merged", () => {
  it("takes what was committed (disk and, untouched since, the draft); a draft changed since keeps my newer text", () => {
    const d = new Drafts();
    d.load("board:s", "base");
    d.edit("board:s", "mine");
    const [r] = d.flush();
    expect(d.ack(r!.rev, "merged")).toBe(true);
    expect(d.doc("board:s")).toBe("merged");
    expect(d.dirty("board:s")).toBe(false);
    d.edit("board:s", "mine2");
    const [r2] = d.flush();
    d.edit("board:s", "mine3");
    d.ack(r2!.rev, "merged2");
    expect(d.doc("board:s")).toBe("mine3");
    expect(d.flush()[0]).toMatchObject({ expected: "merged2", content: "mine3" });
  });
});

describe("review r2 f1: a merged ack rebases what I drew since", () => {
  it("the next save keeps the other session's additions (and mine)", async () => {
    const { mergeScenes, serializeScene, emptyScene, shapeElement, parseScene } = await import("../src/shared/sketch");
    const sc = (ids: string[]) => serializeScene({ ...emptyScene(), elements: ids.map((id) => shapeElement("rectangle", id, 0, 0, 10, 10)) });
    const d = new Drafts({ rebase: (_path, sent, committed, current) => mergeScenes(sent, committed, current) });
    d.load("board:s", sc([]));
    d.edit("board:s", sc(["A"]));
    const [r] = d.flush();
    d.edit("board:s", sc(["A", "B"]));
    d.ack(r!.rev, sc(["C", "A"]));
    const [next] = d.flush();
    expect(parseScene(next!.content).elements.map((e) => e.id)).toEqual(["C", "A", "B"]);
    expect(next!.expected).toBe(sc(["C", "A"]));
  });
});

describe("review r2 f5: which refused saves are tried again by themselves", () => {
  it("only a refusal because the agent was working; another failure waits for an edit", () => {
    const d = new Drafts({ retryOnEdit: true });
    d.load("a", "");
    d.load("b", "");
    d.edit("a", "x");
    d.edit("b", "y");
    const [ra, rb] = d.flush();
    d.error(ra!.rev, { message: "agent busy", busy: true });
    d.error(rb!.rev, { message: "too big" });
    expect(d.retryBusy()).toEqual(["a"]);
    expect(d.flush().map((r) => r.path)).toEqual(["a"]);
    d.edit("b", "y2");
    expect(d.flush().map((r) => r.path)).toEqual(["b"]);
  });
});

describe("review r3 f3: a board replaced under the same name", () => {
  it("forget drops its draft, its confirmed content, its failure and any answer still to come", async () => {
    const { Drafts } = await import("../src/client/drafts");
    const d = new Drafts();
    d.load("board:plan", "old");
    d.edit("board:plan", "old edited");
    const [save] = d.flush();
    d.forget("board:plan");
    expect(d.has("board:plan")).toBe(false);
    expect(d.ack(save!.rev)).toBe(false);
    expect(d.settled()).toBe(true);
    d.load("board:plan", "");
    expect(d.doc("board:plan")).toBe("");
    expect(d.dirty("board:plan")).toBe(false);
  });
});
