import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { globFiles, grepFiles, viewFile, READ_LIMITS } from "../src/server/agent/readTools";
import { gatedRead, NOT_READ, preToolUseDecision, postToolUseGate, CLAUDE_TOOL_NAMES } from "../src/server/agent/gating";
import { CUSTOM_TOOL_SPECS } from "../src/server/agent/toolSpecs";
import { CUSTOM_TOOLS } from "../src/server/agent/gating";

const ROOT = path.resolve(".test-workspaces");
let ws: string;
let n = 0;

beforeEach(async () => {
  ws = path.join(ROOT, `reads-${process.pid}-${++n}`);
  await fs.mkdir(path.join(ws, "src/lib"), { recursive: true });
  await fs.mkdir(path.join(ws, "node_modules/x"), { recursive: true });
  await fs.writeFile(path.join(ws, "a.js"), "const a = 1;\nconsole.log(a);\n");
  await fs.writeFile(path.join(ws, "src/b.ts"), "export const b = 2;\n// TODO later\n");
  await fs.writeFile(path.join(ws, "src/lib/c.ts"), "export function c() {\n  return 'todo';\n}\n");
  await fs.writeFile(path.join(ws, "node_modules/x/index.js"), "// TODO vendored\n");
});
afterEach(async () => {
  await fs.rm(ws, { recursive: true, force: true });
});

describe("workspace-confined read tools", () => {
  it("view numbers lines, honours a line range and lists directories", async () => {
    expect(await viewFile(ws, { path: "a.js" })).toBe("1\tconst a = 1;\n2\tconsole.log(a);");
    expect(await viewFile(ws, { path: "a.js", start_line: 2, end_line: 2 })).toBe("2\tconsole.log(a);");
    const listing = await viewFile(ws, { path: "." });
    expect(listing).toContain("a.js");
    expect(listing).toContain("src/");
    expect(listing).not.toContain("node_modules");
  });

  it("view refuses paths outside the workspace and reports missing files", async () => {
    await expect(viewFile(ws, { path: "../../package.json" })).rejects.toThrow(/outside the workspace/);
    await expect(viewFile(ws, { path: "/etc/passwd" })).rejects.toThrow(/outside the workspace/);
    await expect(viewFile(ws, { path: "nope.txt" })).rejects.toThrow(/not found/i);
  });

  it("view caps long files", async () => {
    const big = Array.from({ length: READ_LIMITS.viewLines + 50 }, (_, i) => `line ${i}`).join("\n");
    await fs.writeFile(path.join(ws, "big.txt"), big);
    const out = await viewFile(ws, { path: "big.txt" });
    expect(out.split("\n").length).toBeLessThanOrEqual(READ_LIMITS.viewLines + 1);
    expect(out).toContain("truncated");
  });

  it("glob matches relative paths and basenames, skipping vendor folders", async () => {
    expect(await globFiles(ws, { pattern: "**/*.ts" })).toBe("src/b.ts\nsrc/lib/c.ts");
    expect(await globFiles(ws, { pattern: "*.js" })).toBe("a.js");
    expect(await globFiles(ws, { pattern: "src/*.{ts,js}" })).toBe("src/b.ts");
    expect(await globFiles(ws, { pattern: "*.py" })).toBe("No files match *.py.");
  });

  it("grep finds matches with file:line, case-insensitively when asked, within a sub-path", async () => {
    expect(await grepFiles(ws, { pattern: "TODO" })).toBe("src/b.ts:2:// TODO later");
    expect(await grepFiles(ws, { pattern: "todo", ignore_case: true })).toBe("src/b.ts:2:// TODO later\nsrc/lib/c.ts:2:  return 'todo';");
    expect(await grepFiles(ws, { pattern: "export", path: "src/lib" })).toBe("src/lib/c.ts:1:export function c() {");
    expect(await grepFiles(ws, { pattern: "const", glob: "*.js" })).toBe("a.js:1:const a = 1;");
    expect(await grepFiles(ws, { pattern: "(" })).toContain("a.js:2:console.log(a);");
    await expect(grepFiles(ws, { pattern: "x", path: "../" })).rejects.toThrow(/outside the workspace/);
  });
});

describe("gated reads (backends that run reads in Kaksin)", () => {
  function host(answer: "approved" | "denied") {
    const log: string[] = [];
    return {
      log,
      readStart: async (id: string) => (log.push(`start ${id}`), answer),
      readEnd: async (id: string) => {
        log.push(`end ${id}`);
      },
    };
  }

  it("a read starts only once approved, and its result is handed back after readEnd", async () => {
    const h = host("approved");
    const out = await gatedRead(h, "r1", async () => (h.log.push("read"), "content"));
    expect(out).toBe("content");
    expect(h.log).toEqual(["start r1", "read", "end r1"]);
  });

  it("a denied read never runs", async () => {
    const h = host("denied");
    const out = await gatedRead(h, "r1", async () => (h.log.push("read"), "content"));
    expect(out).toBe(NOT_READ);
    expect(h.log).toEqual(["start r1"]);
  });

  it("a failing read still ends (releasing its token) and returns the error", async () => {
    const h = host("approved");
    const out = await gatedRead(h, "r1", async () => {
      throw new Error("boom");
    });
    expect(out).toBe("ERROR: boom");
    expect(h.log).toEqual(["start r1", "end r1"]);
  });
});

