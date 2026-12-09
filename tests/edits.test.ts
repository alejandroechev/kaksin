import { describe, expect, it } from "vitest";
import { LiveEdit, applyReplace, findExactlyOnce } from "../src/server/core/edits";
import { PathError, resolveInWorkspace } from "../src/server/core/paths";

describe("findExactlyOnce / applyReplace", () => {
  it("replaces a snippet that occurs exactly once", () => {
    const r = applyReplace("a\nb\nc\n", "b\n", "B\nB2\n");
    expect(r).toEqual({ ok: true, index: 2, content: "a\nB\nB2\nc\n" });
  });
  it("rejects a missing snippet", () => {
    const r = findExactlyOnce("hello", "bye");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/not found/);
  });
  it("rejects an ambiguous snippet and reports the count", () => {
    const r = applyReplace("x x x", "x", "y");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/3 times/);
  });
  it("counts overlapping occurrences as ambiguous", () => {
    expect(findExactlyOnce("aaa", "aa").ok).toBe(false);
  });
  it("rejects an empty snippet", () => {
    expect(findExactlyOnce("abc", "").ok).toBe(false);
  });
});

describe("LiveEdit", () => {
  it("applies inserts/deletes progressively and rolls back to the original", () => {
    const e = new LiveEdit("f.js", "const a = 1;\n");
    e.insert(13, "const b");
    e.insert(20, " = 2;\n");
    expect(e.current).toBe("const a = 1;\nconst b = 2;\n");
    e.delete(0, 13);
    expect(e.current).toBe("const b = 2;\n");
    expect(e.rollback()).toBe("const a = 1;\n");
    expect(e.current).toBe("const a = 1;\n");
  });
  it("overwrite mode starts from an empty base but rolls back to the file on disk", () => {
    const e = new LiveEdit("f.js", "old");
    e.setBase("");
    e.insert(0, "new");
    expect(e.current).toBe("new");
    expect(e.rollback()).toBe("old");
  });
});

describe("resolveInWorkspace", () => {
  const root = "/work/space";
  it("resolves relative paths inside the workspace", () => {
    expect(resolveInWorkspace(root, "src/a.js")).toBe("/work/space/src/a.js");
    expect(resolveInWorkspace(root, "./b.js")).toBe("/work/space/b.js");
    expect(resolveInWorkspace(root, "src/../c.js")).toBe("/work/space/c.js");
  });
  it.each(["../x.js", "../../etc/passwd", "/etc/passwd", "src/../../x", ".", "", "a\0b"])("rejects %j", (p) => {
    expect(() => resolveInWorkspace(root, p)).toThrow(PathError);
  });
  it("rejects sibling folders sharing the prefix", () => {
    expect(() => resolveInWorkspace(root, "../space-evil/x")).toThrow(PathError);
  });
});
