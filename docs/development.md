# Development

Commands, what the tests cover, the real smoke runs, and notes on the pinned Copilot SDK.

[← Back to README](../README.md) · [Architecture](architecture.md)

## Contents

- [Commands](#commands)
- [Unit tests (Vitest)](#unit-tests-vitest)
- [E2E tests (Playwright)](#e2e-tests-playwright)
- [Real smoke runs](#real-smoke-runs)
- [Notes on the Copilot SDK (pinned to 1.0.34)](#notes-on-the-copilot-sdk-pinned-to-1034)

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Server with reload (`tsx watch`, :4317), plus a Vite dev server with HMR (:5173, proxies `/ws`) |
| `npm run typecheck` | `tsc --noEmit` over the server, the client, the scripts and the tests |
| `npm test` | Vitest unit tests |
| `npm run e2e` | Playwright E2E in Chromium with mocked speech APIs (run `npx playwright install chromium` once): the scripted driver, and the first-run Agent step against fake OpenAI / Anthropic servers (`e2e/agentServer.ts`); also regenerates `docs/screenshots/` |
| `npm run smoke:real` | An end-to-end run against the **real** Copilot SDK ([below](#real-smoke-runs)) |
| `npm run smoke:wheel` | A real Copilot **Take the wheel** check ([below](#real-smoke-runs)) |
| `npm run smoke:resume` | A real Copilot **resume** check: a tiny task (its edit titled by the model), a server restart, then "what was the task?" in the resumed session |

## Unit tests (Vitest)

### Core, tools and the player

- **Pacing and the gate:** tokens, chunks held while paused.
- **The ToolHost:** partial edits saved on interrupt; held calls that don't start, write or return; results handed back only at live; command tokens; sentence frames; guard refusals; the files a command changed as steps; delete_file; read gating.
- **The command guard:** dozens of allowed and refused commands.
- Snapshots, the hub's holds and rewind handshake, the default model, the prompt and the tool configuration.
- **The timeline and playback, the player:** handshake, replay, speeds (voice only at 1×), start of this edit (twice: the one before), next edit, chapters, cards and the interstitial at any moment, ask-box pause, context on send.
- **Minimal edits:**
  - `editScript` against every pair of short texts (exhaustively) and seeded random ones (CRLF, emoji), bottom-up order, unchanged lines untouched;
  - the ToolHost typing only the differences (replace and overwrite) and finishing an interrupted overwrite.
- **The edit beats:** card → narration → countdown → typing, the interstitial for another file, narration during typing when it doesn't come first, beats shrinking with the speed, and nothing shown — no interstitial, card, countdown or typing — while held.
- **Change hunks** (added / modified / deleted with the removed text, next / previous).
- **The view helpers:** when the editor may scroll by itself, a hand scroll leaving Follow scroll on, where a file coming into view scrolls, file header, chapter segments, Changes groups, card headings, the quick switcher's filter, the thinking card, the ask box's rows, the player's keys.
- **Voices:** Premium / Enhanced detection, order, labels, rate at a speed.
- The navigator context, CRLF offsets, the view helpers and voices.
- Full FakeAgent sessions.

### Sessions and resume

- **Sessions:**
  - the store (0700/0600, atomic writes, corrupt files skipped, caps, debounce);
  - the hub's isolation between sessions (holds, frames, interruptions, speech to the focused tab only);
  - the running limit, rename / end / delete and the sessions API;
  - restart → resume with each backend's handle, and the summary fallback when a backend can't resume.
- **Resume per backend:**
  - Copilot (session id → `resumeSession` with the config re-supplied, a stub client);
  - Claude (session id → `resume`);
  - the OpenAI Agents SDK and the LLM API (history restored, cut-off calls answered `ABORTED`, trimmed when large);
  - **integration tests resume through the real Claude Agent SDK, the real OpenAI Agents SDK and the LLM API loop (Anthropic, OpenAI-compatible and Gemini) against the fake servers.**

### The wheel

- The handover state machine.
- **The hand-back summary:** edited, created, unchanged byte for byte and line-endings-only files, unified diffs, the 200-line cap, CRLF, the note.
- **The ToolHost:** holding the next call and answering it NOT RUN; every call of a batch NOT RUN; a hand back with no call waiting going to the next call or the turn's end; Take it now; approved reads part of the step.
- **Safe writes:** a symlinked folder or file refused, a create never replacing a file, an update re-checked before its rename, a folder swapped for a link.
- **The room:**
  - lease-only saves; busy → pending → navigator;
  - the handover waiting for a command or read in flight, even after the session ended;
  - admission closed at hand back; external changes not attributed; a failed save stopping the hand back;
  - a question as a boundary; an idle agent prompted;
  - the grace period, and a reload calling off its hand back; a restart while driving;
  - the lease in the connection, one socket at a time; the HTTP principal.
- **The drafts:** one save per file, conflicts kept, retry/discard, line endings.
- Navigator chapters, line authorship (the provenance boundary after a reload) and the switcher's Create; the HTTP actions.

### Design boards

- **The store:** per workspace folder, under the config dir, 0600 records, rename / delete, restart, conditional writes, the per-element merge.
- `board:` paths in the text tools.
- **The Markdown preview:** raw HTML never run, safe links.
- **The scene model:** primitives, every wireframe-kit component without overlaps, arrows after their ends, Mermaid's elements, read-as-text, changes by id.
- **`draw_on_board`:** narration first, element by element, held while paused, faster at 2×, interrupted and saved partly.
- Moving / relabelling / erasing by id (unknown ids change nothing).
- `read_board` (text everywhere, a PNG only through the Copilot adapter), `show_board`, `create_board` / `list_boards` and the board list in prompts, exports.
- The wheel on boards (the hand back describing a sketch by element), element chips, the timeline's scenes and `show_board` outline.

### Workspace, security and the agent choice

- **The workspace chooser:**
  - absolute normalized paths (never in `.git`), folder names, branch suggestions;
  - listing folders (repositories marked), New folder (with `git init`);
  - worktrees (made from a base; every error — an existing branch or folder, a bad base or name, no commits — leaves nothing behind);
  - the hub starting a session in a new worktree (or undoing it), the recent workspaces, the folder API.
- **The first run:** Copilot, then Claude, then an LLM API picked; a detected backend skipping the Agent step.
- **The local token, host names and origins:** the page carries the token; a cross-origin or token-less WebSocket refused; a DNS-rebinding host refused; the APIs need the token.
- **The agent choice:** the config store (0600/0700, keys only when remembered), env precedence, readiness detection, the Agent API (same-origin JSON only, masked keys), backend switching.

### Backends

- **The LLM API mode:**
  - each protocol's request and reply conversion, retries and error text, URLs and headers per preset;
  - the loop with a stub model (order, argument errors, aborts, continuity);
  - **integration tests running the real loop over HTTP against fake Anthropic, OpenAI-compatible and Gemini servers** (tools in order, file typed, the rewind hold, Stop and continuation, an interruption mid-edit).
- **The Claude and OpenAI adapters** with stub SDKs (tool gating, aborts, history).
- **Integration tests with the real Claude Agent SDK and OpenAI Agents SDK** against local fake Anthropic and OpenAI servers (`tests/fakes/`): Messages, Responses, Chat Completions and Azure routes, held reads while rewound, interrupts and conversation continuity.

## E2E tests (Playwright)

### Take the wheel (`e2e/wheel.spec.ts`)

- After the current step ("Handing over after this step…", the step completes).
- The agent held (nothing reaches it, no thinking card), rewind off.
- Editing with autosave and "Saved", navigator chapters and marks, creating a file from the switcher.
- The note and ⌘/Ctrl+Enter, the NOT RUN summary reaching the driver and the driver carrying on.
- Take it now; an idle agent prompted.
- A file changed on disk under a draft: the draft kept, Keep mine, Take disk, the hand back refused until resolved, then waiting for the last save.
- Two tabs: a read-only watcher, a reload keeps driving, closing hands back after the grace period.

### Feedback round 1 (`e2e/feedback.spec.ts`)

- The card, narration before typing, the countdown and the file-switch interstitial (and their replay, and the settings that turn them down).
- Change marks against each baseline, the inline diff, the deletion marker's tooltip, next change, the ruler, and marks after a reload.
- Chapter segments with hover cards, the Changes pane, the header and seeking from an edit.
- A replacement typing only `count` twice (checked on the wire).
- The voice only at 1× and subtitles only at 1.25×, 0.75× and 2×.
- Every utterance in the chosen voice (before the voice list loads, live, and replayed after a rewind).
- The thinking card with the reasoning summary; the ask box growing to 8 lines with chips above.
- The voice order, the voice lab and the remembered voice.

### The UI

- The focus layout and panes (persisted, overlaying when narrow).
- The centred card: the agent's sentence, my message, my message on the thinking card, the caret kept clear of it.
- Recent files in the quick switcher (kept after a reload); find in file (⌘F, Esc back to the ask box).
- The command chip opening the Tools pane.
- **The player:** pause and play, the speed stepper, start of this edit (and twice), next edit, live, the Option keys, a 1× replay re-speaking past sentences.
- **The driver waiting while behind:** no tool result, no file written, no input to the driver, then continuing; a rewind pending until a command finishes; a closed page releasing the driver.
- A rewound question carrying the viewing block; selection chips (including a past version).
- `run_command` refusal, and the files a command changed shown as steps.
- The ask box pausing, interrupting and resuming.
- **The file explorer** (⌘P / Ctrl+P: the tree, folders, search, open by click and by Enter, recent files kept after a reload) and Follow file.
- **Follow scroll:** scrolling with the driver, still on after a hand scroll, off only by its button and remembered, back on jumping to the driver.
- Nothing scrolling the editor while paused — seeks, ↺, the timeline, the Changes pane, going live.
- The two-row header wrapping on a phone.
- No speech input (no mic, hands-free or dictate controls; text typed into the box as a dictation tool would pauses and sends), and a browser without speech synthesis.

### Sessions (`e2e/sessions.spec.ts`, its own server and an isolated `HOME`)

- Two sessions running at once in two tabs, typing or rewinding in one never holding the other, only the focused tab speaking.
- The home listing both with their status; rename.
- A **server restart** → both listed as Ended, resume restoring Chat and its files and continuing the conversation.
- The Sessions menu; delete keeping the workspace.

### The workspace (`e2e/workspace.spec.ts`)

- Browse… into a folder (repositories marked), Up, Use this folder, Recent.
- New folder… with git init.
- A repository's new git worktree (the branch and worktree made, the session running there, the branch listed).

### Design boards (`e2e/boards.spec.ts`)

One test per acceptance test AT-1…AT-18; `e2e/sessions.spec.ts` covers boards shared by a folder's sessions and kept across a restart.

- The Boards pane, Notes with the Mermaid preview, the agent typing a plan.
- Excalidraw loaded only with a Sketch board (no CDN), drawing and persisting.
- Mermaid drawn element by element after the narration, the wireframe kit, pause and 2×, edits by id.
- `read_board` with a real PNG, rewinding boards, Follow file.
- Drawing taking the wheel and the hand back, element and line chips, `show_board`, exports.

### The first-run Agent step (`e2e/agent.spec.ts`, isolated `HOME`)

- The detected agent skipping the step ("Detected"), the LLM API / Agent SDK choice, readiness badges and fix hints.
- Pre-selection: a new user just presses Start and the detected Claude Agent SDK drives a whole session against a fake Anthropic API.
- Test connection listing models and showing real errors (bad key, bad URL).
- The remembered choice after a reload; the Settings-pane selector switching to Gemini for a second session.
- A full session driven by the OpenAI Agents SDK.
- No API key in any WebSocket message, HTTP response or the page HTML.

## Real smoke runs

### `npm run smoke:real`

1. Starts the server with the real Copilot driver, and drives it over the WebSocket like the browser does (simulated TTS, 120 chars/s).
2. Interrupts the first edit, and answers any question.
3. Then **rewinds in the middle of the next edit for 6 s**, and asserts that nothing was shown, returned, run or written while behind.

It also checks the paced edits, the interruption and its spoken answer, the files, `node --test` passing, that built-in reads went through the gate, that edits came with titles from the model's `title` parameter, and that a replacement typed only what differs (the task ends with a small rename).

The model is the server's default; override it with `SMOKE_MODEL`. The latest run is in [`smoke-real-transcript.md`](smoke-real-transcript.md).

### `npm run smoke:wheel`

A real Copilot **Take the wheel** check:

1. Take the wheel once fizzbuzz.js is saved.
2. Change a line the agent wrote.
3. Hand back with a note.

The agent must re-read, acknowledge the change, keep it and finish with `node --test` passing. Transcript: [`smoke-wheel-transcript.md`](smoke-wheel-transcript.md).

### `npm run smoke:resume`

A real Copilot **resume** check: a tiny task (its edit titled by the model), a server restart, then "what was the task?" in the resumed session.

## Notes on the Copilot SDK (pinned to 1.0.34)

- **`COPILOT_CLI_PATH` must be unset.** If it points at a newer Copilot CLI, the SDK fails with a protocol version mismatch. Kaksin removes it from its own environment, so the bundled runtime is used.
- **Session config:**
  - `availableTools`: `view`, `glob`, `grep`, Kaksin's own tools, and the backend's own tools it routes (`bash`, `edit`, `create`, `apply_patch`, `web_fetch`, `web_search`, `task`, MCP tools).
  - `skipCustomInstructions`, `enableSkills: false`, `enableSessionStore: false` and `mcpServers: {}` keep your global MCP servers, skills and instruction files out of the driver.
  - `systemMessage: { mode: "append" }` carries the driver rules.
  - The custom tools use `skipPermission: true`.
  - The `onPreToolUse` / `onPostToolUse` / `onPostToolUseFailure` hooks and the `onPermissionRequest` handler gate reads.
