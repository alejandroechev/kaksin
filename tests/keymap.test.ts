import { describe, expect, it } from "vitest";
import { ACTIONS, actionSpec, comboLabel, keymap, matchKey, rebind, sanitizeOverrides, type Combo } from "../src/shared/keymap";

const key = (code: string, mods: Partial<{ altKey: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; repeat: boolean }> = {}) => ({ code, altKey: false, shiftKey: false, metaKey: false, ctrlKey: false, repeat: false, ...mods });

describe("the keymap", () => {
  it("has every action's default (Option = Alt), ⌘P on a Mac and Ctrl+P elsewhere", () => {
    const mac = keymap({}, true);
    expect(mac.playPause).toEqual({ code: "Space", alt: true });
    expect(mac.slower).toEqual({ code: "Minus", alt: true });
    expect(mac.faster).toEqual({ code: "Equal", alt: true });
    expect(mac.restartEdit).toEqual({ code: "ArrowLeft", alt: true });
    expect(mac.nextEdit).toEqual({ code: "ArrowRight", alt: true });
    expect(mac.live).toEqual({ code: "KeyL", alt: true });
    expect(mac.prevChange).toEqual({ code: "ArrowUp", alt: true });
    expect(mac.nextChange).toEqual({ code: "ArrowDown", alt: true });
    expect(mac.wheel).toEqual({ code: "KeyH", alt: true });
    expect(mac.openFile).toEqual({ code: "KeyP", meta: true });
    expect(keymap({}, false).openFile).toEqual({ code: "KeyP", ctrl: true });
    expect(mac.findInFile).toEqual({ code: "KeyF", meta: true });
    expect(keymap({}, false).findInFile).toEqual({ code: "KeyF", ctrl: true });
    expect(actionSpec("findInFile")).toMatchObject({ label: "Find in file", group: "Editor" });
    expect(actionSpec("findInFile").playback).toBeFalsy();
    // The new actions are Shift+Option (the Workstreams tile's keys); the panes' Settings and Shortcuts stay Option.
    const more = { followFile: "KeyF", followScroll: "KeyS", marks: "KeyM", baseline: "KeyB", mute: "KeyV", paneChanges: "KeyD", paneChat: "KeyT", paneTools: "KeyR", removeChip: "KeyK", focusAsk: "KeyA", focusEditor: "KeyW" } as const;
    for (const [id, code] of Object.entries(more)) expect(mac[id as keyof typeof mac]).toEqual({ code, alt: true, shift: true });
    expect(mac.paneSettings).toEqual({ code: "Comma", alt: true });
    expect(mac.paneShortcuts).toEqual({ code: "Slash", alt: true });
    // No dead keys (or ¡ / ¿) of a Spanish keyboard.
    for (const a of ACTIONS) {
      const d: Combo = a.defaults(true);
      if (d.alt && !d.shift) expect(["KeyE", "KeyN", "KeyU", "KeyI", "Backquote", "Digit1"]).not.toContain(d.code);
      if (d.alt && d.shift) expect(d.code).not.toBe("Slash");
    }
    // Every default is unique.
    const combos = ACTIONS.map((a) => JSON.stringify(a.defaults(true)));
    expect(new Set(combos).size).toBe(combos.length);
  });

  it("matches on the physical key with exactly its modifiers; numpad − / + count as − / =", () => {
    const map = keymap({}, true);
    expect(matchKey(key("KeyF", { altKey: true, shiftKey: true }), map)).toBe("followFile");
    expect(matchKey(key("KeyF", { altKey: true }), map)).toBeNull();
    expect(matchKey(key("KeyF"), map)).toBeNull();
    expect(matchKey(key("NumpadSubtract", { altKey: true }), map)).toBe("slower");
    expect(matchKey(key("NumpadAdd", { altKey: true }), map)).toBe("faster");
    expect(matchKey(key("KeyP", { metaKey: true }), map)).toBe("openFile");
  });

  it("a held key repeats only for next / previous change; any other is swallowed", () => {
    const map = keymap({}, true);
    expect(matchKey(key("ArrowDown", { altKey: true, repeat: true }), map)).toBe("nextChange");
    expect(matchKey(key("ArrowUp", { altKey: true, repeat: true }), map)).toBe("prevChange");
    expect(matchKey(key("Space", { altKey: true, repeat: true }), map)).toBe("swallow");
  });

  it("rebinding: the new combo takes effect; one already in use unbinds the other action; back to the default drops the override", () => {
    let o = rebind({}, "followFile", { code: "KeyJ", alt: true }, true);
    expect(o).toEqual({ followFile: { code: "KeyJ", alt: true } });
    expect(matchKey(key("KeyJ", { altKey: true }), keymap(o, true))).toBe("followFile");
    expect(matchKey(key("KeyF", { altKey: true, shiftKey: true }), keymap(o, true))).toBeNull();
    // ⌥L is Live's: Live loses it.
    o = rebind(o, "followScroll", { code: "KeyL", alt: true }, true);
    expect(o).toMatchObject({ followScroll: { code: "KeyL", alt: true }, live: null });
    expect(keymap(o, true).live).toBeNull();
    expect(matchKey(key("KeyL", { altKey: true }), keymap(o, true))).toBe("followScroll");
    // Back to its default: no override left for it.
    o = rebind(o, "followFile", { code: "KeyF", alt: true, shift: true }, true);
    expect(o).not.toHaveProperty("followFile");
  });

  it("labels a combo the Mac way, or with words elsewhere", () => {
    expect(comboLabel({ code: "KeyF", alt: true }, true)).toBe("⌥F");
    expect(comboLabel({ code: "Space", alt: true }, true)).toBe("⌥Space");
    expect(comboLabel({ code: "ArrowLeft", alt: true }, true)).toBe("⌥←");
    expect(comboLabel({ code: "Minus", alt: true }, true)).toBe("⌥-");
    expect(comboLabel({ code: "KeyF", alt: true, shift: true }, true)).toBe("⇧⌥F");
    expect(comboLabel({ code: "KeyF", alt: true, shift: true }, false)).toBe("Alt+Shift+F");
    expect(comboLabel({ code: "Comma", alt: true }, true)).toBe("⌥,");
    expect(comboLabel({ code: "KeyP", meta: true }, true)).toBe("⌘P");
    expect(comboLabel({ code: "KeyX", ctrl: true, alt: true, shift: true, meta: true }, true)).toBe("⌃⇧⌥⌘X");
    expect(comboLabel({ code: "KeyF", alt: true }, false)).toBe("Alt+F");
    expect(comboLabel({ code: "KeyP", ctrl: true }, false)).toBe("Ctrl+P");
    expect(comboLabel({ code: "Digit5", shift: true, alt: true }, false)).toBe("Alt+Shift+5");
    expect(comboLabel(null, true)).toBe("—");
  });

  it("stored overrides are validated: unknown actions and bad combos dropped, null (unbound) kept", () => {
    expect(sanitizeOverrides({ followFile: { code: "KeyJ", alt: true, extra: 1 }, live: null, nope: { code: "KeyA" }, marks: { code: 5 }, mute: "x" })).toEqual({ followFile: { code: "KeyJ", alt: true }, live: null });
    expect(sanitizeOverrides(null)).toEqual({});
    const c: Combo = { code: "KeyQ", ctrl: true };
    expect(sanitizeOverrides({ focusAsk: c })).toEqual({ focusAsk: c });
  });
});

describe("Back to 1×", () => {
  it("is a player action on Option+0", () => {
    expect(keymap({}, true).normalSpeed).toEqual({ code: "Digit0", alt: true });
    expect(actionSpec("normalSpeed")).toMatchObject({ label: "Back to 1×", group: "Player", playback: true });
    expect(comboLabel(keymap({}, true).normalSpeed, true)).toBe("⌥0");
  });
});
