import { describe, expect, it } from "vitest";
import { DEFAULT_CHANGE_PAUSE_MS, applySettings, defaultSettings } from "../src/shared/protocol";
import { playRate, reasoningText } from "../src/server/tools/toolHost";
import { SpeechCoordinator } from "../src/server/tools/speech";
import { PauseGate } from "../src/server/core/clock";
import { ManualClock } from "./fakeClock";

describe("settings messages", () => {
  it("clamps the player's speed and the pauses (between edits, between changes: 0–10 s), and takes the narration toggle", () => {
    const s = defaultSettings();
    expect(s.changePauseMs).toBe(DEFAULT_CHANGE_PAUSE_MS);
    applySettings(s, { rate: 12, editPauseMs: 15000, changePauseMs: 12000, narrateFirst: false });
    expect(s).toMatchObject({ rate: 12, editPauseMs: 10000, changePauseMs: 10000, narrateFirst: false });
    applySettings(s, { editPauseMs: 7000, changePauseMs: -1 });
    expect(s).toMatchObject({ editPauseMs: 7000, changePauseMs: 0 });
    applySettings(s, { rate: 40 });
    expect(s.rate).toBe(16);
    applySettings(s, { rate: 0.1, editPauseMs: -3, speed: "fast", muted: 1 });
    expect(s).toMatchObject({ rate: 0.5, editPauseMs: 0, speed: defaultSettings().speed, muted: false });
  });

  it("takes the Settings panel's other choices too (validated): voice, speech rate, model", () => {
    const s = defaultSettings();
    applySettings(s, { voice: "Ava (Premium)", speechRate: 1.3, model: "gpt-x" });
    expect(s).toMatchObject({ voice: "Ava (Premium)", speechRate: 1.3, model: "gpt-x" });
    applySettings(s, { speechRate: 9, voice: 7, model: "" });
    expect(s).toMatchObject({ speechRate: 1.6, voice: "Ava (Premium)", model: "gpt-x" });
  });

  it("Follow file, Follow scroll, the open pane and the change marks' view and baseline aren't settings (they're per tab): ignored", () => {
    const s = defaultSettings();
    applySettings(s, { followFile: false, followScroll: false, pane: "chat", changeView: "off", baseline: "edit" } as never);
    for (const k of ["followFile", "followScroll", "pane", "changeView", "baseline"]) expect(s).not.toHaveProperty(k);
  });

  it("paces by the player's speed (1 when unset)", () => {
    expect(playRate({ speed: 10, muted: false })).toBe(1);
    expect(playRate({ speed: 10, muted: false, rate: 2 })).toBe(2);
    expect(playRate({ speed: 10, muted: false, rate: Number.NaN })).toBe(1);
    expect(playRate({ speed: 10, muted: false, rate: 16 })).toBe(16);
    expect(playRate({ speed: 10, muted: false, rate: 99 })).toBe(16);
  });
});

describe("text-only speech at a faster player speed", () => {
  it("reads for a shorter time", async () => {
    const clock = new ManualClock();
    const gate = new PauseGate();
    let rate = 1;
    const speech = new SpeechCoordinator({ clock, gate, broadcast: () => {}, textOnly: () => true, rate: () => rate });
    const time = async () => {
      let done = false;
      void speech.speak("This sentence takes a little while to read out.", new AbortController().signal).then(() => (done = true));
      let ms = 0;
      while (!done) {
        await clock.advance(100);
        ms += 100;
      }
      return ms;
    };
    const normal = await time();
    rate = 2;
    expect(await time()).toBeLessThanOrEqual(Math.ceil(normal / 2 / 100) * 100 + 100);
  });
});

describe("reasoningText", () => {
  it("keeps the whole summary, plain (markdown emphasis and headings dropped), uncapped", () => {
    expect(reasoningText("## Plan\n\n**Weighing** options\n\nThen the `tests`.")).toBe("Plan\nWeighing options\nThen the tests.");
    expect(reasoningText("x".repeat(4000)).length).toBe(4000);
    expect(reasoningText("   ")).toBe("");
  });
});

describe("the shortcuts are a global setting (overrides only)", () => {
  it("takes validated overrides; replaced as a whole", () => {
    const s = defaultSettings();
    applySettings(s, { shortcuts: { followFile: { code: "KeyJ", alt: true }, live: null, bogus: {} } } as never);
    expect(s.shortcuts).toEqual({ followFile: { code: "KeyJ", alt: true }, live: null });
    applySettings(s, { shortcuts: {} } as never);
    expect(s.shortcuts).toEqual({});
  });
});

describe("the recent workspaces (global)", () => {
  it("absolute paths only, no repeats, at most 8", () => {
    const s = defaultSettings();
    applySettings(s, { recentWorkspaces: ["/a", "relative", "/b", "/a", 3, "/c", "/d", "/e", "/f", "/g", "/h", "/i"] });
    expect(s.recentWorkspaces).toEqual(["/a", "/b", "/c", "/d", "/e", "/f", "/g", "/h"]);
    applySettings(s, { recentWorkspaces: "nope" });
    expect(s.recentWorkspaces).toHaveLength(8);
  });
});

describe("the command time limit (global)", () => {
  it("seconds, 10–1800, default 120", () => {
    const s = defaultSettings();
    expect(s.commandTimeoutSec).toBe(120);
    applySettings(s, { commandTimeoutSec: 5 });
    expect(s.commandTimeoutSec).toBe(10);
    applySettings(s, { commandTimeoutSec: 99999 });
    expect(s.commandTimeoutSec).toBe(1800);
    applySettings(s, { commandTimeoutSec: 300.4 });
    expect(s.commandTimeoutSec).toBe(300);
  });
});
