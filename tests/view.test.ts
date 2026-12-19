import { describe, expect, it } from "vitest";
import {
  createCandidate,
  wheelUi,
  afterUserScroll,
  autoScrolls,
  readToggle,
  scrollOnShow,
  askRows,
  baseSpeed,
  cardHeading,
  changeGroups,
  changesHead,
  chapterSegments,
  commandChipText,
  fileHeader,
  isNarrow,
  lastActionLabel,
  NARROW_WIDTH,
  openableFiles,
  playerStatus,
  quickOpenMatches,
  explorerRows,
  centerCard,
  clearOfBand,
  RateSync,
  readPane,
  resumedTabs,
  thinkingCard,
  speedUi,
  readStored,
  readActivity,
  togglePane,
  typingLine,
  boardRows,
  boardHeader,
} from "../src/client/view";
import { DEFAULT_SPEED, MAX_SPEED, MIN_SPEED, type EditCard } from "../src/shared/protocol";
import type { Chapter } from "../src/shared/timeline";

const card = (over: Partial<EditCard> = {}): EditCard => ({
  path: "fizzbuzz.js",
  title: "Handle 15 first",
  titled: true,
  why: "Checking fifteen first.",
  op: "replace",
  fromLine: 4,
  toLine: 5,
  target: { from: 10, to: 30 },
  added: 3,
  removed: 1,
  preview: [{ k: "+", text: "if (i % 15 === 0)" }],
  typeChars: 10,
  eraseChars: 2,
  fullChars: 50,
  ...over,
});
const chapter = (n: number, t: number, over: Partial<EditCard> = {}): Chapter => ({ n, t, card: card(over), author: "agent" });

