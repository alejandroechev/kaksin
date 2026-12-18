import { z } from "zod";
import type { ToolHost } from "../tools/toolHost";
import { TOOL_DESCRIPTIONS } from "./systemPrompt";
import { CUSTOM_TOOLS } from "./gating";

/**
 * Pairspective's seven driver tools, described once for every backend: the name, what the
 * model is told, the parameters (a zod shape), and the ToolHost call that implements
 * it. Each adapter only wraps these in its SDK's tool type; the handler blocks until
 * the ToolHost returns (pacing, interruptions and the rewind hold live there).
 */
export interface CustomToolSpec {
  name: (typeof CUSTOM_TOOLS)[number];
  description: string;
  shape: z.ZodRawShape;
  invoke(host: Pick<ToolHost, "say" | "typeCode" | "replaceCode" | "deleteFile" | "showFile" | "runCommand" | "askNavigator">, args: any): Promise<string>;
}

const TITLE_HINT = "A short chapter title for this edit, 2–6 words (e.g. 'Handle 15 first'). Shown on the edit's card and in the timeline.";
const titleArg = (args: { title?: unknown }) => (typeof args.title === "string" && args.title.trim() ? { title: args.title.trim() } : {});

export const CUSTOM_TOOL_SPECS: readonly CustomToolSpec[] = [
  {
    name: "say",
    description: TOOL_DESCRIPTIONS.say,
    shape: { text: z.string().describe("What to say, 1–3 short sentences.") },
    invoke: (host, args) => host.say({ text: args.text }),
  },
  {
    name: "type_code",
    description: TOOL_DESCRIPTIONS.type_code,
    shape: {
      path: z.string().describe("File path relative to the workspace root."),
      code: z.string().describe("The exact code to type."),
      explanation: z.string().describe("One or two spoken sentences: what you're typing and why."),
      mode: z.enum(["overwrite", "append"]).optional().describe("Default 'overwrite'."),
      title: z.string().optional().describe(TITLE_HINT),
    },
    invoke: (host, args) => host.typeCode({ path: args.path, code: args.code, explanation: args.explanation, ...(args.mode ? { mode: args.mode } : {}), ...titleArg(args) }),
  },
  {
    name: "replace_code",
    description: TOOL_DESCRIPTIONS.replace_code,
    shape: {
      path: z.string().describe("File path relative to the workspace root."),
      find: z.string().describe("Exact existing text to replace (must match exactly once)."),
      replace: z.string().describe("Replacement text."),
      explanation: z.string().describe("One or two spoken sentences: what you're changing and why."),
      title: z.string().optional().describe(TITLE_HINT),
    },
    invoke: (host, args) => host.replaceCode({ path: args.path, find: args.find, replace: args.replace, explanation: args.explanation, ...titleArg(args) }),
  },
  {
    name: "delete_file",
    description: TOOL_DESCRIPTIONS.delete_file,
    shape: {
      path: z.string().describe("File or folder path relative to the workspace root."),
      explanation: z.string().optional().describe("One spoken sentence: what you're deleting and why."),
      title: z.string().optional().describe("A short chapter title (default: \"Deleted `path`\")."),
    },
    invoke: (host, args) => host.deleteFile({ path: args.path, ...(typeof args.explanation === "string" ? { explanation: args.explanation } : {}), ...titleArg(args) }),
  },
  {
    name: "show_file",
    description: TOOL_DESCRIPTIONS.show_file,
    shape: {
      path: z.string().describe("File path relative to the workspace root."),
      start_line: z.number().int().optional().describe("First line to show and outline (1-based)."),
      end_line: z.number().int().optional().describe("Last line (default: start_line)."),
      explanation: z.string().optional().describe("One or two spoken sentences on what they're looking at."),
      title: z.string().optional().describe("Ignored (a show is never a chapter)."),
    },
    invoke: (host, args) =>
      host.showFile({
        path: args.path,
        ...(typeof args.start_line === "number" ? { start_line: args.start_line } : {}),
        ...(typeof args.end_line === "number" ? { end_line: args.end_line } : {}),
        ...(typeof args.explanation === "string" ? { explanation: args.explanation } : {}),
      }),
  },
  {
    name: "run_command",
    description: TOOL_DESCRIPTIONS.run_command,
    shape: {
      command: z.string().describe("Shell command to run from the workspace root."),
      explanation: z.string().describe("One spoken sentence on why you're running it."),
    },
    invoke: (host, args) => host.runCommand({ command: args.command, explanation: args.explanation }),
  },
  {
    name: "ask_navigator",
    description: TOOL_DESCRIPTIONS.ask_navigator,
    shape: { question: z.string().describe("A short spoken question.") },
    invoke: (host, args) => host.askNavigator({ question: args.question }),
  },
];

/** The read-only tools Pairspective implements itself (for SDKs without built-in file tools). */
export const READ_TOOL_SPECS = {
  view: {
    description: "Read a workspace file (numbered lines; optionally a line range) or list a directory. Read-only.",
    shape: {
      path: z.string().describe("File or directory path relative to the workspace root ('.' for the root)."),
      start_line: z.number().int().optional().describe("First line to show (1-based)."),
      end_line: z.number().int().optional().describe("Last line to show."),
    },
  },
  glob: {
    description: "Find workspace files by glob pattern (e.g. '**/*.ts'). Read-only.",
    shape: {
      pattern: z.string().describe("Glob pattern, relative to the workspace root (or to `path`)."),
      path: z.string().optional().describe("Directory to search in (default: the workspace root)."),
    },
  },
  grep: {
    description: "Search workspace files for a regular expression; returns file:line:text. Read-only.",
    shape: {
      pattern: z.string().describe("Regular expression (JavaScript syntax)."),
      path: z.string().optional().describe("File or directory to search (default: the workspace root)."),
      glob: z.string().optional().describe("Only files matching this glob (e.g. '*.js')."),
      ignore_case: z.boolean().optional().describe("Case-insensitive search."),
    },
  },
} as const;
