import { describe, expect, it } from "vitest";
import { ReasoningNarrator } from "../src/shared/reasoning";

describe("the reasoning summary, narrated (each sentence once, only whole ones, a couple per update)", () => {
  it("speaks only complete sentences, without markdown, a heading isn't a sentence", () => {
    const n = new ReasoningNarrator();
    expect(n.take("**Weighing options**\n\nDeciding how to cover the edge cases…")).toEqual(["Deciding how to cover the edge cases…"]);
  });

  it("never re-reads a sentence, and skips a streaming delta's unfinished tail", () => {
    const n = new ReasoningNarrator();
    expect(n.take("I need to check the loop. Then the")).toEqual(["I need to check the loop."]);
    expect(n.take("I need to check the loop. Then the test")).toEqual([]);
    expect(n.take("I need to check the loop. Then the test file. Done thinking.")).toEqual(["Then the test file.", "Done thinking."]);
    expect(n.take("Done thinking.")).toEqual([]);
  });

  it("caps a long block to a couple of sentences per update", () => {
    const n = new ReasoningNarrator();
    expect(n.take("One is here. Two is here. Three is here. Four is here.")).toEqual(["One is here.", "Two is here."]);
  });
});
