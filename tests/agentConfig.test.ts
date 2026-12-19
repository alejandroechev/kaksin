import { describe, expect, it } from "vitest";
import { backendToolsRule, DRIVER_SYSTEM_PROMPT, TOOL_DESCRIPTIONS } from "../src/server/agent/systemPrompt";
import { permissionDecision, postToolUseGate, preToolUseDecision, READ_ONLY_BUILTINS, CUSTOM_TOOLS } from "../src/server/agent/gating";

describe("the driver can't change files with run_command", () => {
  it("the system prompt and run_command's description forbid it", () => {
    expect(DRIVER_SYSTEM_PROMPT).toContain("Never create, edit or delete files with run_command");
    expect(DRIVER_SYSTEM_PROMPT).toContain("not even if the navigator asks");
    expect(TOOL_DESCRIPTIONS.run_command).toContain("never to create, change or delete files");
    expect(TOOL_DESCRIPTIONS.run_command).toContain("REFUSED without running");
  });

  it("but a move with git mv is allowed (shown as a step); a command the navigator must run goes in the question", () => {
    expect(DRIVER_SYSTEM_PROMPT).toContain("To move or rename a file, use `git mv <from> <to>` with run_command");
    expect(TOOL_DESCRIPTIONS.run_command).toContain("`git mv <from> <to>` IS allowed");
    expect(DRIVER_SYSTEM_PROMPT).toContain("put the exact command in the question");
    expect(TOOL_DESCRIPTIONS.ask_navigator).toContain("include the exact command in the question");
  });

  it("run_command is for project tooling that writes generated files; only hand-written source is typed", () => {
    for (const text of [DRIVER_SYSTEM_PROMPT, TOOL_DESCRIPTIONS.run_command]) {
      expect(text).toContain("npm install, pnpm/yarn/bun add, pip install, cargo add, …");
      expect(text).toContain("builds, code generators and formatters");
      expect(text).toContain("Only hand-written source must be typed with type_code or replace_code.");
    }
    expect(TOOL_DESCRIPTIONS.run_command).not.toContain("WARNING");
    expect(TOOL_DESCRIPTIONS.run_command).toContain("Files it changed");
    expect(backendToolsRule("bash", "edit")).not.toContain("moving files is not allowed");
    expect(backendToolsRule("bash", "edit")).toContain("`git mv`");
  });

  it("only view, glob and grep are built in, beside Kaksin's own tools", () => {
    expect([...READ_ONLY_BUILTINS]).toEqual(["view", "glob", "grep"]);
    expect([...CUSTOM_TOOLS].sort()).toEqual(["ask_navigator", "create_board", "delete_board_elements", "delete_file", "draw_on_board", "export_board", "list_boards", "read_board", "replace_code", "run_command", "say", "show_board", "show_file", "type_code", "update_board_elements"]);
  });

  it("run_command's description doesn't promise a fixed 120 s: it's the navigator's limit", () => {
    expect(TOOL_DESCRIPTIONS.run_command).not.toContain("120 s timeout");
    expect(TOOL_DESCRIPTIONS.run_command).toContain("the navigator's command time limit");
  });

  it("show_file points at existing code (described, and named in the prompt)", () => {
    expect(DRIVER_SYSTEM_PROMPT).toContain("use show_file to point at existing code");
    expect(TOOL_DESCRIPTIONS.show_file).toContain("Show the navigator a file, optionally a range of lines");
    expect(TOOL_DESCRIPTIONS.show_file).toContain("it never edits");
  });

  it("files and folders are deleted with delete_file, never by asking the navigator", () => {
    expect(DRIVER_SYSTEM_PROMPT).toContain("To delete a file or folder, use delete_file (never ask the navigator)");
    expect(DRIVER_SYSTEM_PROMPT).not.toContain("If a file must be deleted, ask the navigator");
    expect(backendToolsRule("bash", "edit")).not.toContain("Deleting files is not allowed");
    expect(TOOL_DESCRIPTIONS.delete_file).toContain("directory");
  });
});

describe("built-in reads wait for live", () => {
  const gate = (answer: "approved" | "denied") => {
    let calls = 0;
    return { calls: () => calls, fn: async () => (calls++, answer) };
  };

  it("a read permission is approved only once the gate grants it", async () => {
    const yes = gate("approved");
    expect(await permissionDecision("read", yes.fn)).toEqual({ kind: "approve-once" });
    expect(yes.calls()).toBe(1);
    const no = gate("denied");
    expect((await permissionDecision("read", no.fn)).kind).toBe("reject");
  });

  it("custom tools are approved (they gate themselves); anything else is rejected without asking", async () => {
    const g = gate("approved");
    expect(await permissionDecision("custom-tool", g.fn)).toEqual({ kind: "approve-once" });
    expect((await permissionDecision("shell", g.fn)).kind).toBe("reject");
    expect((await permissionDecision("write", g.fn)).kind).toBe("reject");
    expect(g.calls()).toBe(0);
  });

  it("pre-tool-use: a built-in read waits for the gate; Kaksin's tools pass; others are denied", async () => {
    const yes = gate("approved");
    expect(await preToolUseDecision("view", yes.fn)).toEqual({ permissionDecision: "allow" });
    expect(yes.calls()).toBe(1);
    expect((await preToolUseDecision("grep", gate("denied").fn)).permissionDecision).toBe("deny");
    expect(await preToolUseDecision("type_code", yes.fn)).toEqual({});
    expect((await preToolUseDecision("bash", yes.fn)).permissionDecision).toBe("deny");
    expect(yes.calls()).toBe(1);
  });
});

describe("a built-in read's result waits for live", () => {
  it("post-tool-use: a read hands its result back through the gate; other tools pass", async () => {
    let ended = 0;
    const end = async () => {
      ended++;
    };
    expect(await postToolUseGate("view", end)).toEqual({});
    expect(await postToolUseGate("type_code", end)).toEqual({});
    expect(ended).toBe(1);
  });
});

describe("the driver's rules for design boards", () => {
  it("explain boards and their tools, and export only when the navigator asks", () => {
    expect(DRIVER_SYSTEM_PROMPT).toContain("Address a board as the path board:<name>");
    expect(DRIVER_SYSTEM_PROMPT).toContain("use export_board only when the navigator asks to put a board in the repo");
    expect(TOOL_DESCRIPTIONS.export_board).toContain("ONLY when the navigator asks");
    expect(DRIVER_SYSTEM_PROMPT).toContain("You can't rename or delete boards");
  });
});
