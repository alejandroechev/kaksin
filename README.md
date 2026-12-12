# PairPilot

**Voice-first pair programming where the AI drives and you navigate.**

🌐 **Website:** https://alejandroechev.github.io/pairpilot/

PairPilot's driver is a GitHub Copilot agent (via the [Copilot SDK](https://www.npmjs.com/package/@github/copilot-sdk)). It types code into a shared editor **at human pace** — character by character — while **explaining out loud** what it's doing and why. Its words appear as **subtitles over the code**. You watch, listen, and steer from one **ask box**: the first keystroke (or word you dictate) pauses the driver, Enter interrupts it with your question and resumes. A **video-player bar** lets you pause, step back through what you missed, scrub the timeline and replay it — and while you look back, **the driver waits**. Select code to attach it to your next message.

![Typing with subtitles](docs/screenshots/02-typing-with-subtitles.png)

| Start | Rewound, with the timeline's markers |
| --- | --- |
| ![Start](docs/screenshots/01-start.png) | ![Rewound](docs/screenshots/03-rewound-timeline.png) |
| **Selection chips in the ask box** | **Tools pane (terminal + tool calls)** |
| ![Selection chips](docs/screenshots/04-selection-chips.png) | ![Tools pane](docs/screenshots/06-pane-tools.png) |
| **Chat pane** | **Settings pane** |
| ![Chat pane](docs/screenshots/05-pane-chat.png) | ![Settings pane](docs/screenshots/07-pane-settings.png) |

## Requirements

- **Node 22+**
- **GitHub Copilot CLI**, installed and **logged in** on this machine (run `copilot` and `/login`), with an active **GitHub Copilot subscription**. PairPilot uses the SDK's bundled runtime with your existing login.
- **Google Chrome** for voice (Web Speech API for speech recognition and synthesis). Other browsers work without voice: you'll see a banner, and you type instead.

## Quick start

```bash
npm install
npm start          # builds the UI, serves http://localhost:4317 and opens it in your browser
```

1. Type (or hold **Hold to dictate**) **what to build**. Optionally pick a workspace folder (default: a new `~/PairPilotWorkspace/<timestamp>`) and a model. The default is `claude-opus-5.5` if your account has it, otherwise your account's first model.
2. Press **Start pairing**. The driver greets you, then works in small steps: it types, explains, runs commands, and asks you at decision points.

