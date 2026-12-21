# Architecture

How Kaksin is built: a browser UI that owns the timeline, and a Node server that owns the gate, the sessions and the driver backends.

[← Back to README](../README.md) · [Development](development.md)

## Contents

- [System diagram](#system-diagram)
- [Sessions and the hub](#sessions-and-the-hub)
- [Driver backends](#driver-backends)
- [Pacing and edits](#pacing-and-edits)
- [The gate: one decision point for "live"](#the-gate-one-decision-point-for-live)
- [The wheel](#the-wheel)
- [Design boards](#design-boards)
- [Source map](#source-map)

## System diagram

```mermaid
flowchart LR
  subgraph Browser["Browser UI (Vite + TypeScript)"]
    ASK["Ask box<br/>(first key pauses, Enter sends)"]
    PL["Player<br/>timeline · chapters · speed · holds"]
    ED["CodeMirror 6<br/>read-only, caret, selections<br/>change marks · inline diff · target"]
    NAV["File header · file explorer<br/>Changes pane · chapter cards"]
    SUB["Centred card (what's said, thinking,<br/>the question) + tool chips"]
    TTS["speechSynthesis<br/>live voice (parks) + replay"]
    BV["Boards: Notes preview (marked + Mermaid)<br/>Sketch: Excalidraw island (lazy chunk)<br/>renders Mermaid / PNG / SVG for the server"]
  end
  subgraph Server["Node server (npm start, :4317)"]
    HUB["Hub<br/>sessions by id · /ws?session=<id><br/>running limit · /api/sessions"]
    ROOM["Room (one per session)<br/>its browsers' holds · speech to the focused tab<br/>transcript · work files"]
    GATE["PauseGate (per session)<br/>effect tokens (step/write/command/read)"]
    SES["PairSession + InterruptRouter<br/>start · resume (handle or summary)"]
    STORE[("SessionStore<br/>~/.kaksin/sessions/<id>.json")]
    TH["ToolHost<br/>say · type_code · replace_code (edit beats, minimal diffs)<br/>delete_file · run_command (guard + snapshot → steps) · ask_navigator<br/>board tools (draw, read, show, change, export)<br/>the backend's own tools (web, MCP, shell, edits)"]
    BS[("BoardStore<br/>~/.kaksin/boards/<workspace>/")]
    SVC["AgentService<br/>Agent step API · detection<br/>~/.kaksin/config.json"]
    AG{{"DriverAgent"}}
    AA["ApiAgent (LLM API mode)<br/>own loop · plain fetch<br/>Anthropic / Chat Completions / Gemini"]
    CA["CopilotAgent<br/>@github/copilot-sdk"]
    CL["ClaudeAgent<br/>@anthropic-ai/claude-agent-sdk<br/>(in-process MCP tools + hooks)"]
    OA["OpenAIAgent<br/>@openai/agents<br/>(function tools + gated reads)"]
    FA["FakeAgent (scripted)"]
  end
  CP[("Copilot runtime")]
  CC[("Claude Code runtime<br/>→ Anthropic / Bedrock / Vertex")]
  OAI[("OpenAI / Azure /<br/>compatible server")]
  LLM[("Anthropic · OpenAI · Gemini ·<br/>Ollama · LM Studio · OpenRouter ·<br/>Groq · Azure · compatible")]
  FS[("Workspace folder")]

  ASK -- "utterance (+ context block)" --> HUB
  PL -- "hold / rewind" --> HUB
  HUB -- "frames: editor_*, sentence_*, term_*, tool_result" --> PL
  PL --> ED & SUB & TTS & NAV
  HUB --> ROOM --> GATE
  ROOM --> SES --> AG
  ROOM -- "debounced, atomic saves" --> STORE
  STORE -- "load at startup" --> HUB
  SVC -- "chosen backend" --> HUB
  AG --> AA --> LLM
  AG --> CA --> CP
  AG --> CL --> CC
  AG --> OA --> OAI
  AG --> FA
  CP -- "tool calls" --> CA --> TH
  CC -- "tool calls" --> CL --> TH
  OAI -- "tool calls" --> OA --> TH
  LLM -- "tool calls" --> AA --> TH
  FA --> TH
  TH -- "every effect at live" --> GATE
  TH -- "writes, commands" --> FS
  TH -- "board:<name> reads and writes" --> BS
  HUB -- "board_render (Mermaid, PNG, SVG)" --> BV
  CP -- "view / glob / grep<br/>(start and result wait for live)" --> FS
  CC -- "Read / Glob / Grep<br/>(gated by hooks)" --> FS
  OA -- "view / glob / grep<br/>(gatedRead)" --> FS
  AA -- "view / glob / grep<br/>(gatedRead)" --> FS
```

## Sessions and the hub

**Many sessions, one server.**

- The `Hub` keeps the sessions (`Room`s) by id and the browsers attached to each.
  - A page at `/s/<id>` connects to `/ws?session=<id>`.
  - `/` (the home and the start screen) connects without one and gets the session list.
- **Each `Room` has its own** `PauseGate` (so a hold or rewind is scoped to its session), `PairSession`, speech, status, transcript, work files and live document.
  - Frames go only to its browsers.
  - Speech goes only to those that may speak (`audible`).
- **Stored sessions** are loaded at startup as rooms without a live backend. The first utterance re-creates it (`PairSession.resume`: the backend's resume handle, else a fresh backend with a transcript summary).
- **`SessionStore`** writes each room's record (debounced, temp file + rename) on activity, and everything on shutdown.
- **Resume handles:** `DriverAgent.resumeHandle()` gives each backend's handle; `AgentCreateOptions.resume` takes it back (or throws `ResumeUnavailable`).

## Driver backends

**One driver interface, four backends.**

- `DriverAgent` (send / abort / dispose) is implemented by `ApiAgent` (the LLM API mode), `CopilotAgent`, `ClaudeAgent` and `OpenAIAgent` (plus the scripted `FakeAgent`).
- All share the system prompt (`systemPrompt.ts`), Kaksin's tool definitions (`toolSpecs.ts`), the read gating (`gating.ts`) and turn tracking (`turns.ts`).
- `AgentService` builds the chosen backend from `AgentSettings` (env + `~/.kaksin/config.json`), serves the Agent step (`GET/POST /api/agent`, `/api/agent/test`, `/api/agent/detect`) and swaps the backend for the next session.

### LLM API

- `apiAgent.ts` is the loop: request → tool calls run one at a time through the ToolHost → results → repeat until no tool calls.
- Stop is an `AbortController` on the request; pending calls are answered `ABORTED`, and the history is kept.
- `llmApi.ts` converts a neutral conversation to the Anthropic Messages, OpenAI Chat Completions and Gemini `generateContent` formats. It echoes each provider's raw assistant content (e.g. Gemini thought signatures), with retries and the providers' own error text.
- Tool arguments are validated with the same zod schemas before anything runs.

### Claude

- One streaming-input `query()` per session.
- Kaksin's tools run in an in-process MCP server.
- `Read` / `Glob` / `Grep` are gated by `PreToolUse` / `PostToolUse` hooks and `canUseTool`.
- The same hooks route:
  - `Bash` → `ToolHost.shellStart` / `shellEnd`;
  - `Edit` / `Write` / `MultiEdit` → denied, computed here and typed through `ToolHost.applyExternalEdit`;
  - `WebFetch` / `WebSearch` / `Task` / `Agent` and other MCP tools → `toolStart` / `toolEnd`.
- The other built-ins are disallowed.

### Copilot's own tools

- The pre-tool-use hook starts web, MCP and sub-agent tools at live (`toolStart`).
- Its permission request runs `bash` at live (`shellStart`, with `tool.shell_output` streamed into the terminal).
- It turns a `write` (edit / create / apply_patch) into typing (`applyExternalEdit`), denied with "Applied in the navigator's shared editor (typed live)…".
- The post-tool-use hooks end them.
- A shell's changes come from a content snapshot of the workspace before and after (`snapshotContents`, capped).

### OpenAI

- A `run()` per navigator turn, with the history carried over.
- Function tools for Kaksin's tools.
- `view` / `glob` / `grep` implemented by Kaksin (`readTools.ts`) and wrapped in `gatedRead`.

### Built-in reads (Copilot)

The Node SDK's hooks and permission handler can be async, and they await the gate.

- `onPreToolUse` approves a `view`, `glob` or `grep` only at live. An approved read then holds a "read" token, so a rewind waits for it.
- `onPostToolUse` (and `onPostToolUseFailure`) hand its result back to the model only at live.
- A read is denied if you interrupted meanwhile.
- The hooks do the work: the runtime doesn't ask permission for reads inside the workspace, as the real smoke run's gate log shows. `onPermissionRequest` gates any read it does ask about.

## Pacing and edits

- **Pacing is the tool handler.** The SDK waits for a custom tool's handler, so `type_code` returns only once the code was typed and the explanation spoken. Speech goes sentence by sentence (`sentence_start` / `sentence_end` frames drive the subtitles and the timeline).
- **Parallel tool calls are serialized.** Models sometimes issue them anyway; one voice and one caret means calls run one at a time. Calls requested before an interruption return `SKIPPED`.

### An edit's beats (`ToolHost.beginEdit`)

1. A `file_switch` frame (when the previous edit was in another file) and a gated pause.
2. Then, in one step, `editor_open` and `edit_card` (title, lines, target, `+/−`, a preview).
3. The narration (awaited first when "narrate before typing" is on).
4. `edit_countdown` and a gated pause.
5. `edit_go`, and the typing.

- Each frame is shown with an effect token, like every other effect.
- The pauses are `gatedSleep`s, so they stand still while held, and shrink with the player's speed (`Settings.rate`, which also multiplies the typing speed).
- The browser records the frames on its timeline, so the cards, the countdown and the interstitial replay.

### Minimal edits (`shared/editScript.ts`)

- `editScript(old, new)` is a line diff (longest common subsequence) whose changed blocks are refined to the characters that differ (never splitting a surrogate pair). It's returned bottom-up so each hunk's offsets stay valid.
- Large regions are first split at lines that occur once on each side (patience anchors).
- A region still too big to diff is one atomic hunk, replaced in a single gated step, so it is never saved half-erased.
- `replace_code` and `type_code` over an existing file animate only those hunks (erase, then type), whole code points and CRLF pairs at a time.
- An interruption reports exactly what is in the file and how to finish.

### Change marks (`shared/changes.ts`, `client/changeMarks.ts`)

The shown file is diffed by lines against the chosen baseline:

- the file before the session — the timeline's first `editor_open`, or the server's `hello.baselines` after a reload;
- before my last message;
- or before the edit at the playhead.

The result is drawn as CodeMirror line decorations, a gutter, block widgets for the inline diff, and a ruler.

## The gate: one decision point for "live"

The server's `PauseGate` grants **effect tokens**.

- Every effect (a frame shown, a sentence starting, a file write, a command launch, a result handed back, a built-in read) takes a token with `tryEnter()` **in the same synchronous step as it acts**, with no `await` between the check and the act.
- While the gate is held, the effect waits and tries again.
- A write holds its token until the write and its frames are done.
- A command holds its token from launch until its process exits.
- A built-in read holds its token from approval until its result is handed back.
- Each queued call re-checks at its start that no interruption came while it waited.

### The browser owns the timeline; the server owns the gate

- The client sends `hold` while it is paused or behind. The gate is held while any connected client holds, and a client's hold is released when its socket closes.
- **Going behind is a handshake.** The client sends `hold` with a rewind id; the server holds the gate at once, and answers `rewind_ready` only when no save, command or built-in read is in flight (after `rewind_pending` for a save or a command). Only then does the playhead move.
- Once behind, further moves are local: the hold never lapsed.
- **The timeline stands still while the driver is held or idle**, so playing forward at 1× always catches up with live.

## The wheel

`shared/wheel.ts` and `server/wheelController.ts`: a state machine (agent → pending → navigator → agent) per room. See [Take the wheel](take-the-wheel.md) for the user's view.

**Taking it:**

- Taking it while the agent is mid-step waits for `ToolHost`'s `onStepEnd`. It fires in the same synchronous step the step's result is handed back, so the gate is held before the agent can start its next call.
- The wheel is then one more reason the room's `PauseGate` is held.
- Once held, the navigator may edit only after `settled()`: no effect token left in the gate, and no approved read still running (`ToolHost.readsSettled`, which waits for the read's post-tool hook or the turn's end, not just its rewind timeout).
- A question is a boundary too (`onQuestionWaiting`).

**Navigator saves:**

- They go through `core/safeWrite.ts`: a realpath'd root, no symbolic link on the way, conditional, a temp file in the verified folder, re-checked just before a rename — or a no-replace link for a new file.
- One at a time, each answered with its `rev`.
- The browser's `Drafts` keeps one save per file in flight, each draft in the file's own line endings (`restoreEol`), and never drops a draft on a refusal.
- The browser records saves as `nav` timeline events (navigator chapters, per-line authorship). A drive's pre-drive `original` is the provenance boundary.

**Handing back:**

1. Save admission closes synchronously.
2. The accepted saves drain (one failed → refused, the navigator keeps the wheel).
3. It summarises original vs. last committed content.
4. Then, in one synchronous step, it bumps the tool host's epoch (every call planned before is stale), and either gives the first waiting call its `NOT RUN` answer (the rest a short one), queues it for the next call / the turn's end, answers the question, or prompts an idle agent — and releases the hold.

**Ownership:**

- The wheel's owner is a server-issued lease (`/ws?lease=`), held by one socket at a time.
- The HTTP API is its own principal.
- A grace timer hands the wheel back for a socket that's gone, re-checked after the saves drain.

## Design boards

See [Design boards](design-boards.md) for the user's view.

- **The store:** `server/boards.ts` keeps them per workspace folder — one JSON record per board under the config dir, written atomically. Writes are conditional: a note changed meanwhile conflicts; a sketch merges per element, the last write winning.
- **Notes reuse the code path.** The text tools resolve `board:<name>` to a Notes board instead of a file (`ToolHost.textTarget`), so pacing, cards, marks and rewind are the code path's.
- **Sketches:** a sketch's content is its `.excalidraw` JSON.
  - `shared/sketch.ts` builds elements (stable ids).
  - `shared/sketchDraw.ts` plans drawing as steps (primitives, the wireframe kit, Mermaid's converted elements; arrows after their ends), describes a scene, and diffs two by element id.
- **Drawing** goes through `beginEdit` (card, narration, countdown), then `editor_scene` / `editor_label` frames, gated like typing. The timeline records them (`scene` snapshots, `label` patches), so rewinding rebuilds a sketch at any moment.
- **Browser-only work** — Mermaid to Excalidraw elements, a scene to PNG or SVG — the server asks a page for (`board_render`, the first answer wins, with a timeout).
- The Copilot adapter returns `read_board`'s PNG as `binaryResultsForLlm`.

## Source map

| Path | What's there |
| --- | --- |
| `src/server/core` | Pacing, the gate, edits, paths, the router. |
| `src/server/tools` | ToolHost, the command guard, snapshots, speech and the shell. |
| `src/server/agent` | The LLM API loop and protocols (`apiAgent`, `llmApi`); the Copilot, Claude, OpenAI and fake drivers; the shared prompt, tool specs, read tools, gating and turns; and the agent choice (`agentSettings`, `detect`, `service`). |
| `src/server/{hub,room,session,sessionStore,app,main}.ts` | The hub, rooms, sessions, their store, the app and the entry point. |
| `src/server/workspaces.ts` | The folder browser, New folder, git worktrees. |
| `src/server/boards.ts` | The design boards' store. |
| `src/shared` | The protocol; boards (`boards.ts`: names, paths, exports); sketches (`sketch.ts`: the scene model and merge; `sketchDraw.ts`: drawing plans, the wireframe kit, read-as-text, scene changes); the agent / provider catalogue (`agents.ts`); session summaries (`sessions.ts`); the timeline (chapters, cards, playback speeds); minimal edit scripts (`editScript.ts`); change hunks (`changes.ts`); the navigator context, CRLF offsets and sentences. |
| `src/client` | The player; the editor and its change marks (`changeMarks.ts`); voice and voices (`tts.ts`, `voices.ts`); view helpers (header, chapters, Changes pane, thinking card, keys); icons; the Agent step (`agentSetup.ts`, `agentView.ts`); the sessions home (`sessionsHome.ts`, `sessionsView.ts`); boards (`notesMarkdown.ts`, `notesPreview.ts`, `sketchView.ts` and the lazily loaded `sketchIsland.ts`); and `main.ts`. |
