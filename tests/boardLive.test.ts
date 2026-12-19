import { describe, it, expect } from "vitest";
import { BoardLive } from "../src/client/boardLive";

const meta = (id: string, name: string) => ({ id, name, type: "notes" as const, createdAt: 0, updatedAt: 0 });

describe("review r3 f3: live board content belongs to a board (its id), not a name", () => {
  it("content of the board listed under that name is current; before it's known, it isn't", () => {
    const live = new BoardLive();
    expect(live.current("board:plan", [meta("a", "plan")])).toBe(false);
    live.bind("board:plan", "a");
    expect(live.current("board:plan", [meta("a", "plan")])).toBe(true);
    expect(live.idOf("board:plan")).toBe("a");
  });

  it("deleted and made again under the same name: the old content is stale (unbound), the new board's isn't known yet", () => {
    const live = new BoardLive();
    live.bind("board:plan", "a");
    live.bind("board:ui", "u");
    const boards = [meta("b", "plan"), meta("u", "ui")];
    expect(live.invalidate(boards)).toEqual(["board:plan"]);
    expect(live.current("board:plan", boards)).toBe(false);
    expect(live.idOf("board:plan")).toBeUndefined();
    expect(live.invalidate(boards)).toEqual([]);
    live.bind("board:plan", "b");
    expect(live.current("board:plan", boards)).toBe(true);
  });

  it("a board that's gone is stale too; a rename keeps the content with the board (its new path rebinds)", () => {
    const live = new BoardLive();
    live.bind("board:plan", "a");
    expect(live.invalidate([meta("a", "roadmap")])).toEqual(["board:plan"]);
    expect(live.invalidate([])).toEqual([]);
  });

  it("content from a board that isn't the one listed now is never bound as the listed one's", () => {
    const live = new BoardLive();
    live.bind("board:plan", "a");
    expect(live.current("board:plan", [meta("b", "plan")])).toBe(false);
  });
});