Environment variables: `PAIRPILOT_PORT` (default 4317), `PAIRPILOT_AGENT=fake` (a scripted driver, no Copilot needed), `PAIRPILOT_NO_OPEN=1` (don't open a browser), `PAIRPILOT_WORKSPACE_ROOT` (the parent folder for new workspaces).

## How to use it

The screen shows only the present. At the top are the **file tabs**, in the middle the **editor** with **subtitles**, then the **player bar** and the **ask box**. On the right is an **icon rail** for the Chat, Tools and Settings panes.

### The ask box is the control

- **The first keystroke pauses** the driver's typing and speech.
- **Enter** sends your words, and always resumes. What your words do depends on the driver:
  - **Typing, speaking or running a command:** they interrupt it. The code typed so far is kept and saved, and the command is killed. The driver gets your words, plus exactly what was applied and how to finish. It answers you, then finishes the edit or adjusts it.
  - **Waiting on its question** (`ask_navigator`): they're the answer.
  - **Thinking:** they're queued and delivered before its next step.
  - **Idle:** they start a new turn.
- **Clearing the box** resumes without sending.
- **The ask box keeps the focus.** Clicking the editor or the player gives the focus back to it, so you can always just type.
- **Voice:** hold the **mic button** next to the box (push-to-talk), or turn on **Hands-free** in Settings.
  - Dictation goes **into the ask box**, so it pauses the driver just like typing does.
  - A final result is sent like Enter.
  - In hands-free mode, the driver's own voice is filtered out. While it talks, your speech only cuts in once at least two words don't match what it is saying.

### Subtitles

- **The driver's sentence:** white, over the bottom of the editor, at most two lines. Subtitles show even when you've muted the voice.
- **Your last message:** blue, until the driver speaks again.
- **The driver's question:** highlighted, and it stays up until you answer.
- **Tool chips** under the subtitle:
  - a command, e.g. `▶ node fizzbuzz.js → exit 0` (click it to open the Tools pane)
  - a warning chip when a command changed files (see Safety)
- The editor scrolls so the driver's caret is never hidden behind the subtitles.

### The player: a DVR on the driver's live stream

Every frame the browser receives is recorded on a timeline: each sentence, every typing chunk, each save, each command's start, output and exit, and your messages and the driver's questions. Recording happens in memory, so a reload starts an empty timeline (the chat history is restored from the server).

- **Buttons:** fast rewind, step back, play/pause, step forward, fast forward. There is no Stop button.
- **Status label:** e.g. `1× · Speaking`, `2× reverse · Replaying` or `Paused`.
- **Timeline:** shows the playhead, the live edge (red) and the live time. Markers show edits (purple), commands (green) and your messages (yellow); click one to jump there, or click anywhere on the timeline.
- **Beats:** a beat is a sentence, an edit or a command. Stepping moves one beat and pauses there.
- **Speeds:** 2×, 4× and 8×, forward or in reverse. Play returns to 1×. Playing forward stops at the live edge and drops to 1×: you can't play past what the driver has produced.
- **Speech plays only at 1× forward**, including when replaying past sentences. Faster, or in reverse, you see the subtitles only.
- **1× is the base typing speed** set in Settings.
- **While you're behind live:**
  - The editor shows the files as they were then, and follows the file being changed at that moment.
  - An **"N behind — back to live"** chip appears on the editor.
  - Rewinding is **view-only**: files on disk are always "now".

| Keys (the app focused, even with text in the ask box) | Action |
| --- | --- |
| <kbd>Option</kbd>+<kbd>←</kbd> / <kbd>Option</kbd>+<kbd>→</kbd> | Step back / forward one beat (hold to scrub) |
| <kbd>Option</kbd>+<kbd>Shift</kbd>+<kbd>←</kbd> / <kbd>→</kbd> | Cycle 2× → 4× → 8× in reverse / forward |
| <kbd>Option</kbd>+<kbd>Space</kbd> | Play / pause |
| <kbd>Option</kbd>+<kbd>L</kbd> | Back to live |

Use <kbd>Alt</kbd> instead of <kbd>Option</kbd> on Windows and Linux. These keys take precedence over the ask box's word jumps. They are matched on the physical key, because Option changes the typed character on macOS.

### Asking about the moment you're looking at

Send a message while you're rewound, and it carries what you were looking at: the file, the visible lines, how long ago that was, and that version of the file. Then playback jumps to live, where the answer arrives.

### Selection chips

- **Select code** in the editor and a chip `file:L–L` appears in the ask box. When you're rewound, it reads `file:L–L (N ago)`.
- **Each new selection adds a chip**, from any file. ✕ removes one, and clicking without selecting keeps them.
- **A chip keeps the text as it was when you selected it**, even if the driver changes those lines later.
- **Sending consumes the chips:** the driver receives each one's file, lines and exact text.
- **Selecting never pauses** the driver.

The context reaches the driver as a structured block after your words:

```text
why is this here?

[Navigator context]
They were looking at fizzbuzz.js, lines 1–6, as it was 0:07 ago (it has changed since). That version of the file:
<<<VIEWING fizzbuzz.js
…
VIEWING>>>
They selected fizzbuzz.js line 4:
<<<SELECTION fizzbuzz.js:4
    if (i % 15 === 0) out.push("FizzBuzz");
SELECTION>>>
```

### File tabs and panes

- **Tabs:** the files the driver worked on, plus any you opened. ✎ (pencil) marks the file being typed, even before it exists on disk. ⚠ marks a file an interruption left unfinished.
- **Follow pin:** keeps the editor on the driver's file.
- **⋯ menu:** lists the workspace's files to open, plus **New session**.
- **Chat pane:** the full transcript, including warnings.
- **Tools pane:** the terminal output, and every tool call with its result.
- **Settings pane:** voice (novelty voices filtered out), speech rate (0.7–1.6), mute, base typing speed, model (applies to the next session), hands-free dictation and the workspace path.
- **Pane layout:** one pane opens at a time and pushes the editor narrower; it overlays the editor in windows narrower than 760 px. The open pane is remembered across reloads.

## Safety

- **The driver can't change files with commands.** Every file change must be typed with `type_code` or `replace_code`, so you watch it happen.
  - The system prompt and the `run_command` description forbid writing files with commands, "not even if the navigator asks".
  - A **command guard** refuses file-writing commands **without running them**: `touch`, `rm`, `mv`, `cp`, `mkdir`, `sed -i`, `>`/`>>` redirections, `tee`, `git checkout/restore/apply/…`, `find -delete`, and inline scripts that write files. Redirecting to `/dev/null` and `2>&1` are allowed. The driver receives `REFUSED: … was NOT run`, and a warning shows in Chat.
  - The guard is a guard for an honest agent, not a sandbox. Every command is followed by a **before/after snapshot of the workspace**. Any file a command changed anyway raises a **warning chip** under the subtitles and adds a `WARNING` naming the files to the tool result.
- **Built-in tools are limited** to the read-only `view`, `glob` and `grep`, plus PairPilot's five tools. Everything else is unavailable.
- **Rewinding holds the driver.**
  - While you're paused or behind live, nothing happens: no tool result returns to the driver, no new step starts, no command launches, nothing changes on disk, and built-in reads don't start (or hand back their results) either.
  - When you're back at live, the step finishes and the driver continues.
  - A rewind you ask for while a save or a command is in flight waits ("Rewind after save…", "Rewind after command finishes…") until it ends. Enter or going live cancels it.
  - If your browser disconnects, the driver is released.
- **Paths are confined to the workspace.** Commands run there, with a 120 s timeout, but they aren't sandboxed: you hear what the driver is about to run, and can interrupt.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser UI (Vite + TypeScript)"]
    ASK["Ask box + mic<br/>(first key pauses, Enter sends)"]
    PL["Player<br/>timeline · playhead · holds"]
    ED["CodeMirror 6<br/>read-only, caret, selections"]
    SUB["Subtitles + tool chips"]
    TTS["speechSynthesis<br/>live voice (parks) + replay"]
  end
  subgraph Server["Node server (npm start, :4317)"]
    HUB["Hub<br/>WebSocket /ws · per-client holds<br/>rewind handshake"]
    GATE["PauseGate<br/>effect tokens (step/write/command/read)"]
    SES["PairSession + InterruptRouter"]
    TH["ToolHost<br/>say · type_code · replace_code<br/>run_command (guard + snapshot) · ask_navigator"]
    AG{{"DriverAgent"}}
    CA["CopilotAgent<br/>@github/copilot-sdk"]
    FA["FakeAgent (scripted)"]
  end
  CP[("Copilot runtime")]
  FS[("Workspace folder")]

  ASK -- "utterance (+ context block)" --> HUB
  PL -- "hold / rewind" --> HUB
  HUB -- "frames: editor_*, sentence_*, term_*, tool_result" --> PL
  PL --> ED & SUB & TTS
  HUB --> GATE
  HUB --> SES --> AG
  AG --> CA --> CP
  AG --> FA
  CP -- "tool calls" --> CA --> TH
  FA --> TH
  TH -- "every effect at live" --> GATE
  TH -- "writes, commands" --> FS
  CP -- "view / glob / grep<br/>(start and result wait for live)" --> FS
```

- **Pacing is the tool handler.** The SDK waits for a custom tool's handler, so `type_code` returns only once the code was typed and the explanation spoken. Speech goes sentence by sentence (`sentence_start` / `sentence_end` frames drive the subtitles and the timeline's beats).
- **One synchronous decision point for "live".** The server's `PauseGate` grants **effect tokens**. Every effect (a frame shown, a sentence starting, a file write, a command launch, a result handed back, a built-in read) takes a token with `tryEnter()` **in the same synchronous step as it acts**, with no `await` between the check and the act. While the gate is held, the effect waits and tries again.
  - A write holds its token until the write and its frames are done.
  - A command holds its token from launch until its process exits.
  - A built-in read holds its token from approval until its result is handed back.
  - Each queued call re-checks at its start that no interruption came while it waited.
- **The browser owns the timeline; the server owns the gate.**
  - The client sends `hold` while it is paused or behind. The gate is held while any connected client holds, and a client's hold is released when its socket closes.
  - Going behind is a handshake. The client sends `hold` with a rewind id; the server holds the gate at once, and answers `rewind_ready` only when no save, command or built-in read is in flight (after `rewind_pending` for a save or a command). Only then does the playhead move.
  - Once behind, further moves are local: the hold never lapsed.
- **The timeline stands still while the driver is held or idle**, so playing forward at 1× always catches up with live.
- **Built-in reads:** the Node SDK's hooks and permission handler can be async, and they await the gate.
  - `onPreToolUse` approves a `view`, `glob` or `grep` only at live. An approved read then holds a "read" token, so a rewind waits for it.
  - `onPostToolUse` (and `onPostToolUseFailure`) hand its result back to the model only at live.
  - A read is denied if you interrupted meanwhile.
  - The hooks do the work: the runtime doesn't ask permission for reads inside the workspace, as the real smoke run's gate log shows. `onPermissionRequest` gates any read it does ask about.
- **Parallel tool calls are serialized.** Models sometimes issue them anyway; one voice and one caret means calls run one at a time. Calls requested before an interruption return `SKIPPED`.

Source map:
- `src/server/core`: pacing, the gate, edits, paths, the router.
- `src/server/tools`: ToolHost, the command guard, snapshots, speech and the shell.
- `src/server/agent`: the Copilot and fake drivers, the prompt, gating and the model choice.
- `src/server/{hub,session,app,main}.ts`.
- `src/shared`: the protocol, the timeline and playback, the navigator context, CRLF offsets, sentences and the echo filter.
- `src/client`: the player, the editor, voice, view helpers, icons and `main.ts`.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Server with reload (`tsx watch`, :4317), plus a Vite dev server with HMR (:5173, proxies `/ws`) |
| `npm run typecheck` | `tsc --noEmit` over the server, the client, the scripts and the tests |
| `npm test` | Vitest unit tests |
| `npm run e2e` | Playwright E2E in Chromium, against the fake driver with mocked speech APIs (run `npx playwright install chromium` once); also regenerates `docs/screenshots/` |
| `npm run smoke:real` | An end-to-end run against the **real** Copilot SDK (see below) |

- **Unit tests (Vitest):**
  - pacing and the gate: tokens, chunks held while paused
  - the ToolHost: partial edits saved on interrupt, held calls that don't start, write or return; results handed back only at live; command tokens; sentence frames; guard refusals; snapshot warnings; read gating
  - the command guard: dozens of allowed and refused commands
  - snapshots, the hub's holds and rewind handshake, the default model, the prompt and the tool configuration
  - the timeline and playback, the player: handshake, replay, speeds, live clamp, ask-box pause, context on send
  - the navigator context, CRLF offsets, the view helpers and voices
  - full FakeAgent sessions
- **E2E (Playwright):**
  - the focus layout and panes (persisted, overlaying when narrow), subtitles (sentence, my message, sticky question)
  - the command chip opening the Tools pane
  - the player: pause and play, Option keys, steps, markers, 2×/4× clamped at live, reverse, a 1× replay re-speaking past sentences
  - the driver waiting while behind: no tool result, no file written, no input to the driver, then continuing; a rewind pending until a command finishes; a closed page releasing the driver
  - a rewound question carrying the viewing block, selection chips (including a past version)
  - `run_command` refusal and the changed-files warning
  - the ask box pausing, interrupting and resuming; tabs, the ⋯ menu and Follow
  - push-to-talk and hands-free dictation into the ask box, the echo filter, an unsupported browser
- **Real smoke (`npm run smoke:real`):**
  - Starts the server with the real Copilot driver, and drives it over the WebSocket like the browser does (simulated TTS, 120 chars/s).
  - Interrupts the first edit, and answers any question.
  - Then **rewinds in the middle of the next edit for 6 s**, and asserts that nothing was shown, returned, run or written while behind.
  - Also checks the paced edits, the interruption and its spoken answer, the files, `node --test` passing, and that built-in reads went through the gate.
  - The model is the server's default; override it with `SMOKE_MODEL`. The latest run is in [`docs/smoke-real-transcript.md`](docs/smoke-real-transcript.md).

### Notes on the Copilot SDK (pinned to 1.0.34)

- **`COPILOT_CLI_PATH` must be unset.** If it points at a newer Copilot CLI, the SDK fails with a protocol version mismatch. PairPilot removes it from its own environment, so the bundled runtime is used.
- **Session config:**
  - `availableTools: ["view", "glob", "grep", "say", "type_code", "replace_code", "run_command", "ask_navigator"]`
  - `skipCustomInstructions`, `enableSkills: false`, `enableSessionStore: false` and `mcpServers: {}` keep your global MCP servers, skills and instruction files out of the driver.
  - `systemMessage: { mode: "append" }` carries the driver rules.
  - The custom tools use `skipPermission: true`.
  - The `onPreToolUse` / `onPostToolUse` / `onPostToolUseFailure` hooks and the `onPermissionRequest` handler gate reads.

## Limitations

- **Voice quality depends on the browser.** Chrome's voices and cloud recognition are best. Recognition needs network access and microphone permission (allowed on `localhost`).
- **Echo filtering is a heuristic.** With loudspeakers in hands-free mode, an echo can occasionally slip through. Use headphones or push-to-talk.
- **A rewound sentence replays from its start when you go live.** Chrome's pause and resume for speech is unreliable, so the live voice is cut and replayed instead.
- **A forgotten rewind holds the driver indefinitely.** The behind chip and the status label make it visible.
- **The timeline lives in memory** and grows with the session; a reload starts it empty. It records only frames this browser saw.
- **A read whose result never reaches the post-tool-use hooks** (the runtime reports some denials and timeouts without them) holds rewinds for at most 20 s, or until the turn ends.
- **Single session, single user.** Several tabs mirror the same session, and any of them holding the driver holds it for all.
- **The editor is read-only for you.** You steer with words, selections and the player.
- **`run_command` isn't sandboxed**, beyond the guard, the snapshot warning, the workspace folder and the 120 s timeout.

PairPilot is also available as a tile in Workstreams.

## License

[MIT](LICENSE)
