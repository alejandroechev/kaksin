# PairPilot

**Voice-based pair programming where the AI is the driver and you are the navigator.**

PairPilot's driver is a GitHub Copilot agent (via the [Copilot SDK](https://www.npmjs.com/package/@github/copilot-sdk)). It writes code into a shared editor **at human pace** — character by character, with natural jitter and pauses — while **explaining out loud** what it is doing and why. You watch, listen, and can **interrupt by voice at any moment**: the typing stops, what it has typed so far is kept and saved, the driver answers you, then finishes the edit from where it stopped (or adjusts it to what you said). At natural decision points it asks you, and waits for your spoken answer.

![Mid-typing](docs/screenshots/02-mid-typing.png)

| Start screen | Interruption |
| --- | --- |
| ![Start](docs/screenshots/01-start-screen.png) | ![Interruption](docs/screenshots/03-interruption.png) |

## Requirements

- **Node 22+**
- **Google Chrome** (recommended — uses the Web Speech API for speech recognition and synthesis). Other browsers work in text mode: you'll see a banner, and you can type instead of talking.
- A **GitHub Copilot** subscription and a logged-in Copilot user on this machine (the SDK's bundled runtime uses your existing login — e.g. after `copilot` / `gh auth login`).

## Run it

```bash
npm install
npm start          # builds the UI, serves http://localhost:4317 and opens it in your browser
```

1. Say or type **what to build** (hold **Hold to dictate** to speak it), optionally pick a workspace folder (default: a fresh `~/PairPilotWorkspace/<timestamp>`) and a model (default `claude-sonnet-5.5`; the list comes from your Copilot account).
2. Press **Start pairing**. The driver greets you, then starts working in small steps.

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run dev` | Server with reload (`tsx watch`, :4317) + Vite dev server with HMR (:5173, proxies `/ws`) |
| `npm run typecheck` | `tsc --noEmit` over server, client, scripts and tests |
| `npm test` | Vitest unit tests (core logic, no SDK) |
| `npm run e2e` | Playwright E2E in Chromium against the FakeAgent with mocked speech APIs (run `npx playwright install chromium` once) |
| `npm run build` | Production build of the UI into `dist/client` |
| `npm run smoke:real` | End-to-end smoke run against the **real** Copilot SDK (see below) |

Environment variables: `PAIRPILOT_PORT` (default 4317), `PAIRPILOT_AGENT=fake` (scripted driver, no Copilot needed), `PAIRPILOT_NO_OPEN=1` (don't open a browser), `PAIRPILOT_WORKSPACE_ROOT` (parent folder for new workspaces).

## Talking to your driver

- **Push-to-talk (default):** hold **Space** (when focus isn't in a text field) or hold the **mic button**, speak, release. Interim recognition is shown live under the transcript.
- **Hands-free:** toggle **Hands-free** to keep the mic open; an utterance is sent after a short silence. If you start talking while the driver is speaking, that's a **barge-in**: its voice stops immediately and your words interrupt it. The driver's own voice is filtered out (recognition results that closely match what it's currently saying are ignored), but headphones still help.
- **Type instead:** the box under the transcript goes through exactly the same path as voice.
- **Interrupt any time.** What happens depends on what the driver is doing:
  | Driver is… | Your utterance… |
  | --- | --- |
  | typing / speaking / running a command | stops it immediately; the part of the edit typed so far stays in the editor and is saved to disk, the command is killed, and the driver receives `INTERRUPTED by the navigator. Their words: "…"` plus exactly what was applied and how to finish it (the code still to append, or the partial text to replace). It answers you briefly, then finishes the edit. An edit interrupted before anything was typed is simply not applied. |
  | asking you a question | is the answer. |
  | thinking (no tool running) | is queued and delivered before its next step (that step is cancelled), or as a new message if the turn ends first. |
  | idle | starts a new turn. |
- **Files mid-work are in the file list.** The file the driver is typing appears right away, marked **✎ typing** (in italics while it isn't saved yet), and a file an interruption left partly edited is marked **◐ unfinished** until the driver completes it. Click around freely: clicking the driver's file returns to its live view, other files open read-only.
- **Pause / Resume** freezes typing and speech mid-sentence; **Stop** aborts the turn (unlike an interruption, the in-flight edit is rolled back). To just hold on for a moment, use **Pause**, not your voice.
- **Mute** switches to text-only: narration appears in the transcript and tools wait a reading-time delay (~200 wpm) instead of the voice.
- **Speed** slider: 5–80 characters/second (default 18, human-like) or **Instant**. **Rate** and **Voice** control the speech (defaults to Samantha / Daniel / Google US English when available).
- The editor **follows the driver** by default; click any file in the list to look around (read-only) and re-check **Follow agent** to jump back.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser UI (Vite + TypeScript)"]
    STT["SpeechRecognition<br/>push-to-talk / hands-free<br/>echo filter, barge-in"]
    TTS["speechSynthesis<br/>per-sentence, reports done"]
    ED["CodeMirror 6<br/>read-only, agent caret,<br/>replace highlight"]
    TR["Transcript + captions"]
    TERM["Terminal panel"]
  end
  subgraph Server["Node server (npm start, :4317)"]
    HUB["Hub<br/>HTTP static + WebSocket /ws<br/>settings, pause gate"]
    SES["PairSession"]
    RT["InterruptRouter<br/>idle / thinking / tool / asking"]
    TH["ToolHost<br/>say · type_code · replace_code<br/>run_command · ask_navigator<br/>(serialized, pacing, rollback)"]
    SP["SpeechCoordinator"]
    AG{{"DriverAgent interface"}}
    CA["CopilotAgent<br/>@github/copilot-sdk session"]
    FA["FakeAgent<br/>(scripted, PAIRPILOT_AGENT=fake)"]
  end
  CP[("Copilot runtime<br/>(bundled, JSON-RPC)")]
  FS[("Workspace folder")]

  STT -- "utterance" --> HUB
  TTS -- "speech_done" --> HUB
  HUB -- "speak / editor_* / term_* / transcript / status" --> Browser
  HUB --> SES --> RT
  SES --> AG
  AG --> CA --> CP
  AG --> FA
  CP -- "tool calls" --> CA --> TH
  FA --> TH
  TH --> SP --> HUB
  TH --> RT
  TH -- "write on completion,<br/>run commands" --> FS
  CP -- "view / glob / grep (read-only)" --> FS
```

Key ideas:

- **Pacing is the tool handler.** The SDK waits for a custom tool's handler to resolve, so `type_code` resolves only after the code was typed out (and the explanation spoken). The pacing engine (`src/server/core/pacing.ts`) emits chunks at the configured characters/second with jitter and pauses after newlines/punctuation, batching into ≥30 ms UI ticks.
- **Edits are live but transactional.** Typing streams `editor_insert` / `editor_delete` events to the browser; the file is written to disk when the edit completes, or with the part typed so far when you interrupt (the tool result then tells the driver how to finish: `type_code` in append mode with the remaining code, or `replace_code` on the partial text). Stop rolls the editor back to the on-disk content with `editor_rollback`.
- **One voice, one caret.** Models sometimes issue parallel tool calls; the ToolHost runs them strictly one at a time in request order, and calls requested before an interruption are answered with `SKIPPED: …` instead of running on a stale plan.
- **Restricted driver.** The Copilot session only has read-only built-ins (`view`, `glob`, `grep`) plus PairPilot's five tools, so every write and command goes through the paced, interruptible, visible path. Paths are resolved inside the workspace; anything escaping it is rejected.
- **Same interface, two drivers.** `CopilotAgent` and the scripted `FakeAgent` implement `DriverAgent` and share the ToolHost, so the UI and E2E tests exercise the real tool behaviour without network access.

Source map: `src/server/core` (pure logic: pacing, clock/pause gate, edits, paths, router) · `src/server/tools` (ToolHost, speech coordination, shell runner) · `src/server/agent` (Copilot + fake drivers, system prompt) · `src/server/{hub,session,app,main}.ts` · `src/client` (UI) · `src/shared` (protocol, sentence splitting, echo filter).

## Tests

- **Unit (Vitest, `npm test`)** — pacing (fake clock: timing, punctuation/newline pauses, batching, pause/resume, instant mode, abort), edits (exactly-once replace, rollback), path safety, interruption router (all four driver states + Stop), ToolHost (gradual typing, partial edits saved on interrupt and finished by append/replace, rollback on Stop, queued interrupts, parallel-call serialization, `ask_navigator`, commands incl. kill), sentence splitting, echo filter, and full FakeAgent sessions.
- **E2E (Playwright, `npm run e2e`)** — `SpeechRecognition` and `speechSynthesis` are replaced via `addInitScript` with fakes the test drives. Covers: gradual typing (editor length sampled repeatedly and seen to grow), spoken explanation in the transcript, file written to disk, voice interruption mid-typing → typing stops + partial edit kept and saved + spoken answer + the edit finished from where it stopped, `ask_navigator` answered by voice and by text, idle follow-up, Stop, Pause/Resume, hands-free echo filter + barge-in, files mid-work in the file list (a new file listed while it's typed, navigating away and back to its live content, marked unfinished after an interruption), unsupported-browser banner. It also writes the screenshots in `docs/screenshots/`.
- **Real SDK smoke (`npm run smoke:real`)** — starts the server with the real Copilot driver and drives it over the WebSocket like the browser (simulated TTS completion, 120 cps typing), injects a spoken question after 12 incremental editor updates of the first edit, answers any `ask_navigator`, and asserts: a `say`, a paced `type_code` with many incremental updates, edits never overlapping, an `INTERRUPTED` tool result followed by a spoken answer, both files on disk, and `node --test` exiting 0. The latest run is in [`docs/smoke-real-transcript.md`](docs/smoke-real-transcript.md).

## Notes on the Copilot SDK

Pinned to `@github/copilot-sdk@1.0.34`.

- **`COPILOT_CLI_PATH` must be unset.** If your shell points it at a newer Copilot CLI, the SDK fails with `SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4`. PairPilot deletes it from its own environment so the SDK's bundled runtime is used.
- **Always pass a model.** The runtime default isn't available on every account; PairPilot defaults to `claude-sonnet-5.5` and lists the rest via `client.listModels()`.
- **Session config used:** `workingDirectory` = workspace, `availableTools: ["view", "glob", "grep", "say", "type_code", "replace_code", "run_command", "ask_navigator"]`, `skipCustomInstructions: true`, `enableSkills: false`, `enableSessionStore: false`, `mcpServers: {}` (keeps globally configured MCP servers, skills and instruction files out of the driver), `systemMessage: { mode: "append" }` with the driver rules, custom tools with `skipPermission: true`, and `onPermissionRequest: approveAll` for the read-only built-ins.
- **Parallel tool calls happen** even when the system prompt asks for one at a time (observed in the first real smoke run: two `type_code` calls and a `say` overlapped). There is no SDK switch for this, so the ToolHost serializes calls itself (see above).
- **`session.abort()`** resolves the turn promptly: pending custom-tool handlers are resolved by PairPilot with an `ABORTED` result and `session.idle` follows. As a safety net, a navigator utterance during wind-down is queued and a 10 s fallback marks the turn ended.
- The driver sometimes ends a turn with a short markdown summary as a plain assistant message; it's shown in the transcript as a muted note, not spoken.

## Known limitations

- **Voice quality depends on the browser.** Chrome's built-in voices and cloud recognition are best; Safari/Firefox have partial or no `SpeechRecognition` (text input still works). Chrome's recognition needs network access and microphone permission (served from `localhost`, so it's allowed).
- **Echo filtering is heuristic** (word-sequence similarity with what's being spoken). With loudspeakers in hands-free mode, an echo can occasionally slip through or a short real interjection be dropped — use headphones or push-to-talk for best results.
- **Barge-in needs ≥2 recognized words** that don't match the driver's speech; very short interjections ("no!") in hands-free mode interrupt only once recognized as a final result.
- **Single session, single user.** One pairing session per server; multiple browser tabs mirror the same session. Changing the model applies to the next session.
- **The editor is read-only** for the navigator; you steer by voice/text. External edits made while the driver is mid-`replace_code` cause that edit to fail and be retried.
- **`run_command` is not sandboxed** beyond running in the workspace folder with a 120 s timeout; the driver can run anything your user can. Review what it says it's about to run (you hear it first) and interrupt if needed.
- Very large single edits are discouraged by the system prompt but not enforced; the model may occasionally type a whole small file in one call.