describe("hook decisions with the Claude Agent SDK's tool names", () => {
  const gate = async () => "approved" as const;

  it("Read, Glob and Grep wait for the gate; Kaksin's MCP tools pass; anything else is denied", async () => {
    expect(await preToolUseDecision("Read", gate, CLAUDE_TOOL_NAMES)).toEqual({ permissionDecision: "allow" });
    expect(await preToolUseDecision("mcp__pairpilot__type_code", gate, CLAUDE_TOOL_NAMES)).toEqual({});
    for (const t of ["Bash", "Write", "Edit", "WebFetch", "Task", "mcp__other__x"]) {
      expect((await preToolUseDecision(t, gate, CLAUDE_TOOL_NAMES)).permissionDecision).toBe("deny");
    }
  });

  it("post-tool-use waits for live only after reads", async () => {
    let ended = 0;
    await postToolUseGate("Grep", async () => void ended++, CLAUDE_TOOL_NAMES);
    await postToolUseGate("mcp__pairpilot__say", async () => void ended++, CLAUDE_TOOL_NAMES);
    expect(ended).toBe(1);
  });
});

describe("the shared custom tool specs", () => {
  it("define exactly Kaksin's tools, each delegating to the ToolHost", async () => {
    expect(CUSTOM_TOOL_SPECS.map((s) => s.name)).toEqual([...CUSTOM_TOOLS]);
    const calls: string[] = [];
    const host = {
      say: async (a: unknown) => (calls.push(`say ${JSON.stringify(a)}`), "s"),
      typeCode: async (a: unknown) => (calls.push(`type ${JSON.stringify(a)}`), "t"),
      replaceCode: async () => (calls.push("replace"), "r"),
      deleteFile: async (a: unknown) => (calls.push(`delete ${JSON.stringify(a)}`), "d"),
      showFile: async (a: unknown) => (calls.push(`show ${JSON.stringify(a)}`), "f"),
      createBoard: async () => (calls.push("create"), "C"),
      listBoards: async () => (calls.push("list"), "L"),
      drawOnBoard: async (a: unknown) => (calls.push(`draw ${JSON.stringify(a)}`), "b"),
      readBoard: async () => (calls.push("read"), "R"),
      showBoard: async () => (calls.push("point"), "P"),
      exportBoard: async () => (calls.push("export"), "X"),
      updateBoardElements: async () => (calls.push("update"), "u"),
      deleteBoardElements: async () => (calls.push("erase"), "e"),
      runCommand: async () => (calls.push("run"), "c"),
      askNavigator: async () => (calls.push("ask"), "a"),
    };
    const results = [];
    for (const s of CUSTOM_TOOL_SPECS) results.push(await s.invoke(host as never, { text: "hi", path: "x", code: "", explanation: "e" } as never));
    expect(results).toEqual(["s", "t", "r", "d", "f", "b", "C", "L", "R", "P", "u", "e", "X", "c", "a"]);
    expect(calls[0]).toBe('say {"text":"hi"}');
    expect(calls[3]).toBe('delete {"path":"x","explanation":"e"}');
    expect(calls[4]).toBe('show {"path":"x","explanation":"e"}');
  });
});

describe("the read tools don't follow symbolic links out of the workspace", () => {
  const outside = () => `${ws}-outside`;
  beforeEach(async () => {
    await fs.mkdir(outside(), { recursive: true });
    await fs.writeFile(path.join(outside(), "secret.txt"), "TOP SECRET todo\n");
    await fs.symlink(outside(), path.join(ws, "linked"));
    await fs.symlink(path.join(outside(), "secret.txt"), path.join(ws, "secret.txt"));
  });
  afterEach(async () => {
    await fs.rm(outside(), { recursive: true, force: true });
  });

  it("view of a symlinked file or folder (or a path through one) is refused", async () => {
    await expect(viewFile(ws, { path: "secret.txt" })).rejects.toThrow(/outside the workspace/);
    await expect(viewFile(ws, { path: "linked" })).rejects.toThrow(/outside the workspace/);
    await expect(viewFile(ws, { path: "linked/secret.txt" })).rejects.toThrow(/outside the workspace/);
  });

  it("glob and grep don't search through them", async () => {
    await expect(grepFiles(ws, { pattern: "SECRET", path: "linked" })).rejects.toThrow(/outside the workspace/);
    await expect(globFiles(ws, { pattern: "*", path: "linked" })).rejects.toThrow(/outside the workspace/);
    expect(await grepFiles(ws, { pattern: "SECRET" })).toBe("No matches for SECRET.");
    expect(await globFiles(ws, { pattern: "**/secret.txt" })).toBe("No files match **/secret.txt.");
  });

  it("a symbolic link that stays inside the workspace still works", async () => {
    await fs.symlink(path.join(ws, "a.js"), path.join(ws, "alias.js"));
    expect(await viewFile(ws, { path: "alias.js" })).toContain("const a = 1;");
  });
});
