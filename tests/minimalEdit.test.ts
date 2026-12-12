import { describe, expect, it } from "vitest";
import { minimalEdit } from "../src/client/minimalEdit";

describe("minimalEdit (a selection survives the driver's typing)", () => {
  it("keeps the common prefix and suffix", () => {
    expect(minimalEdit("abc", "abc")).toBeNull();
    expect(minimalEdit("const a", "const a = 1;")).toEqual({ start: 7, end: 7, text: " = 1;" });
    expect(minimalEdit("a\nOLD\nb", "a\nNEW\nb")).toEqual({ start: 2, end: 5, text: "NEW" });
    expect(minimalEdit("aaa", "aa")).toEqual({ start: 2, end: 3, text: "" });
  });
});
