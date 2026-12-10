import { describe, expect, it } from "vitest";
import { listedFiles } from "../src/client/workFiles";

describe("listedFiles", () => {
  it("adds the file being typed and unfinished files to the disk listing, once each, sorted", () => {
    expect(listedFiles(["b.js", "a.js"], { editing: "new.js", unfinished: ["a.js", "c.js"] })).toEqual(["a.js", "b.js", "c.js", "new.js"]);
  });

  it("is just the disk listing when nothing is mid-work", () => {
    expect(listedFiles(["x.js"], { editing: null, unfinished: [] })).toEqual(["x.js"]);
  });
});
