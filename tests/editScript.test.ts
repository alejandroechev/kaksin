import { describe, expect, it } from "vitest";
import { applyHunks, diffLines, editScript, miniDiff, splitLinesKeep, hunkStats, lineRange } from "../src/shared/editScript";

const OLD = [
  "  for (let i = 1; i <= n; i++) {\n",
  '    if (i % 15 === 0) out.push("FizzBuzz");\n',
  '    else if (i % 3 === 0) out.push("Fizz");\n',
  "    else out.push(String(i));\n",
  "  }\n",
  "  return out;\n",
].join("");
const NEW = OLD.replace("    else out.push", '    else if (i % 5 === 0) out.push("Buzz");\n    else out.push');

describe("splitLinesKeep", () => {
  it("keeps each line's terminator, so joining gives the text back", () => {
    expect(splitLinesKeep("")).toEqual([]);
    expect(splitLinesKeep("a")).toEqual(["a"]);
    expect(splitLinesKeep("a\nb\r\nc")).toEqual(["a\n", "b\r\n", "c"]);
    expect(splitLinesKeep("a\n")).toEqual(["a\n"]);
  });
});

describe("diffLines", () => {
  it("finds the changed blocks around the longest common subsequence of lines", () => {
    expect(diffLines(["a", "b", "c"], ["a", "b", "c"])).toEqual([]);
    expect(diffLines(["a", "c"], ["a", "b", "c"])).toEqual([{ aStart: 1, aEnd: 1, bStart: 1, bEnd: 2 }]);
    expect(diffLines(["a", "b", "c"], ["a", "c"])).toEqual([{ aStart: 1, aEnd: 2, bStart: 1, bEnd: 1 }]);
    expect(diffLines(["a", "b", "c", "d"], ["a", "x", "c", "y"])).toEqual([
      { aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 },
      { aStart: 3, aEnd: 4, bStart: 3, bEnd: 4 },
    ]);
    expect(diffLines([], ["a"])).toEqual([{ aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 }]);
  });

  it("falls back to one block for very large inputs (bounded work)", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`);
    expect(diffLines(a, b, 1000)).toEqual([{ aStart: 0, aEnd: 3000, bStart: 0, bEnd: 3000, big: true }]);
  });
});

describe("editScript", () => {
  it("is empty when nothing changes", () => {
    expect(editScript("same\n", "same\n")).toEqual([]);
  });

  it("only types the one new line of the mock (unchanged lines never move)", () => {
    const hunks = editScript(OLD, NEW);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toEqual({ at: OLD.indexOf("    else out.push"), del: 0, ins: '    else if (i % 5 === 0) out.push("Buzz");\n' });
    expect(applyHunks(OLD, hunks)).toBe(NEW);
  });

  it("refines a changed line to the characters that differ", () => {
    const hunks = editScript('    if (i % 3 === 0) out.push("Fizz");\n', '    else if (i % 3 === 0) out.push("Fizz");\n');
    expect(hunks).toEqual([{ at: 4, del: 0, ins: "else " }]);
  });

  it("orders hunks bottom-up so earlier offsets stay valid while applying", () => {
    const from = "a\nb\nc\nd\n";
    const to = "A\nb\nc\nD\n";
    const hunks = editScript(from, to);
    expect(hunks.map((h) => h.at)).toEqual([6, 0]);
    expect(applyHunks(from, hunks)).toBe(to);
  });

  it("never splits a surrogate pair or a CRLF's meaning (the result is byte-identical)", () => {
    const from = "x 😀 y\r\n";
    const to = "x 😁 y\n";
    const hunks = editScript(from, to);
    for (const h of hunks) {
      const del = from.slice(h.at, h.at + h.del);
      for (const s of [del, h.ins]) {
        expect(/^[\uDC00-\uDFFF]/.test(s) || /[\uD800-\uDBFF]$/.test(s)).toBe(false);
      }
    }
    expect(applyHunks(from, hunks)).toBe(to);
  });

  it("exhaustively reproduces the target for every pair of short texts", () => {
    const alphabet = ["a", "b", "\n"];
    const texts: string[] = [""];
    for (let len = 1; len <= 4; len++) {
      const prev = texts.filter((t) => t.length === len - 1);
      for (const p of prev) for (const c of alphabet) texts.push(p + c);
    }
    let checked = 0;
    for (const from of texts) {
      for (const to of texts) {
        const hunks = editScript(from, to);
        expect(applyHunks(from, hunks)).toBe(to);
        for (let i = 1; i < hunks.length; i++) expect(hunks[i]!.at + hunks[i]!.del).toBeLessThanOrEqual(hunks[i - 1]!.at);
        const { typed, erased } = hunkStats(hunks);
        expect(typed + erased).toBeLessThanOrEqual(from.length + to.length);
        checked++;
      }
    }
    expect(checked).toBe(121 * 121);
  });

  it("reproduces random larger texts (seeded fuzz), including CRLF and emoji", () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const parts = ["const a = 1;", "return x;", "\n", "\r\n", "😀", "😁", "  ", "if (a) {", "}", "b"];
    const make = () => Array.from({ length: Math.floor(rnd() * 30) }, () => parts[Math.floor(rnd() * parts.length)]).join("");
    for (let i = 0; i < 400; i++) {
      const from = make();
      const to = rnd() < 0.5 ? make() : from.replace(/b/g, "bb").replace("return", "yield");
      expect(applyHunks(from, editScript(from, to))).toBe(to);
      // A tiny budget exercises the anchors and the atomic fallback.
      expect(applyHunks(from, editScript(from, to, 50))).toBe(to);
    }
  });

  it("leaves the unchanged lines between two changes untouched", () => {
    const from = "one\nkeep1\nkeep2\nthree\n";
    const to = "ONE\nkeep1\nkeep2\nTHREE\n";
    const hunks = editScript(from, to);
    const kept = [from.indexOf("keep1"), from.indexOf("keep2\n") + 6];
    for (const h of hunks) expect(h.at >= kept[1]! || h.at + h.del <= kept[0]!).toBe(true);
  });
});

describe("edit summaries", () => {
  it("counts typed and erased characters", () => {
    expect(hunkStats([{ at: 0, del: 3, ins: "ab" }, { at: 9, del: 0, ins: "xyz" }])).toEqual({ typed: 5, erased: 3 });
  });

  it("gives the 1-based line range the hunks touch in the old text", () => {
    const text = "a\nb\nc\nd\n";
    expect(lineRange(text, [{ at: 4, del: 2, ins: "C\n" }])).toEqual({ fromLine: 3, toLine: 3, from: 4, to: 6 });
    expect(lineRange(text, [{ at: 6, del: 0, ins: "x" }, { at: 2, del: 1, ins: "B" }])).toEqual({ fromLine: 2, toLine: 4, from: 2, to: 6 });
    expect(lineRange(text, [])).toBeNull();
  });

  it("makes a short preview diff with git-style counts", () => {
    const d = miniDiff("a\nb\nc\n", "a\nB\nc\nd\n");
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.lines).toEqual([
      { k: "-", text: "b" },
      { k: "+", text: "B" },
      { k: "+", text: "d" },
    ]);
    expect(miniDiff("", "x\ny\nz\n", 2).lines).toEqual([
      { k: "+", text: "x" },
      { k: "+", text: "y" },
    ]);
  });
});

describe("large files", () => {
  it("anchors on unchanged unique lines past the budget: a header and footer change stay small", () => {
    const body = Array.from({ length: 2500 }, (_, i) => `  line ${i} = compute(${i});\n`).join("");
    const from = `// header v1\n${body}// footer v1\n`;
    const to = `// header v2\n// (two lines now)\n${body}// footer v2\n`;
    const hunks = editScript(from, to);
    expect(applyHunks(from, hunks)).toBe(to);
    const { typed, erased } = hunkStats(hunks);
    expect(typed + erased).toBeLessThan(40);
    expect(hunks.some((h) => h.atomic)).toBe(false);
  });

  it("a region still beyond the budget (no anchors) is one atomic hunk", () => {
    const from = "x\n".repeat(30);
    const to = "y\n".repeat(30);
    const hunks = editScript(from, to, 100);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.atomic).toBe(true);
    expect(applyHunks(from, hunks)).toBe(to);
  });

  it("finds the line range of 30,000 hunks in one pass", () => {
    const text = "abc\n".repeat(30_000);
    const hunks = Array.from({ length: 30_000 }, (_, i) => ({ at: (29_999 - i) * 4, del: 1, ins: "A" }));
    const t0 = performance.now();
    expect(lineRange(text, hunks)).toEqual({ fromLine: 1, toLine: 30_000, from: 0, to: 119_997 });
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
