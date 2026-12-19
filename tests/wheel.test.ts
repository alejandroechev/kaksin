import { describe, expect, it } from "vitest";
import { Wheel, buildHandback, handbackPrompt, notRunResult, unifiedDiff, WHEEL_INTERRUPT } from "../src/shared/wheel";

describe("the wheel's handover", () => {
  it("an idle agent hands over at once", () => {
    const w = new Wheel();
    expect(w.take("tab-a", { busy: false, asking: false })).toBe("navigator");
    expect([w.state, w.owner]).toEqual(["navigator", "tab-a"]);
  });

  it("a busy agent finishes its step first: pending, then the navigator drives when the step ends", () => {
    const w = new Wheel();
    expect(w.take("tab-a", { busy: true, asking: false })).toBe("pending");
    expect(w.stepEnded()).toBe(true);
    expect(w.state).toBe("navigator");
    // Later steps ending change nothing.
    expect(w.stepEnded()).toBe(false);
  });

  it("an agent waiting on its question hands over at once (the answer comes with the hand back)", () => {
    const w = new Wheel();
    expect(w.take("tab-a", { busy: true, asking: true })).toBe("navigator");
    expect(w.answering).toBe(true);
  });

  it("only one navigator: a second take is refused; only the owner hands back", () => {
    const w = new Wheel();
    w.take("tab-a", { busy: false, asking: false });
    expect(w.take("tab-b", { busy: false, asking: false })).toBeNull();
    expect(w.handBack("tab-b")).toBe(false);
    expect(w.handBack("tab-a")).toBe(true);
    expect([w.state, w.owner]).toEqual(["agent", null]);
  });

  it("“take it now” only applies while pending", () => {
    const w = new Wheel();
    expect(w.takeNow("tab-a")).toBe(false);
    w.take("tab-a", { busy: true, asking: false });
    expect(w.takeNow("tab-b")).toBe(false);
    expect(w.takeNow("tab-a")).toBe(true);
  });

  it("holds the agent only while the navigator drives", () => {
    const w = new Wheel();
    expect(w.holds).toBe(false);
    w.take("tab-a", { busy: true, asking: false });
    expect(w.holds).toBe(false);
    w.stepEnded();
    expect(w.holds).toBe(true);
    w.handBack("tab-a");
    expect(w.holds).toBe(false);
  });

  it("a pending handover can be cancelled by its owner (nothing is held)", () => {
    const w = new Wheel();
    w.take("tab-a", { busy: true, asking: false });
    expect(w.handBack("tab-a")).toBe(true);
    expect(w.state).toBe("agent");
    expect(w.stepEnded()).toBe(false);
  });
});

describe("the hand-back summary", () => {
  it("diffs each file in unified format, with +/− counts", () => {
    const d = unifiedDiff("a\nb\nc\nd\ne\nf\n", "a\nb\nC\nd\ne\nf\ng\n");
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.lines).toEqual(["@@ -1,6 +1,7 @@", " a", " b", "-c", "+C", " d", " e", " f", "+g"]);
  });

  it("ignores CRLF line endings in the diff text", () => {
    const d = unifiedDiff("one\r\ntwo\r\nthree\r\n", "one\r\nTWO\r\nthree\r\n");
    expect(d.lines).toEqual(["@@ -1,3 +1,3 @@", " one", "-two", "+TWO", " three"]);
    expect(d.lines.join("\n")).not.toContain("\r");
  });

  it("lists created and unchanged files, the note, and caps the diffs with a (truncated) marker", () => {
    const big = Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n") + "\n";
    const s = buildHandback(
      [
        { path: "a.js", before: "x\n", after: "y\n" },
        { path: "notes.md", before: null, after: "hello\n" },
        { path: "same.js", before: "s\n", after: "s\n" },
        { path: "big.txt", before: "", after: big },
      ],
      "Keep the header comment.",
      40,
    );
    expect(s.files).toEqual([
      { path: "a.js", change: "edited", added: 1, removed: 1 },
      { path: "notes.md", change: "created", added: 1, removed: 0 },
      { path: "same.js", change: "unchanged", added: 0, removed: 0 },
      { path: "big.txt", change: "edited", added: 300, removed: 0 },
    ]);
    expect(s.text).toContain("a.js (edited, +1 −1)");
    expect(s.text).toContain("notes.md (created, +1)");
    expect(s.text).toContain("--- a/a.js\n+++ b/a.js");
    expect(s.text).toContain("--- /dev/null\n+++ b/notes.md");
    expect(s.text).toContain("(truncated)");
    const diffSection = s.text.slice(s.text.indexOf("Diffs:"));
    expect(diffSection.split("\n").filter((l) => /^[ +-]/.test(l) && !/^(---|\+\+\+)/.test(l)).length).toBe(40);
    expect(s.text).toContain('Their note: "Keep the header comment."');
  });

  it("“unchanged” means byte for byte; a change only in line endings (or the final newline) is reported as such (review #11)", () => {
    const s = buildHandback(
      [
        { path: "crlf.js", before: "a\r\nb\r\n", after: "a\nb\n" },
        { path: "tail.js", before: "a\n", after: "a" },
        { path: "same.js", before: "a\r\n", after: "a\r\n" },
      ],
      "",
    );
    expect(s.files.map((f) => f.change)).toEqual(["eol", "eol", "unchanged"]);
    expect(s.text).toContain("crlf.js (line endings only)");
    expect(s.text).toContain("tail.js (line endings only)");
    expect(s.text).not.toContain("They changed no files");
  });

  it("says when nothing changed, and when there is no note", () => {
    const s = buildHandback([], "");
    expect(s.text).toContain("They changed no files.");
    expect(s.text).not.toContain("Their note");
  });

  it("answers the held call NOT RUN, or prompts an idle agent", () => {
    const s = buildHandback([{ path: "a.js", before: "x\n", after: "y\n" }], "hi");
    expect(notRunResult(s)).toMatch(/^NOT RUN: the navigator took the wheel and changed files\. [\s\S]*a\.js[\s\S]*Re-read files before editing; then continue\.$/);
    expect(handbackPrompt(s)).toMatch(/^The navigator drove and changed: [\s\S]*a\.js[\s\S]*Note: hi\. Continue\.$/);
    expect(WHEEL_INTERRUPT).toBe("INTERRUPTED: the navigator took the wheel");
    expect(handbackPrompt(buildHandback([], "Go on."))).toMatch(/Note: Go on\. Continue\.$/);
  });
});

