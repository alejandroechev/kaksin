import { describe, expect, it } from "vitest";
import { readingTimeMs, splitSentences } from "../src/shared/sentences";
import { isEcho } from "../src/shared/echo";

describe("splitSentences", () => {
  it("splits on sentence punctuation and trims", () => {
    expect(splitSentences("Hello there. How are you? Great!  ")).toEqual(["Hello there.", "How are you?", "Great!"]);
  });
  it("keeps trailing text without punctuation", () => {
    expect(splitSentences("First one. and then some")).toEqual(["First one.", "and then some"]);
  });
  it("collapses whitespace and returns [] for empty text", () => {
    expect(splitSentences("  \n ")).toEqual([]);
    expect(splitSentences("a\n\nb.")).toEqual(["a b."]);
  });
  it("splits very long sentences at commas or spaces under the limit", () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(", ") + ".";
    const parts = splitSentences(long, 100);
    expect(parts.length).toBeGreaterThan(3);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(100);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(long);
  });
  it("merges tiny fragments into the next sentence", () => {
    expect(splitSentences("Use e.g. a map.")).toEqual(["Use e.g. a map."]);
    expect(splitSentences("1. Write it.")).toEqual(["1. Write it."]);
  });
});

describe("readingTimeMs", () => {
  it("is ~200 wpm with a floor", () => {
    expect(readingTimeMs("one two three four five six seven eight nine ten".repeat(2))).toBeGreaterThan(400);
    expect(readingTimeMs(Array(200).fill("w").join(" "))).toBe(60_000);
    expect(readingTimeMs("hi")).toBe(400);
  });
});

describe("isEcho", () => {
  const spoken = "I'm writing the fizzbuzz function. It loops from one to n.";
  it("flags recognition of the agent's own speech", () => {
    expect(isEcho("writing the fizzbuzz function", spoken)).toBe(true);
    expect(isEcho("I'm writing the fizz buzz function", spoken)).toBe(true);
    expect(isEcho("It loops from one to N", spoken)).toBe(true);
  });
  it("lets genuine navigator speech through", () => {
    expect(isEcho("wait why not use a switch", spoken)).toBe(false);
    expect(isEcho("can you use typescript instead", spoken)).toBe(false);
  });
  it("treats an empty result as echo (nothing to send) and anything as non-echo when silent", () => {
    expect(isEcho("   ", spoken)).toBe(true);
    expect(isEcho("hello", "")).toBe(false);
  });
});
