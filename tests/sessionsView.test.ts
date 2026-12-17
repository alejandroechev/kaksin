import { describe, expect, it } from "vitest";
import { audibleNow, filterSessions, firstScreen, SEARCH_THRESHOLD, tabTitle, timeAgo } from "../src/client/sessionsView";
import type { SessionSummary } from "../src/shared/sessions";

const s = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  title: `Session ${id}`,
  workspace: `/home/me/PairspectiveWorkspace/${id}`,
  workspaceLabel: `~/PairspectiveWorkspace/${id}`,
  agentLabel: "LLM API · Ollama",
  model: "qwen2.5-coder",
  status: "idle",
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe("the sessions home", () => {
  it("opens first when sessions exist; otherwise the start screen", () => {
    expect(firstScreen([], undefined)).toBe("start");
    expect(firstScreen([s("a")], undefined)).toBe("home");
    expect(firstScreen([s("a")], "a")).toBe("session");
  });

  it("filters by title, workspace, backend or model, case-insensitively, words in any order", () => {
    const list = [s("a", { title: "FizzBuzz kata" }), s("b", { title: "Todo API", agentLabel: "GitHub Copilot", model: "gpt-5.5" }), s("c", { workspaceLabel: "~/code/blog" })];
    expect(filterSessions(list, "").map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(filterSessions(list, "fizz").map((x) => x.id)).toEqual(["a"]);
    expect(filterSessions(list, "copilot todo").map((x) => x.id)).toEqual(["b"]);
    expect(filterSessions(list, "BLOG").map((x) => x.id)).toEqual(["c"]);
    expect(filterSessions(list, "gpt-5.5").map((x) => x.id)).toEqual(["b"]);
    expect(filterSessions([...list, s("d", { branch: "pairspective/add-a-test" })], "add-a-test").map((x) => x.id)).toEqual(["d"]);
    expect(SEARCH_THRESHOLD).toBe(8);
  });

  it("last activity reads like a person would say it", () => {
    const now = Date.UTC(2026, 11, 12, 12, 0, 0);
    expect(timeAgo(now - 20_000, now)).toBe("just now");
    expect(timeAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(timeAgo(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(timeAgo(now - 26 * 3600_000, now)).toBe("yesterday");
    expect(timeAgo(now - 5 * 86400_000, now)).toBe("5 days ago");
    expect(timeAgo(now - 60 * 86400_000, now)).toMatch(/2026|Oct/);
  });
});

describe("in a session", () => {
  it("the browser tab shows the session's title and status, so several tabs are told apart", () => {
    expect(tabTitle("FizzBuzz", "running")).toBe("FizzBuzz · Running — Pairspective");
    expect(tabTitle("FizzBuzz", "waiting")).toBe("● FizzBuzz · Waiting for you — Pairspective");
    expect(tabTitle(undefined, "idle")).toBe("Pairspective");
  });

  it("only a visible, focused tab speaks", () => {
    expect(audibleNow({ visibility: "visible", focused: true })).toBe(true);
    expect(audibleNow({ visibility: "visible", focused: false })).toBe(false);
    expect(audibleNow({ visibility: "hidden", focused: true })).toBe(false);
  });
});
