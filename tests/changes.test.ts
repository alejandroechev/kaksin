import { describe, expect, it } from "vitest";
import { attributeHunks, changeHunks, changeCounts, lineAuthors, nextChange, prevChange } from "../src/shared/changes";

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

describe("change marks stay cheap while typing", () => {
  it("diffs a 2,000-line file changed at the top, the bottom and mid-file within a few ms", () => {
    const base = Array.from({ length: 2000 }, (_, i) => (i % 10 === 0 ? "}" : `const v${i} = ${i};`)).join("\n");
    const lines = base.split("\n");
    lines[0] = "// changed header";
    lines[1999] = "// changed footer";
    lines.splice(1000, 0, "const typing = 'half");
    const now = lines.join("\n");
    expect(changeHunks(base, now).map((h) => [h.kind, h.start, h.end])).toEqual([
      ["mod", 1, 1],
      ["add", 1001, 1001],
      ["mod", 2001, 2001],
    ]);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) changeHunks(base, `${now}${i}`);
    expect((performance.now() - t0) / 20).toBeLessThan(5);
  });
});

describe("who changed each line", () => {
  it("attributes added and modified lines to the agent or the navigator (the last to write them)", () => {
    const versions = [
      { content: "a\nb\nc\n", author: null },
      { content: "a\nB\nc\nd\n", author: "agent" as const },
      { content: "a\nB\nC\nd\ne\n", author: "navigator" as const },
    ];
    const current = "a\nB\nC\nd\ne\n";
    expect(lineAuthors(versions, current, null)).toEqual([null, "agent", "navigator", "agent", "navigator", null]);
    const hunks = attributeHunks(changeHunks("a\nb\nc\n", current), lineAuthors(versions, current, null));
    expect(hunks.map((h) => [h.kind, h.start, h.end, h.author ?? "agent"])).toEqual([
      ["mod", 2, 2, "agent"],
      ["mod", 3, 3, "navigator"],
      ["add", 4, 4, "agent"],
      ["add", 5, 5, "navigator"],
    ]);
  });

  it("unsaved edits in the editor belong to whoever is typing", () => {
    const versions = [{ content: "a\n", author: null }];
    expect(lineAuthors(versions, "a\nmine\n", "navigator")).toEqual([null, "navigator", null]);
  });
});
