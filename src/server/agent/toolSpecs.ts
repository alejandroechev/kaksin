import { z } from "zod";
import type { ToolHost } from "../tools/toolHost";
import { TOOL_DESCRIPTIONS } from "./systemPrompt";
import { CUSTOM_TOOLS } from "./gating";
import { KIT, PRIMITIVES } from "../../shared/sketchDraw";

/**
 * Kaksin's driver tools, described once for every backend: the name, what the
 * model is told, the parameters (a zod shape), and the ToolHost call that implements
 * it. Each adapter only wraps these in its SDK's tool type; the handler blocks until
 * the ToolHost returns (pacing, interruptions and the rewind hold live there).
 */
export interface CustomToolSpec {
  name: (typeof CUSTOM_TOOLS)[number];
  description: string;
  shape: z.ZodRawShape;
  invoke(host: Pick<ToolHost, "say" | "typeCode" | "replaceCode" | "deleteFile" | "showFile" | "runCommand" | "askNavigator" | "drawOnBoard" | "updateBoardElements" | "deleteBoardElements" | "readBoard" | "createBoard" | "listBoards" | "showBoard" | "exportBoard">, args: any): Promise<string>;
  /** For backends that take images (the Copilot SDK): the text and a picture. */
  invokeRich?(host: Pick<ToolHost, "readBoardRich">, args: any): Promise<{ text: string; image?: { data: string; mimeType: string } }>;
  /** Its parameters nest objects with optional fields: backends with a strict schema mode get it non-strict. */
  loose?: true;
}

