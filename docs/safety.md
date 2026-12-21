# Safety

How Kaksin keeps the driver's work visible and under your control — and where it isn't a sandbox.

[← Back to README](../README.md)

## Contents

- [The command guard](#the-command-guard)
- [Pointing at code: `show_file`](#pointing-at-code-show_file)
- [Deleting files: `delete_file`](#deleting-files-delete_file)
- [Built-in tools go through Kaksin](#built-in-tools-go-through-kaksin)
- [Rewinding holds the driver](#rewinding-holds-the-driver)
- [Taking the wheel holds the driver](#taking-the-wheel-holds-the-driver)
- [Only this page drives Kaksin](#only-this-page-drives-kaksin)
- [Commands and paths](#commands-and-paths)

## The command guard

**The driver can't write source with commands.** Hand-written source must be typed with `type_code` or `replace_code`, so you watch it happen.

**What `run_command` is for:**

- The system prompt and the `run_command` description forbid writing files by hand with commands, "not even if the navigator asks".
- But `run_command` **is** for project tooling that writes generated files: installing dependencies (`npm`/`pnpm`/`yarn`/`bun install|add`, `pip install`, `cargo add`, …), builds, codegen and formatters. The driver runs those itself instead of asking you to.

**What the guard refuses** — without running them:

- `touch`, `rm`, `mv`, `cp`, `mkdir`, `sed -i`;
- `>` / `>>` redirections, `tee`;
- `git checkout/restore/apply/rm/…`, `find -delete`;
- inline scripts that write files.

The driver receives `REFUSED: … was NOT run`, and a warning shows in Chat.

**What it allows:**

- Redirecting to `/dev/null`, and `2>&1`.
- **`git mv`** to move or rename a file. The move is shown as a step on the timeline ("Renamed `a` → `b`", or "Moved by `<command>`" for several files), and the driver gets a "Moved: a → b." line for each — not a warning.

### The before/after snapshot

The guard is a guard for an honest agent, not a sandbox. So every command is followed by a **before/after snapshot of the workspace** (the text of small files, capped).

**What it skips:**

- build output and vendored folders — `node_modules`, `.git`, `dist`, `build`, `target`, `.venv`, `__pycache__` are always skipped;
- what the project's `.gitignore` ignores. In a git repository git lists the files, so every `.gitignore`, `.git/info/exclude` and your global excludes count; without git, the `.gitignore` files are read.

So `cargo test` or `npm run build` doesn't flood the timeline. The file list (Open file…) follows the same rules.

**What it shows:**

- **Each file a command added or modified is a step** on the timeline ("Changed by \`<command>\`", with marks and rewind).
  - A file the timeline already showed uses that text as its "before" when the snapshot didn't keep it.
  - Files over 256 KB are only named.
- A deleted file is a note in Chat.
- The result tells the driver "Files it changed (shown to the navigator as steps): a (modified), b (added)." — not a warning.

## Pointing at code: `show_file`

When it explains code that's already there, the driver can show it to you. `show_file` opens the file, glides to the lines and outlines them while the explanation is spoken — like an edit's target, but no chapter and nothing changes.

- **Arguments:** `path`, optional `start_line` / `end_line` (1-based, clamped to the file, swapped when reversed), and `explanation`.
- **On the timeline:** it's a step ("Showed \`path\` · lines A–B"), so a rewind shows it again.
- **The outline** stays while it talks (its `say`, your messages, a command's output). It goes at its next editor step, edit, command, tool step or question.
- **With Follow file off**, it doesn't take over your editor.
- **Answers:** `showing <path> lines A–B`, or an `ERROR` (no such file, a folder, outside the workspace).

## Deleting files: `delete_file`

The driver deletes a file — or a folder and everything in it — with `delete_file` (`path`, optional `explanation` and `title`), never by asking you.

- **Same path safety as `type_code`:** inside the workspace only, never the workspace root or `.git`, no symbolic link on the way or as the target.
- **Paced like an edit:** its explanation is spoken first; it's done only at live, waiting while you're paused, rewound or at the wheel. An interruption cancels it.
- **Each file is a step:** a chapter **"Deleted \`path\`"** in the Changes pane, the file shown, a beat, then gone ("path was deleted." over the editor).
- **Rewinding** before it shows the file again with its last known content.
- **A folder** is one step per file it held (up to 200; files in `node_modules`, `.git`, `dist`, `build` and `target` are deleted but not listed), or one step for the folder when none is listed. The count in the result is the total.
- **Answers:** `deleted <path>` or `deleted directory <path> (N files)`, or an `ERROR` (missing, outside the workspace, not allowed).
- `rm` and `git rm` in `run_command` stay refused. The refusal says "to delete a file or a folder use delete_file."

## Built-in tools go through Kaksin

- **Every backend has the read-only `view`, `glob` and `grep`.** Claude has `Read`, `Glob`, `Grep`; OpenAI and the LLM API mode get Kaksin's own workspace-confined versions. All of them also have Kaksin's own tools.
- **Copilot and Claude also have [their own tools](guide.md#the-backends-own-tools)** — web, MCP, sub-agents, their file editors and their shell.
  - Each starts only at live, visible and on the timeline.
  - Their file editors never write themselves: the change is typed in the shared editor instead.
- **The OpenAI Agents SDK and the LLM API mode** have no such tools, so they stay on Kaksin's set.

## Rewinding holds the driver

While you're paused or behind live, **nothing happens**:

- no tool result returns to the driver;
- no new step starts, and no command launches;
- nothing changes on disk;
- built-in reads don't start (or hand back their results) either;
- an edit's beats — the file-switch interstitial, its card, the countdown, the start of the typing — are shown through the same gate, and their pauses wait while you're held.

When you're back at live, the step finishes and the driver continues.

- A rewind you ask for while a save or a command is in flight waits ("Rewind after save…", "Rewind after command finishes…") until it ends. Enter or going live cancels it.
- If your browser disconnects, the driver is released.

## Taking the wheel holds the driver

[Taking the wheel](take-the-wheel.md) holds the driver the same way:

- While the navigator drives, nothing of the agent's starts, returns, runs, speaks or is written.
- The calls it planned before the hand back aren't run, and are answered with what the navigator changed.
- The navigator edits only once the agent's effects in flight have settled.
- The navigator's own saves are confined to the workspace (no symbolic links), conditional and atomic.

## Only this page drives Kaksin

- Requests must name this machine (`localhost`, `127.0.0.1`, `[::1]`).
- The sessions and agent APIs and the WebSocket need the local token in the page.
- Another origin is refused even with it.

Details: [where your choice and keys are stored](agents.md#where-your-choice-and-keys-are-stored).

## Commands and paths

**Paths are confined to the workspace, symbolic links included.**

- The agent's edits and the navigator's saves go through one safe write: no symbolic link among the folders or as the file, conditional, atomic, and a new file never replacing one.
- The read tools Kaksin hosts (`view`, `glob`, `grep` for the OpenAI Agents SDK and the LLM API mode) refuse a path that resolves outside the workspace, and don't walk into links.

**Commands run in the workspace, with a time limit** — the **Command time limit** setting (10–1800 s, default 120). The driver is told the limit, and a timeout result says it.

**But commands aren't sandboxed.** You hear what the driver is about to run, and can interrupt. Neither is the backends' own shell. Use a disposable folder for experiments.
