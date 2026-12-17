import { describe, expect, it } from "vitest";
import { dropRecent, MAX_RECENT_FILES, pushRecent } from "../src/shared/recentFiles";

describe("a session's recent files", () => {
  it("newest first, no repeats, at most 8", () => {
    let r: string[] = [];
    for (const f of ["a", "b", "a", "c"]) r = pushRecent(r, f);
    expect(r).toEqual(["c", "a", "b"]);
    for (let i = 0; i < 20; i++) r = pushRecent(r, `f${i}`);
    expect(r).toHaveLength(MAX_RECENT_FILES);
    expect(r[0]).toBe("f19");
  });
  it("a deleted file is dropped", () => {
    expect(dropRecent(["a", "b"], "a")).toEqual(["b"]);
  });
});