const num = z.number().optional();
const PRIMITIVE = z.object({
  type: z.enum(PRIMITIVES).describe("rectangle, ellipse, diamond, text, line, arrow (between two elements) or frame."),
  id: z.string().optional().describe("A stable id for the element (default: made from its label)."),
  x: num.describe("Left, in board units (default: laid out below what's there)."),
  y: num.describe("Top, in board units (y grows downwards)."),
  width: num,
  height: num,
  label: z.string().optional().describe("Text inside a shape, an arrow's label, a frame's name."),
  text: z.string().optional().describe("A text element's text."),
  from: z.string().optional().describe("An arrow's start: an element id (or its exact label)."),
  to: z.string().optional().describe("An arrow's end: an element id (or its exact label)."),
  points: z.array(z.array(z.number())).optional().describe("A line's points, absolute [[x, y], …]."),
  stroke_color: z.string().optional().describe("e.g. #1e1e1e"),
  background_color: z.string().optional().describe("e.g. #a5d8ff"),
  font_size: num,
  frame: z.string().optional().describe("The id of a frame this element goes in."),
});
const COMPONENT = z.object({
  component: z.enum(KIT).describe("A wireframe-kit component; it becomes ordinary shapes, grouped."),
  id: z.string().optional().describe("A stable id for its main element."),
  label: z.string().optional().describe("Its text: the button's caption, the input's label, the card's title…"),
  x: num,
  y: num,
  width: num,
  height: num,
  items: z.array(z.string()).optional().describe("Items: a list's, sidebar's, navbar's, tabs', select's, card's or modal's lines; a text input's placeholder."),
  rows: z.array(z.array(z.string())).optional().describe("A table's rows; the first is the header."),
  checked: z.boolean().optional().describe("A checkbox or toggle that's on."),
});
const BOARD_ARG = z.string().describe("The board's name (board:<name> works too).");
const CHANGE = z.object({
  id: z.string().describe("The element's id (read_board lists them)."),
  x: num.describe("Move: the new left."),
  y: num.describe("Move: the new top."),
  width: num.describe("Resize: the new width."),
  height: num.describe("Resize: the new height."),
  label: z.string().optional().describe("Relabel: its new text (a shape's label, a text's text, an arrow's label, a frame's name)."),
  stroke_color: z.string().optional().describe("Restyle: the stroke colour."),
  background_color: z.string().optional().describe("Restyle: the fill colour."),
});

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
    name: "draw_on_board",
    description: TOOL_DESCRIPTIONS.draw_on_board,
    loose: true,
    shape: {
      board: BOARD_ARG,
      explanation: z.string().describe("One or two spoken sentences: what you're drawing and why (spoken before the drawing starts)."),
      title: z.string().optional().describe(TITLE_HINT),
      mermaid: z.string().optional().describe("A Mermaid diagram (flowchart, sequence, class or state) to draw."),
      elements: z.array(PRIMITIVE).optional().describe("Primitive elements to draw, in order (arrows come after their ends)."),
      components: z.array(COMPONENT).optional().describe("Wireframe-kit components, laid out top to bottom unless given x/y."),
    },
    invoke: (host, args) =>
      host.drawOnBoard({
        board: String(args.board ?? ""),
        explanation: String(args.explanation ?? ""),
        ...titleArg(args),
        ...(typeof args.mermaid === "string" && args.mermaid.trim() ? { mermaid: args.mermaid } : {}),
        ...(Array.isArray(args.elements) ? { elements: args.elements } : {}),
        ...(Array.isArray(args.components) ? { components: args.components } : {}),
      }),
  },
  {
    name: "create_board",
    description: TOOL_DESCRIPTIONS.create_board,
    shape: {
      name: z.string().describe("The board's name (short, e.g. 'login flow')."),
      type: z.enum(["notes", "sketch"]).describe("notes: Markdown (plans, lists, pseudocode, Mermaid); sketch: an Excalidraw canvas (UI sketches, diagrams)."),
      explanation: z.string().optional().describe("One spoken sentence on why (spoken first)."),
    },
    invoke: (host, args) => host.createBoard({ name: String(args.name ?? ""), type: args.type, ...(typeof args.explanation === "string" ? { explanation: args.explanation } : {}) }),
  },
  {
    name: "list_boards",
    description: TOOL_DESCRIPTIONS.list_boards,
    shape: {},
    invoke: (host) => host.listBoards(),
  },
  {
    name: "read_board",
    description: TOOL_DESCRIPTIONS.read_board,
    shape: { board: BOARD_ARG },
    invoke: (host, args) => host.readBoard({ board: String(args.board ?? "") }),
    invokeRich: (host, args) => host.readBoardRich({ board: String(args.board ?? "") }),
  },
  {
    name: "show_board",
    description: TOOL_DESCRIPTIONS.show_board,
    loose: true,
    shape: {
      board: BOARD_ARG,
      ids: z.array(z.string()).optional().describe("The elements to point at (read_board lists the ids)."),
      region: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional().describe("Or a region of the board."),
      explanation: z.string().optional().describe("One or two spoken sentences on what they're looking at."),
    },
    invoke: (host, args) =>
      host.showBoard({
        board: String(args.board ?? ""),
        ...(Array.isArray(args.ids) ? { ids: args.ids.map(String) } : {}),
        ...(args.region && typeof args.region === "object" ? { region: args.region } : {}),
        ...(typeof args.explanation === "string" ? { explanation: args.explanation } : {}),
      }),
  },
  {
    name: "update_board_elements",
    description: TOOL_DESCRIPTIONS.update_board_elements,
    loose: true,
    shape: {
      board: BOARD_ARG,
      explanation: z.string().describe("One or two spoken sentences: what you're changing and why (spoken first)."),
      title: z.string().optional().describe(TITLE_HINT),
      changes: z.array(CHANGE).describe("One entry per element: its id and what changes."),
    },
    invoke: (host, args) => host.updateBoardElements({ board: String(args.board ?? ""), explanation: String(args.explanation ?? ""), ...titleArg(args), changes: Array.isArray(args.changes) ? args.changes : [] }),
  },
  {
    name: "delete_board_elements",
    description: TOOL_DESCRIPTIONS.delete_board_elements,
    shape: {
      board: BOARD_ARG,
      explanation: z.string().describe("One spoken sentence: what you're erasing and why (spoken first)."),
      title: z.string().optional().describe(TITLE_HINT),
      ids: z.array(z.string()).describe("The ids of the elements to erase (read_board lists them)."),
    },
    invoke: (host, args) => host.deleteBoardElements({ board: String(args.board ?? ""), explanation: String(args.explanation ?? ""), ...titleArg(args), ids: Array.isArray(args.ids) ? args.ids.map(String) : [] }),
  },
  {
    name: "export_board",
    description: TOOL_DESCRIPTIONS.export_board,
    shape: {
      board: BOARD_ARG,
      format: z.enum(["md", "excalidraw", "svg", "png"]).describe("md for a Notes board; excalidraw, svg or png for a Sketch board."),
      folder: z.string().optional().describe("The workspace folder to write it in (default design/)."),
      explanation: z.string().optional().describe("One spoken sentence (spoken first)."),
    },
    invoke: (host, args) =>
      host.exportBoard({ board: String(args.board ?? ""), format: args.format, ...(typeof args.folder === "string" && args.folder.trim() ? { folder: args.folder } : {}), ...(typeof args.explanation === "string" ? { explanation: args.explanation } : {}) }),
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

/** The read-only tools Kaksin implements itself (for SDKs without built-in file tools). */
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
