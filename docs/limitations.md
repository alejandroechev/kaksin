# Limitations

Known gaps and trade-offs in Kaksin today.

[← Back to README](../README.md)

## Voice and pacing

- **Voice quality depends on the browser.** Chrome's voices are best; on macOS, Safari hides the Premium and Enhanced voices. Neural or cloud voices aren't built in. See [Voices](guide.md#voices).
- **Edit transitions add time:** a pause between edits (1.2 s by default) and the narration before typing. Turn them down in Settings, or raise the speed.
- **A rewound sentence replays from its start when you go live.** Chrome's pause and resume for speech is unreliable, so the live voice is cut and replayed instead.

## The timeline and change marks

- **"Edit n of m" counts the edits so far.** At live the latest edit is "of" itself; the totals grow as the session goes on.
- **The timeline lives in memory** and grows with the session; a reload starts it empty. It records only frames this browser saw.
- **A resumed session's timeline starts empty.** Rewinding reaches back only to when you reopened it; earlier history is in Chat.
- **Change marks after a server restart** start from the file as it was when the session was reopened (the baselines are kept in memory, not stored).
- **A forgotten rewind holds the driver indefinitely.** The behind chip and the status label make it visible.
- **A read whose result never reaches the post-tool-use hooks** (the runtime reports some denials and timeouts without them) holds rewinds for at most 20 s, or until the turn ends. Taking the wheel still waits for it (until the turn ends).

## Backends

- **The LLM API mode, Claude and OpenAI weren't run against the live APIs** during development (no keys were available). They're tested against local fakes of each API. Please report what differs.
- **Small or local models may not follow the driver rules** (whole files at once, no narration, no tool calls). See [the caveats](agents.md#backend-differences-and-caveats).
- **Switching the agent applies to the next session**, not the running one.
- **Resuming depends on the backend keeping its session.** Copilot and Claude Code keep theirs on disk in their own folders. If one is gone, Kaksin falls back to a summary (the driver then knows what happened, but not every detail).

## Editing and the wheel

- **The editor is read-only for you** — except while you've [taken the wheel](take-the-wheel.md). Otherwise you steer with words, selections and the player.
- **Taking the wheel edits files; it doesn't delete or rename them**, and only one tab drives at a time.
- **A tiny save race.** A save re-reads the file just before replacing it, but that re-read and the rename are two system calls: an outside write landing in between (microseconds) is lost.
- **Your edits reach the agent as a summary** with diffs capped at 200 lines. Beyond that it has to re-read the files (it's told to).

## Design boards

- The agent draws element by element (strokes aren't animated).
- Converting Mermaid and rendering a sketch's PNG or SVG need the session open in a browser (`read_board` then says "snapshot unavailable").
- Only the Copilot SDK backend gets the picture.
- Two sessions editing one sketch at the same moment merge per element (the last write wins); a note conflicts.
- The agent can't rename or delete boards.

## Users and sandboxing

- **One user.** Kaksin serves `localhost` for you alone. Several tabs on the *same* session mirror it, and any of them holding the driver holds it for all (other sessions are unaffected).
- **`run_command` isn't sandboxed**, beyond the guard, the before/after snapshot (every changed file shown as a step), the workspace folder and the [command time limit](safety.md#commands-and-paths). Neither is the backends' own shell.
