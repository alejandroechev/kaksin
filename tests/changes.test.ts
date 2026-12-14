import { describe, expect, it } from "vitest";
import { changeHunks, changeCounts, nextChange, prevChange } from "../src/shared/changes";

const BASE = ["function fizzbuzz(n) {", "  const out = [];", '    if (i % 3 === 0) out.push("Fizz");', "  return out;", "}", "", "// debug", "console.log(1);", ""].join("\n");

describe("changeHunks", () => {
  it("is empty without changes", () => {
    expect(changeHunks("a\nb\n", "a\nb\n")).toEqual([]);
  });

  it("marks added lines, modified lines and deletions (with the removed text)", () => {
    const now = [
      "function fizzbuzz(n) {",
      "  const out = [];",
      '    if (i % 15 === 0) out.push("FizzBuzz");',
      '    else if (i % 3 === 0) out.push("Fizz");',
      "  return out;",
      "}",
      "",
    ].join("\n");
    const hunks = changeHunks(BASE, now);
    expect(hunks).toEqual([
      { kind: "mod", start: 3, end: 3, removed: ['    if (i % 3 === 0) out.push("Fizz");'] },
      { kind: "add", start: 4, end: 4, removed: [] },
      { kind: "del", start: 6, end: 6, removed: ["", "// debug", "console.log(1);"] },
    ]);
    expect(changeCounts(hunks)).toEqual({ added: 1, removed: 3, modified: 1 });
  });

  it("anchors a deletion at the top of the file to line 0", () => {
    expect(changeHunks("x\ny\n", "y\n")).toEqual([{ kind: "del", start: 0, end: 0, removed: ["x"] }]);
  });

  it("treats everything as added when there was no file", () => {
    expect(changeHunks(null, "a\nb")).toEqual([{ kind: "add", start: 1, end: 2, removed: [] }]);
    expect(changeHunks(null, "")).toEqual([]);
    expect(changeHunks(null, "a\nb\n")).toEqual([{ kind: "add", start: 1, end: 2, removed: [] }]);
  });

  it("stays correct while a line is being typed mid-file", () => {
    const base = "a\nb\nc\n";
    expect(changeHunks(base, "a\nb\nne\nc\n")).toEqual([{ kind: "add", start: 3, end: 3, removed: [] }]);
    expect(changeHunks(base, "a\nbX\nc\n")).toEqual([{ kind: "mod", start: 2, end: 2, removed: ["b"] }]);
    // A CRLF file compares by line content.
    expect(changeHunks("a\r\nb\r\n", "a\r\nb\r\n")).toEqual([]);
  });
});

describe("next / previous change", () => {
  const hunks = changeHunks("a\nb\nc\nd\ne\nf\n", "A\nb\nc\nD\ne\n");
  it("finds the next change after a line, wrapping around", () => {
    expect(hunks.map((h) => [h.kind, h.start])).toEqual([
      ["mod", 1],
      ["mod", 4],
      ["del", 5],
    ]);
    expect(nextChange(hunks, 1)?.start).toBe(4);
    expect(nextChange(hunks, 4)?.start).toBe(5);
    expect(nextChange(hunks, 5)?.start).toBe(1);
    expect(prevChange(hunks, 4)?.start).toBe(1);
    expect(prevChange(hunks, 1)?.start).toBe(5);
    expect(nextChange([], 1)).toBeNull();
  });
});
