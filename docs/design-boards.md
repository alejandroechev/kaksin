# Design boards

Notes and Sketch boards for the design talk around the code — plans, lists, API pseudocode, flowcharts, UI sketches — that you and the agent both work on.

[← Back to README](../README.md) · [User guide](guide.md)

## Contents

- [Two kinds of board](#two-kinds-of-board)
- [Using boards](#using-boards)
- [Where boards are kept](#where-boards-are-kept)
- [What the agent can do](#what-the-agent-can-do)
- [On the timeline](#on-the-timeline)
- [Pointing it at things](#pointing-it-at-things)
- [Loading](#loading)
- [Limits](#limits)

![A Notes board: the editor and its live preview](screenshots/29-notes-board.png)

Boards live in their own **Boards** pane: the grid icon on the rail, or <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>O</kbd>.

## Two kinds of board

| Kind | What it is |
| --- | --- |
| **Notes** | Markdown, edited beside a **live preview** in which ` ```mermaid ` blocks render as diagrams. |
| **Sketch** | An **Excalidraw** canvas (shapes, arrows, text, freehand), stored in the `.excalidraw` format — so an exported sketch opens on excalidraw.com and in Workstreams' Diagram tile. |

## Using boards

- **New board:** pick Notes or Sketch and name it, then open it from the list. Each board's menu renames or deletes it.
- **A board opens in the main view like a file.** The header shows `board:<name>` and its kind.
- **While the agent is idle**, you just type or draw on it.
- **While it works**, your first stroke or keystroke on a board **takes the wheel** (its step ends) — the same rule as code. Handing back tells it what you changed, element by element ("added rectangle "Search"…", "rectangle "Header": moved from … to …"), plus your note. See [Take the wheel](take-the-wheel.md).

## Where boards are kept

Boards are kept by Kaksin, not in your repo.

- They live in `~/.kaksin/boards/<workspace>/` (or under `KAKSIN_CONFIG_DIR`).
- They're attached to the **workspace folder**: every session on that folder sees the same boards, a session elsewhere doesn't, and they survive restarts.
- Creating or editing a board writes nothing in the workspace.

**Export…** (in the header) puts a board in the repo when it belongs there. It writes into the folder you pick (default `design/`):

- a note as `.md`;
- a sketch as `.excalidraw`, `.svg` or `.png`.

An export is a normal file change, in the explorer and the Changes pane.

## What the agent can do

The agent types and draws at your pace. It addresses a board as the path `board:<name>`.

### Notes

`type_code` / `replace_code` on `board:plan` work like they do on code: the same card, narration, typing, change marks and rewind. `show_file` points at its lines.

### Sketches: `draw_on_board`

![A Mermaid flow drawn element by element](screenshots/31-sketch-flow.png)

`draw_on_board` takes any of:

- a **Mermaid** diagram (flowchart, sequence, class, state), converted in your browser;
- **primitives**: rectangle, ellipse, diamond, line, arrow between ids, text, frame;
- the **wireframe kit**: button, text input, checkbox, toggle, select, card, list, table, navbar, sidebar, tabs, modal, image placeholder, text block — each made of ordinary shapes, grouped.

How it draws:

1. Its explanation is spoken first.
2. Each element **pops in** one at a time; labels are typed.
3. Arrows appear after both of their ends.
4. The view follows (Follow scroll).

Pause stops it mid-drawing, and the player's speed paces it.

![A Sketch board: the wireframe kit](screenshots/30-sketch-wireframe.png)

### All the board tools

| Tool | What it does |
| --- | --- |
| `draw_on_board` | Draws Mermaid, primitives or wireframe-kit elements on a sketch ([above](#sketches-draw_on_board)). |
| `update_board_elements` | Moves, resizes, relabels and restyles elements by id. A move glides, a relabel is typed. |
| `delete_board_elements` | Erases elements by id. An unknown id changes nothing (for both tools). |
| `read_board` | Returns a note's Markdown, or a sketch as text: every element's id, type, label, position and size, its group and frame, and the connections ("A → B (label)"). With the **Copilot SDK** backend it also gets a **PNG snapshot** of the sketch (rendered by your page) as an image; the other backends get the text. |
| `show_board` | Glides to elements (or a region) and outlines them while it explains — no change, no chapter. |
| `create_board`, `list_boards` | Create and list boards. Every prompt ends with a short `[Boards]` list (name, type, last change). |
| `export_board` | Exports a board — only when you ask. |

The agent can't rename or delete boards.

![show_board: pointing at elements](screenshots/32-show-board.png)

## On the timeline

- Every drawing or writing step is a **chapter** in the Changes pane.
- Rewinding shows a board as it was then (sketches too).
- Follow file follows the agent onto boards (off: your view stays).

## Pointing it at things

- **On a sketch**, select elements and a chip joins the ask box ("2 elements · login"; Shift+click adds to it). Your message carries their ids and labels.
- **On a note**, select lines for a chip like a code selection.

## Loading

Boards are loaded only when needed:

- Excalidraw (with React) is a separate bundle, loaded the first time a Sketch board is shown.
- Mermaid is loaded the first time a diagram is.
- Both, and Excalidraw's fonts, are served by Kaksin itself — no CDN.

## Limits

- The agent draws element by element (strokes aren't animated).
- Converting Mermaid and rendering a sketch's PNG or SVG need the session open in a browser (`read_board` then says "snapshot unavailable").
- Only the Copilot SDK backend gets the picture.
- Two sessions editing one sketch at the same moment merge per element (the last write wins); a note conflicts.
- The agent can't rename or delete boards.

See also: [how boards work inside](architecture.md#design-boards).
