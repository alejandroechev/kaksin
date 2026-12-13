import { describe, expect, it } from "vitest";
import { baseSpeed, commandChipText, fileTabs, isNarrow, NARROW_WIDTH, playerKey, playerStatus, readPane, resumedTabs, togglePane } from "../src/client/view";
import { DEFAULT_SPEED, MAX_SPEED, MIN_SPEED } from "../src/shared/protocol";

describe("fileTabs", () => {
  it("marks the file being typed and unfinished ones, listing them even before they exist", () => {
    expect(fileTabs(["b.js", "a.js"], "new.js", ["b.js"])).toEqual([
      { path: "a.js", marker: null },
      { path: "b.js", marker: "unfinished" },
      { path: "new.js", marker: "typing" },
    ]);
  });
  it("typing wins over unfinished, and duplicates are dropped", () => {
    expect(fileTabs(["a.js", "a.js"], "a.js", ["a.js"])).toEqual([{ path: "a.js", marker: "typing" }]);
  });
});

describe("layout", () => {
  it("an open pane overlays the editor below the breakpoint (0 = not laid out yet)", () => {
    expect(isNarrow(NARROW_WIDTH - 1)).toBe(true);
    expect(isNarrow(NARROW_WIDTH)).toBe(false);
    expect(isNarrow(0)).toBe(false);
  });

  it("toggles a pane: the same icon closes it, another replaces it", () => {
    expect(togglePane(null, "chat")).toBe("chat");
    expect(togglePane("chat", "settings")).toBe("settings");
    expect(togglePane("settings", "settings")).toBeNull();
  });

  it("reads a persisted pane, ignoring anything else", () => {
    expect(readPane("tools")).toBe("tools");
    expect(readPane("terminal")).toBeNull();
    expect(readPane(null)).toBeNull();
  });
});

describe("the player", () => {
  const base = { paused: false, status: "speaking" as const, behind: false, speed: 1, direction: 1 as const, pending: null };
  it("labels it: paused, pending rewind, or speed and activity", () => {
    expect(playerStatus({ ...base, paused: true })).toBe("Paused");
    expect(playerStatus(base)).toBe("1× · Speaking");
    expect(playerStatus({ ...base, behind: true, speed: 4 })).toBe("4× · Replaying");
    expect(playerStatus({ ...base, behind: true, speed: 2, direction: -1 })).toBe("2× reverse · Replaying");
    expect(playerStatus({ ...base, pending: "command" })).toBe("Rewind after command finishes…");
    expect(playerStatus({ ...base, pending: "write", paused: true })).toBe("Rewind after save…");
    expect(playerStatus({ ...base, status: "waiting" })).toBe("1× · Waiting for you");
  });

  it("keeps the base typing speed in range", () => {
    expect(baseSpeed(undefined)).toBe(DEFAULT_SPEED);
    expect(baseSpeed(0)).toBe(MAX_SPEED);
    expect(baseSpeed(1)).toBe(MIN_SPEED);
    expect(baseSpeed(500)).toBe(MAX_SPEED);
    expect(baseSpeed(30)).toBe(30);
  });

  it("names a command chip by its outcome", () => {
    const c = { id: "t1", command: "node f.js", output: "", code: null, done: false, timedOut: false, killed: false, changed: [] };
    expect(commandChipText(c)).toBe("node f.js …");
    expect(commandChipText({ ...c, done: true, code: 0 })).toBe("node f.js → exit 0");
    expect(commandChipText({ ...c, done: true, code: null, timedOut: true, killed: true })).toBe("node f.js → timed out");
    expect(commandChipText({ ...c, done: true, code: null, killed: true })).toBe("node f.js → exit ? (killed)");
  });
});

describe("playerKey", () => {
  const key = (code: string, over: Partial<Parameters<typeof playerKey>[0]> = {}) => playerKey({ code, altKey: true, shiftKey: false, metaKey: false, ctrlKey: false, repeat: false, ...over });

  it("maps Option/Alt+←/→ to a step; holding repeats it (a scrub)", () => {
    expect(key("ArrowLeft")).toEqual({ kind: "step", dir: -1 });
    expect(key("ArrowRight", { repeat: true })).toEqual({ kind: "step", dir: 1 });
  });

  it("maps Option+Shift+←/→ to a speed, Option+Space to play/pause and Option+L to live", () => {
    expect(key("ArrowLeft", { shiftKey: true })).toEqual({ kind: "speed", dir: -1 });
    expect(key("ArrowRight", { shiftKey: true })).toEqual({ kind: "speed", dir: 1 });
    expect(key("Space")).toEqual({ kind: "playPause" });
    expect(key("KeyL")).toEqual({ kind: "live" });
  });

  it("swallows a held speed, play or live key instead of repeating it", () => {
    expect(key("Space", { repeat: true })).toEqual({ kind: "none" });
    expect(key("ArrowRight", { shiftKey: true, repeat: true })).toEqual({ kind: "none" });
  });

  it("leaves other keys alone", () => {
    expect(key("ArrowLeft", { altKey: false })).toBeNull();
    expect(key("ArrowLeft", { metaKey: true })).toBeNull();
    expect(key("ArrowLeft", { ctrlKey: true })).toBeNull();
    expect(key("KeyK")).toBeNull();
  });
});

describe("a resumed session's tabs", () => {
  it("reopens the workspace's files (unfinished ones first), not manifests or dotfiles, at most six", () => {
    expect(resumedTabs(["package.json", "fizzbuzz.js", ".gitignore", "test/fizzbuzz.test.js", "package-lock.json"], [])).toEqual(["fizzbuzz.js", "test/fizzbuzz.test.js"]);
    expect(resumedTabs(["a.js", "b.js"], ["b.js"])).toEqual(["b.js", "a.js"]);
    expect(resumedTabs(Array.from({ length: 10 }, (_, i) => `f${i}.js`), []).length).toBe(6);
    expect(resumedTabs(["node_modules/x/index.js", "src/app.ts"], [])).toEqual(["src/app.ts"]);
  });
});