describe("the driver is told about the wheel", () => {
  it("in its rules: the navigator may take the wheel; after a hand back it re-reads and acknowledges", async () => {
    const { DRIVER_SYSTEM_PROMPT } = await import("../src/server/agent/systemPrompt");
    expect(DRIVER_SYSTEM_PROMPT).toMatch(/take the wheel/i);
    expect(DRIVER_SYSTEM_PROMPT).toMatch(/NOT RUN/);
    expect(DRIVER_SYSTEM_PROMPT).toMatch(/re-read/i);
  });

  it("the scripted driver acknowledges a hand back and retries the step that wasn't run", async () => {
    const { wheelAck } = await import("../src/server/agent/fakeAgent");
    const h = buildHandback([{ path: "a.js", before: "x\n", after: "y\n" }], "Look at a.js");
    expect(wheelAck(notRunResult(h))).toBe("Thanks for driving. I see you changed a.js, and your note: Look at a.js. I'll re-read it and carry on.");
    expect(wheelAck(handbackPrompt(h))).toBe("Thanks for driving. I see you changed a.js, and your note: Look at a.js. I'll re-read it and carry on.");
    expect(wheelAck(notRunResult(buildHandback([], "")))).toBe("Thanks for driving. You didn't change any files. I'll carry on.");
    expect(wheelAck("said")).toBeUndefined();
  });
});

describe("buildHandback: Sketch boards", () => {
  it("describes a sketch's changes by element (added, moved, relabelled), not as a JSON diff", async () => {
    const { emptyScene, serializeScene, shapeElement, boundText } = await import("../src/shared/sketch");
    const header = shapeElement("rectangle", "header", 0, 0, 300, 60, { boundElements: [{ id: "header-label", type: "text" }] });
    const before = serializeScene({ ...emptyScene(), elements: [header, boundText(header, "header-label", "Header")] });
    const moved = { ...header, x: 80, y: 40 };
    const search = shapeElement("rectangle", "s1", 400, 0, 200, 40, { boundElements: [{ id: "s1-label", type: "text" }] });
    const after = serializeScene({ ...emptyScene(), elements: [moved, boundText(moved, "header-label", "Header"), search, boundText(search, "s1-label", "Search")] });
    const h = buildHandback([{ path: "board:login", before, after }], "add search");
    expect(h.files[0]).toMatchObject({ path: "board:login", change: "edited", added: 1, removed: 0 });
    expect(h.text).toContain("- board:login (edited, +1 −0)");
    expect(h.text).toContain('added rectangle "Search" (s1) at (400, 0) size 200×40');
    expect(h.text).toContain('rectangle "Header" (header): moved from (0, 0) to (80, 40)');
    expect(h.text).not.toContain('"elements"');
    expect(h.text).toContain('Their note: "add search"');
  });
});
