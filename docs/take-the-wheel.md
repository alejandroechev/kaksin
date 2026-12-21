# Take the wheel

Edit the code yourself while the agent waits, then hand back with a note and it carries on from your changes.

[← Back to README](../README.md) · [User guide](guide.md)

## Contents

- [Taking it](#taking-it)
- [While you drive](#while-you-drive)
- [Saving your edits](#saving-your-edits)
- [Handing back](#handing-back)
- [Several tabs, reloads and disconnects](#several-tabs-reloads-and-disconnects)
- [From scripts](#from-scripts)

![You at the wheel: the editor is yours, the agent waits](screenshots/21-driving.png)

Sometimes it's quicker to type the change yourself. **Take the wheel** (in the header's second row, or <kbd>Option</kbd>+<kbd>H</kbd>) and you become the driver; hand back when you're done.

## Taking it

**It's an agreement, never a cut.**

- The agent finishes the step it's on (an edit, a sentence, a command). The banner says "Handing over after this step…", then the wheel is yours.
- **Take it now** ends that step early instead, the way an interruption does. The agent gets `INTERRUPTED: the navigator took the wheel` with what was applied so far.
- An idle agent, or one waiting on its question, hands over at once.
- One still asking its question hands over as soon as the question waits for its answer. Take it now cuts the question short — it isn't an answer.
- You take the wheel at live (a rewound tab jumps there first).
- The editor becomes yours only once everything the agent had under way has settled — a save, a command, a built-in read — even if its session has ended meanwhile.

## While you drive

**The agent is held** by the same gate as a rewind:

- its next tool call doesn't start;
- nothing is returned to it, nothing runs, nothing is spoken;
- its built-in reads wait.

It's a silent observer.

**The editor is yours:**

- Editable, with a coloured border and the banner "You're driving — the agent is waiting. Hand back when done."
- The player's controls (play, speed, ↺, next, the timeline) are off, and the subtitles hidden.
- **The file explorer** (Open file…) edits any workspace file. Its search offers **Create &lt;path&gt;** for a new one (inside the workspace only). Deleting and renaming files aren't part of it.

**The ask box becomes the note for the agent** ("Note for the agent (sent when you hand back)…"): <kbd>Enter</kbd> is a new line there, and <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Enter</kbd> hands back.

**Your edits are chapters too:**

- One navigator chapter per file per turn at the wheel, updated as you save.
- In their own colour (teal) on the timeline, in the hover cards and in the Changes pane ("You").
- The change marks attribute each line to whoever wrote it last: yours are teal, "Changed by you".

## Saving your edits

Saving is automatic: 500 ms after you stop typing, when you switch files, and when you hand back. "Saved" shows in the banner.

Saves are:

- **Confined to the workspace**, symbolic links included: a path through a linked folder, or a linked file, is refused.
- **Conditional:** a save applies only if the file is still what your last save left there. If someone changed it meanwhile, **your draft stays** and a bar asks:
  - **Keep mine** — saved over theirs;
  - **Take disk** — your draft is dropped.

  Any other failure offers **Retry** or **Discard my change**.
- **Atomic:** a temp file in the same folder, renamed over the file. A new file is linked into place, so it never replaces one that appeared meanwhile.

**Line endings:** each line keeps its own (a file mixing CRLF and LF stays mixed). A line you add takes the ending of the line before it. Undo back to the file and it's byte for byte what it was.

## Handing back

Hand back from the header or the banner, with <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Enter</kbd>, or with <kbd>Option</kbd>+<kbd>H</kbd>.

1. **Editing freezes**, and every edit is saved. The server stops accepting saves the moment the hand back starts.
2. **The hand back goes only once each save is confirmed.** If one fails, you keep the wheel and your drafts.
3. **The agent gets a summary of what you saved:** each file's content before your first save vs. your last save — never a later change by someone else. For each file edited, created or with only its line endings changed: its `+/−`, unified diffs (up to 200 lines, then "(truncated)"), and your note.
4. **Playback resumes at live.**

How the summary reaches the agent depends on what it was doing:

| The agent was… | What it gets |
| --- | --- |
| About to make a tool call | That call is **not run**. Its result is `NOT RUN: the navigator took the wheel and changed files. <summary> Re-read files before editing; then continue.` Every other call planned before the hand back (a parallel batch, or calls queued behind a question) is not run either. |
| Idle | A new prompt: `The navigator drove and changed: <summary> Note: <note>. Continue.` |
| Waiting on its question | The summary is the answer. |

The driver's rules (every backend) tell it to re-read the changed files, acknowledge your changes briefly by voice, then continue.

**Kaksin stopping while you drive** counts as handing back with what was saved: the agent hears the summary when the session resumes.

## Several tabs, reloads and disconnects

- **Only the tab that took the wheel edits.** The others show "The navigator is driving in another tab" (read-only) and follow your saves.
- **A lease.** Taking the wheel gives that tab a lease — a credential made by the server for this turn at the wheel, kept in the tab's session storage.
  - A reload presents it and keeps driving (and reopens the file you saved last).
  - Only one connection holds it at a time.
- **If the tab goes away for 60 s** (`KAKSIN_WHEEL_GRACE_MS`), the wheel is handed back for you with the note "(navigator disconnected)" — unless it comes back first, even while that hand back is finishing its saves.

## From scripts

`POST /api/sessions/<id>/wheel` with the local token (like the other session actions):

```text
{"action": "take" | "take_now" | "state" | "handback" | "save", "note", "path", "content", "expected"}
```

Scripts are a driver of their own: no tab can act for them, and they can't act for a tab.

See also: [Safety](safety.md#taking-the-wheel-holds-the-driver) · [Limitations](limitations.md) · [How the wheel works](architecture.md#the-wheel)