describe("files", () => {
  it("lists what can be opened: workspace files and the driver's (even before they exist), marked", () => {
    expect(openableFiles(["b.js", "a.js"], ["new.js", "a.js"], "new.js", ["b.js"])).toEqual([
      { path: "a.js", marker: null },
      { path: "b.js", marker: "unfinished" },
      { path: "new.js", marker: "typing" },
    ]);
  });

  it("filters the quick switcher by a fuzzy, case-insensitive match (best first)", () => {
    const files = ["src/fizzbuzz.js", "test/fizzbuzz.test.js", "package.json", "README.md"];
    expect(quickOpenMatches(files, "")).toEqual(files);
    expect(quickOpenMatches(files, "fbt")).toEqual(["test/fizzbuzz.test.js"]);
    expect(quickOpenMatches(files, "FIZZ")).toEqual(["src/fizzbuzz.js", "test/fizzbuzz.test.js"]);
    expect(quickOpenMatches(files, "pkg")).toEqual(["package.json"]);
    expect(quickOpenMatches(files, "xyz")).toEqual([]);
  });

  it("heads the editor with the file, its edit and title", () => {
    const chapters = [chapter(1, 0, { path: "a.js", title: "Start" }), chapter(2, 10, { title: "Handle 15 first" })];
    expect(fileHeader("fizzbuzz.js", chapters, 1)).toEqual({ path: "fizzbuzz.js", edit: "edit 2 of 2", title: "Handle 15 first" });
    expect(fileHeader("a.js", chapters, 1)).toEqual({ path: "a.js", edit: "1 edit", title: "" });
    expect(fileHeader("other.js", chapters, 1)).toEqual({ path: "other.js", edit: "", title: "" });
    expect(fileHeader(null, [], -1)).toEqual({ path: "", edit: "", title: "" });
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

  it("reads a persisted pane: closed, a pane, or Changes until one was chosen", () => {
    expect(readPane("tools")).toBe("tools");
    expect(readPane("none")).toBeNull();
    expect(readPane(null)).toBe("changes");
    expect(readPane("terminal")).toBe("changes");
  });
});

describe("the player", () => {
  const base = { paused: false, status: "speaking" as const, behind: false, speed: 1, pending: null };
  it("labels it: paused, pending rewind, or speed and activity (subtitles only at any speed but 1×)", () => {
    expect(playerStatus({ ...base, paused: true })).toBe("Paused");
    expect(playerStatus(base)).toBe("1× · Speaking");
    expect(playerStatus({ ...base, behind: true })).toBe("1× · Replaying");
    expect(playerStatus({ ...base, behind: true, speed: 1.25 })).toBe("1.25× · Replaying · subtitles only");
    expect(playerStatus({ ...base, speed: 0.75 })).toBe("0.75× · Speaking · subtitles only");
    expect(playerStatus({ ...base, behind: true, speed: 4 })).toBe("4× · Replaying · subtitles only");
    expect(playerStatus({ ...base, status: "typing", speed: 16 })).toBe("16× · Typing · subtitles only");
    expect(playerStatus({ ...base, status: "typing", speed: 2 })).toBe("2× · Typing · subtitles only");
    expect(playerStatus({ ...base, status: "thinking", speed: 2 })).toBe("2× · Thinking");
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
    const c = { id: "t1", command: "node f.js", output: "", code: null, done: false, timedOut: false, killed: false, changed: [], shown: false };
    expect(commandChipText(c)).toBe("node f.js …");
    expect(commandChipText({ ...c, done: true, code: 0 })).toBe("node f.js → exit 0");
    expect(commandChipText({ ...c, done: true, code: null, timedOut: true, killed: true })).toBe("node f.js → timed out");
    expect(commandChipText({ ...c, done: true, code: null, killed: true })).toBe("node f.js → exit ? (killed)");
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

describe("chapters", () => {
  const chapters = [chapter(1, 1000, { path: "a.js", title: "Start", added: 8, removed: 0 }), chapter(2, 4000, { title: "Push numbers", added: 2, removed: 1 }), chapter(3, 9000, { path: "a.js", title: "Export", added: 1, removed: 2 })];

  it("splits the timeline into a lead-in and one segment per edit, proportional to time", () => {
    expect(chapterSegments(chapters, 10_000)).toEqual([
      { index: -1, start: 0, end: 1000 },
      { index: 0, start: 1000, end: 4000 },
      { index: 1, start: 4000, end: 9000 },
      { index: 2, start: 9000, end: 10_000 },
    ]);
    expect(chapterSegments([], 5000)).toEqual([{ index: -1, start: 0, end: 5000 }]);
    expect(chapterSegments([chapter(1, 0)], 0)).toEqual([{ index: 0, start: 0, end: 0 }]);
  });

  it("groups the edits by file with +/− totals, in first-touched order", () => {
    expect(changeGroups(chapters)).toEqual([
      { path: "a.js", added: 9, removed: 2, edits: [0, 2] },
      { path: "fizzbuzz.js", added: 2, removed: 1, edits: [1] },
    ]);
  });

  it("the Changes pane's head: edits and files", () => {
    expect(changesHead(chapters)).toBe("3 edits · 2 files");
    expect(changesHead(chapters.slice(0, 1))).toBe("1 edit · 1 file");
    expect(changesHead([])).toBe("");
  });

  it("heads a card: edit n of m, file, lines and title", () => {
    expect(cardHeading(card(), 3, 7)).toBe("Edit 3 of 7 · fizzbuzz.js · lines 4–5");
    expect(cardHeading(card({ fromLine: 4, toLine: 4 }), 1, 1)).toBe("Edit 1 of 1 · fizzbuzz.js · line 4");
    expect(cardHeading(card({ op: "delete" }), 2, 2)).toBe("Edit 2 of 2 · fizzbuzz.js · deleted");
    expect(cardHeading(card({ op: "create", path: "src/a/b.test.js" }), 2, 2)).toBe("Edit 2 of 2 · b.test.js · new file");
    expect(cardHeading(card({ op: "overwrite", fromLine: 0, toLine: 0 }), 2, 2)).toBe("Edit 2 of 2 · fizzbuzz.js · no changes");
    expect(cardHeading(card({ op: "draw", path: "board:flow", added: 4, fromLine: 0, toLine: 0 }), 1, 1)).toBe("Edit 1 of 1 · board:flow · draws 4 elements");
    expect(cardHeading(card({ op: "change", path: "board:flow", added: 1, removed: 1, fromLine: 0, toLine: 0 }), 1, 1)).toBe("Edit 1 of 1 · board:flow · changes 1 element");
    expect(cardHeading(card({ op: "erase", path: "board:flow", removed: 2, fromLine: 0, toLine: 0 }), 1, 1)).toBe("Edit 1 of 1 · board:flow · erases 2 elements");
  });
});

describe("thinking", () => {
  const base = { status: "thinking" as const, behind: false, since: 0, now: 5_000, lastAction: "node --test → exit 0", reasoning: "", activity: null };
  it("shows after a moment of thinking at live, with a timer, the last action and any reasoning", () => {
    expect(thinkingCard({ ...base, now: 300 })).toBeNull();
    expect(thinkingCard(base)).toEqual({ title: "Thinking…", detail: "", elapsed: "0:05", after: "node --test → exit 0", reasoning: "", still: false });
    expect(thinkingCard({ ...base, now: 21_000, reasoning: "Deciding…" })).toEqual({ title: "Thinking…", detail: "", elapsed: "0:21", after: "node --test → exit 0", reasoning: "Deciding…", still: true });
    expect(thinkingCard({ ...base, behind: true })).toBeNull();
    expect(thinkingCard({ ...base, status: "typing" })).toBeNull();
  });

  it("waiting on a tool (a command, a read): the same card, with what it waits on and since when", () => {
    const run = { ...base, status: "running" as const, activity: { text: "Running `node --test`…", since: 1_000 } };
    expect(thinkingCard({ ...run, now: 1_300 })).toBeNull();
    // The heading, and what it runs or reads as the detail (small, monospace).
    // The label (as the Workstreams tile), and what it runs or reads as the detail (small, monospace).
    expect(thinkingCard({ ...run, now: 13_000 })).toMatchObject({ title: "Running a command…", detail: "node --test", elapsed: "0:12", reasoning: "" });
    const read = { ...base, activity: { text: "Reading fizzbuzz.js…", since: 2_000 } };
    expect(thinkingCard({ ...read, now: 4_000 })).toMatchObject({ title: "Reading a file…", detail: "fizzbuzz.js", elapsed: "0:02" });
    expect(thinkingCard({ ...base, activity: { text: "Searching for `fizz`…", since: 0 } })).toMatchObject({ title: "Searching…", detail: "fizz" });
    expect(thinkingCard({ ...base, activity: { text: "Looking for `**/*.js`…", since: 0 } })).toMatchObject({ title: "Searching…", detail: "**/*.js" });
    expect(thinkingCard({ ...base, activity: { text: "Fetching https://x.dev/a…", since: 0 } })).toMatchObject({ title: "Fetching a page…", detail: "https://x.dev/a" });
    expect(thinkingCard({ ...base, activity: { text: "Calling github/get_me…", since: 0 } })).toMatchObject({ title: "Calling a tool…", detail: "github/get_me" });
    expect(thinkingCard({ ...base, activity: { text: "Running a sub-agent…", since: 0 } })).toMatchObject({ title: "Running a sub-agent…", detail: "" });
    // A label with nothing to split takes the tool step's arguments, when given: its query, URL, path or command.
    expect(thinkingCard({ ...base, activity: { text: "Searching the web…", since: 0, detail: '{"query":"fizz history"}' } })).toMatchObject({ title: "Searching…", detail: "fizz history" });
    expect(thinkingCard(base)).toMatchObject({ title: "Thinking…", detail: "" });
    // A command without a known activity, and nothing at all while it types, speaks or waits for my answer.
    expect(thinkingCard({ ...base, status: "running" })).toMatchObject({ title: "Running a command…" });
    for (const status of ["typing", "speaking", "waiting", "idle"] as const) expect(thinkingCard({ ...read, status, now: 9_000 })).toBeNull();
    expect(thinkingCard({ ...run, behind: true, now: 9_000 })).toBeNull();
  });

  it("labels a built-in read by its tool and arguments", () => {
    expect(readActivity("view", { path: "fizzbuzz.js" })).toBe("Reading fizzbuzz.js…");
    expect(readActivity("Read", { file_path: "/ws/src/a.ts" })).toBe("Reading a.ts…");
    expect(readActivity("grep", { pattern: "fizzbuzz" })).toBe("Searching for `fizzbuzz`…");
    expect(readActivity("Glob", { pattern: "**/*.js" })).toBe("Looking for `**/*.js`…");
    expect(readActivity("view", {})).toBe("Reading a file…");
    expect(readActivity("something", null)).toBe("Waiting for a tool…");
  });

  it("names the last action from a tool result", () => {
    expect(lastActionLabel("run_command", "node --test", "Command `node --test` finished: exit code 0.\nOutput")).toBe("node --test → exit 0");
    expect(lastActionLabel("run_command", "x", "REFUSED: `x` was NOT run")).toBe("x → refused");
    expect(lastActionLabel("type_code", "a.js", "typed 10 chars into a.js")).toBe("typed a.js");
    expect(lastActionLabel("replace_code", "a.js", "replaced 1 chars with 2 chars in a.js")).toBe("edited a.js");
    expect(lastActionLabel("say", undefined, "said")).toBe("spoke");
    expect(lastActionLabel("ask_navigator", undefined, 'The navigator answered: "yes"')).toBe("your answer");
    expect(lastActionLabel("type_code", "a.js", "INTERRUPTED by the navigator.")).toBe("your interruption");
  });
});

describe("the ask box", () => {
  it("grows from 3 to 8 lines", () => {
    expect(askRows(1)).toBe(3);
    expect(askRows(5)).toBe(5);
    expect(askRows(40)).toBe(8);
  });
});

describe("the player's speed across tabs", () => {
  it("applies another tab's speed, and skips the echoes of mine (so quick clicks never step from a stale speed)", () => {
    const sync = new RateSync();
    sync.sent(1.25);
    sync.sent(1.5);
    expect(sync.received(1.25)).toBeNull();
    expect(sync.received(1.5)).toBeNull();
    expect(sync.received(3)).toBe(3);
    sync.sent(2);
    expect(sync.received(4)).toBe(4);
    expect(sync.received(2)).toBe(2);
  });
});

describe("the line being typed", () => {
  it("is the caret's line while the driver types (not under the card), else none", () => {
    expect(typingLine("a\nbc\nd", 4, "typing", false)).toBe(2);
    expect(typingLine("a\nbc\nd", 4, "speaking", false)).toBe(2);
    expect(typingLine("a\nbc\nd", 4, "typing", true)).toBeNull();
    expect(typingLine("a\nbc\nd", null, "typing", false)).toBeNull();
    expect(typingLine("a\nbc\nd", 4, "idle", false)).toBeNull();
  });
});

describe("scrolling with the driver", () => {
  it("auto-scrolls only when Follow scroll is on and the player is playing (no pending rewind)", () => {
    expect(autoScrolls({ followScroll: true, paused: false, pending: false })).toBe(true);
    expect(autoScrolls({ followScroll: true, paused: true, pending: false })).toBe(false);
    expect(autoScrolls({ followScroll: false, paused: false, pending: false })).toBe(false);
    expect(autoScrolls({ followScroll: true, paused: false, pending: true })).toBe(false);
  });

  it("a hand scroll never changes Follow scroll (only its button does), playing or paused", () => {
    expect(afterUserScroll({ followScroll: true, paused: false })).toBe(true);
    expect(afterUserScroll({ followScroll: true, paused: true })).toBe(true);
    expect(afterUserScroll({ followScroll: false, paused: false })).toBe(false);
  });

  it("a file coming into view: follow the driver when auto-scrolling, else that file's last scroll (or the top)", () => {
    const saved = new Map([["a.js", 420]]);
    expect(scrollOnShow("a.js", saved, true)).toBe("driver");
    expect(scrollOnShow("a.js", saved, false)).toBe(420);
    expect(scrollOnShow("b.js", saved, false)).toBe(0);
  });

  it("reads the persisted toggles (on unless turned off)", () => {
    expect(readToggle(null)).toBe(true);
    expect(readToggle("false")).toBe(false);
    expect(readToggle("true")).toBe(true);
  });
});

describe("the wheel", () => {
  it("labels the button and the status for each state, this tab or another", () => {
    expect(wheelUi("agent", false)).toEqual({ button: "Take the wheel", action: "take", enabled: true, takeNow: false, banner: null, driving: false, editable: false });
    expect(wheelUi("pending", true)).toMatchObject({ button: "Handing over after this step…", action: null, enabled: false, takeNow: true, banner: "Handing over after this step…" });
    expect(wheelUi("pending", false)).toMatchObject({ enabled: false, takeNow: false, banner: "The navigator is taking the wheel in another tab…" });
    expect(wheelUi("navigator", true)).toEqual({ button: "Hand back", action: "handback", enabled: true, takeNow: false, banner: "You're driving — the agent is waiting. Hand back when done.", driving: true, editable: true });
    expect(wheelUi("navigator", false)).toMatchObject({ enabled: false, banner: "The navigator is driving in another tab.", driving: false, editable: false });
  });

  it("offers to create a new file from the switcher's query (a relative path that isn't there yet)", () => {
    const files = ["src/a.js", "README.md"];
    expect(createCandidate("notes/todo.md", files)).toBe("notes/todo.md");
    expect(createCandidate("  ./b.js ", files)).toBe("b.js");
    expect(createCandidate("src/a.js", files)).toBeNull();
    expect(createCandidate("", files)).toBeNull();
    expect(createCandidate("../x.js", files)).toBeNull();
    expect(createCandidate("/etc/passwd", files)).toBeNull();
    expect(createCandidate("dir/", files)).toBeNull();
    expect(createCandidate("a b?", files)).toBe("a b?");
  });

});

describe("the speed control", () => {
  it("away from 1×: a Back to 1× button and the voice-off note; at 1×: neither; the tooltip says the voice plays only at 1×", () => {
    expect(speedUi(1)).toEqual({ showNormal: false, voiceOff: false, title: "Playback speed — the voice only plays at 1×; at other speeds, subtitles only" });
    expect(speedUi(1.25)).toMatchObject({ showNormal: true, voiceOff: true });
    expect(speedUi(0.5)).toMatchObject({ showNormal: true, voiceOff: true });
  });
});

describe("readStored: a key saved before the rename", () => {
  it("reads kaksin.x, else the old pairspective.x, else pairpilot.x", () => {
    const store = new Map<string, string>([["pairpilot.pane", "chat"], ["pairpilot.voice", "old"], ["kaksin.voice", "new"], ["pairpilot.baseline", "a"], ["pairspective.baseline", "b"]]);
    const s = { getItem: (k: string) => store.get(k) ?? null };
    expect(readStored(s, "kaksin.pane")).toBe("chat");
    expect(readStored(s, "kaksin.baseline")).toBe("b");
    expect(readStored(s, "kaksin.voice")).toBe("new");
    expect(readStored(s, "kaksin.none")).toBeNull();
  });
});


describe("the centred card: one at a time", () => {
  const agent = { role: "agent" as const, text: "Typing the loop." };
  const me = { role: "navigator" as const, text: "why a loop?" };
  it("question > the agent's sentence > my message > thinking", () => {
    expect(centerCard({ question: true, subtitle: agent, thinking: true })).toEqual({ kind: "question", you: null });
    expect(centerCard({ question: false, subtitle: agent, thinking: true })).toEqual({ kind: "agent", you: null });
    expect(centerCard({ question: false, subtitle: null, thinking: true })).toEqual({ kind: "thinking", you: null });
    expect(centerCard({ question: false, subtitle: me, thinking: false })).toEqual({ kind: "navigator", you: null });
    expect(centerCard({ question: false, subtitle: null, thinking: false })).toEqual({ kind: null, you: null });
  });
  it("my message while it thinks: the thinking card, with my words quoted on it", () => {
    expect(centerCard({ question: false, subtitle: me, thinking: true })).toEqual({ kind: "thinking", you: "why a loop?" });
  });
});

describe("clearOfBand: the typed line stays clear of the centred card", () => {
  it("no overlap: no scroll", () => {
    expect(clearOfBand({ top: 10, bottom: 28 }, { top: 200, bottom: 300 }, 600)).toBe(0);
    expect(clearOfBand({ top: 320, bottom: 338 }, { top: 200, bottom: 300 }, 600)).toBe(0);
  });
  it("overlapping: just above the card (8 px gap)", () => {
    expect(clearOfBand({ top: 210, bottom: 228 }, { top: 200, bottom: 300 }, 600)).toBe(36);
    expect(clearOfBand({ top: 290, bottom: 308 }, { top: 200, bottom: 300 }, 600)).toBe(116);
  });
  it("no room above: below it", () => {
    expect(clearOfBand({ top: 5, bottom: 23 }, { top: 0, bottom: 300 }, 600)).toBe(-303);
  });
});

describe("the file explorer's rows", () => {
  const files = ["src/b.js", "src/a.js", "src/lib/deep.js", "README.md", "package.json", "test/a.test.js"];
  const rows = (p: Partial<Parameters<typeof explorerRows>[0]>) =>
    explorerRows({ files, recent: [], query: "", expanded: new Set(), current: null, create: null, ...p }).map((r) => `${"  ".repeat(r.depth)}${r.kind === "dir" ? (r.open ? "▾ " : "▸ ") : r.kind === "group" ? "# " : r.kind === "create" ? "+ " : ""}${r.name}${r.current ? " *" : ""}`);

  it("folders first, then files, alphabetically; folders collapsed", () => {
    expect(rows({})).toEqual(["▸ src", "▸ test", "package.json", "README.md"]);
  });

  it("an expanded folder shows its children; the shown file's folders are open and it's marked", () => {
    expect(rows({ expanded: new Set(["src"]) })).toEqual(["▾ src", "  ▸ lib", "  a.js", "  b.js", "▸ test", "package.json", "README.md"]);
    expect(rows({ current: "src/lib/deep.js" })).toEqual(["▾ src", "  ▾ lib", "    deep.js *", "  a.js", "  b.js", "▸ test", "package.json", "README.md"]);
    expect(rows({ current: "src/lib/deep.js", collapsed: new Set(["src/lib"]) })).toEqual(["▾ src", "  ▸ lib", "  a.js", "  b.js", "▸ test", "package.json", "README.md"]);
  });

  it("recent files (that still exist) first, under Recent, then All files", () => {
    expect(rows({ recent: ["test/a.test.js", "gone.js"] })).toEqual(["# Recent", "test/a.test.js", "# All files", "▸ src", "▸ test", "package.json", "README.md"]);
  });

  it("searching: only the matching files, their folders open, no groups; at the wheel, Create <path> for a new one", () => {
    expect(rows({ query: "/a.", recent: ["README.md"] })).toEqual(["▾ src", "  a.js", "▾ test", "  a.test.js"]);
    expect(rows({ query: "zzz" })).toEqual([]);
    expect(rows({ query: "notes.md", create: "notes.md" })).toEqual(["+ Create notes.md"]);
  });
});

describe("boardRows", () => {
  const b = (name: string, type: "notes" | "sketch") => ({ id: name, name, type, createdAt: 0, updatedAt: 0 });
  it("lists boards with their path, type label and which one is shown", () => {
    expect(boardRows([b("plan", "notes"), b("login", "sketch")], "board:login")).toEqual([
      { name: "plan", type: "notes", path: "board:plan", label: "Notes", current: false },
      { name: "login", type: "sketch", path: "board:login", label: "Sketch", current: true },
    ]);
  });
  it("a shown code file marks none", () => {
    expect(boardRows([b("plan", "notes")], "a.ts")[0]!.current).toBe(false);
  });
});

describe("boardHeader", () => {
  it("names a shown board and its type; a file is not a board", () => {
    expect(boardHeader("board:plan", [{ id: "p", name: "plan", type: "notes", createdAt: 0, updatedAt: 0 }])).toEqual({ name: "plan", type: "notes", label: "Notes board" });
    expect(boardHeader("board:gone", [])).toEqual({ name: "gone", type: null, label: "Board (deleted)" });
    expect(boardHeader("a.ts", [])).toBeNull();
  });
});

describe("review r1 f10: boardHeader falls back to the board's history", () => {
  it("a board no longer listed (renamed, deleted) shows as the type it was", () => {
    expect(boardHeader("board:old", [], "sketch")).toEqual({ name: "old", type: "sketch", label: "Sketch board (renamed or deleted)" });
    expect(boardHeader("board:old", [])).toEqual({ name: "old", type: null, label: "Board (deleted)" });
  });
});

describe("review r2 f6: rewound, a board shows as it was", () => {
  it("behind live, the type at the playhead wins over today's", () => {
    const boards = [{ id: "1", name: "x", type: "notes" as const, createdAt: 0, updatedAt: 0 }];
    expect(boardHeader("board:x", boards, "sketch", true)?.type).toBe("sketch");
    expect(boardHeader("board:x", boards, "sketch", false)?.type).toBe("notes");
  });
});
