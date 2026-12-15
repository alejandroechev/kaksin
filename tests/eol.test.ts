import { describe, expect, it } from "vitest";
import { lfOffset, rawOffset, rawSlice, restoreEol, toLf } from "../src/shared/eol";

describe("one newline form for the editor (review #6)", () => {
  const raw = "a\r\nbc\rd\ne";
  it("normalizes CRLF and CR to LF", () => {
    expect(toLf(raw)).toBe("a\nbc\nd\ne");
    expect(toLf("plain\n")).toBe("plain\n");
  });

  it("maps offsets both ways", () => {
    // raw:  a \r \n b c \r d \n e   ->  lf: a \n b c \n d \n e
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((o) => lfOffset(raw, o))).toEqual([0, 1, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((o) => rawOffset(raw, o))).toEqual([0, 1, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("slices the original text, newlines as they were", () => {
    expect(rawSlice(raw, 0, 2)).toBe("a\r\n");
    expect(rawSlice(raw, 2, 5)).toBe("bc\r");
  });
});

describe("the navigator's edit keeps each line's own ending (Take the wheel, review #11)", () => {
  it("an untouched line keeps its terminator; an edited line takes the one it replaces", () => {
    expect(restoreEol("a\r\nb\nc\r\n", "a\nB\nc\n")).toBe("a\r\nB\nc\r\n");
  });

  it("a new line takes the ending of the line before it", () => {
    expect(restoreEol("a\r\nb\n", "a\nx\nb\n")).toBe("a\r\nx\r\nb\n");
    expect(restoreEol("a\nb\r\n", "a\nb\nx\n")).toBe("a\nb\r\nx\r\n");
  });

  it("undoing back to the file restores it byte for byte", () => {
    for (const raw of ["a\r\nb\nc\r\n", "x\ry\r\nz", "", "only\r\n", "\r\n\n\r"]) expect(restoreEol(raw, toLf(raw))).toBe(raw);
  });

  it("the final newline follows the edit (added with the file's dominant ending, or removed)", () => {
    expect(restoreEol("a\r\nb", "a\nb\n")).toBe("a\r\nb\r\n");
    expect(restoreEol("a\r\nb\r\n", "a\nb")).toBe("a\r\nb");
  });

  it("an LF-only file stays LF; a new file is LF", () => {
    expect(restoreEol("a\nb\n", "a\nb\nc\n")).toBe("a\nb\nc\n");
    expect(restoreEol("", "x\ny\n")).toBe("x\ny\n");
  });
});
