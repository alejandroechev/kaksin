# Kaksin

**Pair programming where the AI drives — out loud — and you navigate.**

🌐 **Website:** https://alejandroechev.github.io/kaksin/

*Kaksin is Finnish for "the two of us together".*

▶️ **[Watch the demo on YouTube](https://www.youtube.com/watch?v=JFeoITHNcCQ)** — *Kaksin Demo: AI Pair Programming at Human Speed*

[![An edit's chapter card and its narration, before it types — click to watch the demo](docs/screenshots/02-typing-with-subtitles.png)](https://www.youtube.com/watch?v=JFeoITHNcCQ)

## What is Kaksin?

An AI model sits at the keyboard of a shared editor and types code **at human pace**, explaining out loud what it's doing and why.
You watch, listen, rewind, and steer from one ask box — or take the wheel and type yourself.
It runs in your browser, on your machine, with the model of your choice.

## Highlights

- 🗣️ **Typed at human pace, explained aloud** — the explanation is spoken before anything is typed, and only what changes is typed. [More](docs/guide.md#each-edit-is-a-chapter)
- 📑 **Every edit is a chapter** — a card announces it, and change marks (gutter bars, deletion markers, an inline diff) show what it changed, live. [More](docs/guide.md#the-agents-changes-always-visible)
- ⏯️ **A player for the live driver** — pause, rewind to the start of an edit, change the speed; while you look back, the driver waits. [More](docs/guide.md#the-player)
- 💬 **The ask box is the control** — your first keystroke pauses the driver; Enter interrupts it with your question and resumes. [More](docs/guide.md#the-ask-box)
- 🚗 **Take the wheel** — edit the code yourself while the agent waits, then hand back with a note and it carries on from your changes. [More](docs/take-the-wheel.md)
- 🎨 **Design boards** — Markdown **Notes** (with Mermaid) and Excalidraw **Sketch** boards that you and the agent both draw on. [More](docs/design-boards.md)
- 📂 **A file explorer** — browse and search the workspace, with recent files on top. [More](docs/guide.md#the-file-explorer)
- 🔌 **Many agent backends** — an LLM API key or a local model, or the GitHub Copilot, Claude Agent and OpenAI Agents SDKs. [More](docs/agents.md)
- 💾 **Sessions you can resume** — several at once, each on its own page, kept across restarts. [More](docs/sessions.md)
- ⌨️ **Keyboard-only use** — every action has a shortcut, and you can rebind them. [More](docs/guide.md#keyboard-shortcuts)
- 🔍 **Its own tools in the open** — commands, web, MCP, sub-agents and the shell start only at live and are steps you can rewind. [More](docs/guide.md#the-backends-own-tools)

## Screenshots

| Chapters on the timeline, and the Changes pane | The inline diff |
| --- | --- |
| ![Chapters and the Changes pane](docs/screenshots/15-chapters-changes.png) | ![Inline diff](docs/screenshots/14-inline-diff.png) |
| **Taking the wheel: you drive, the agent waits** | **A Sketch board: the wireframe kit** |
| ![Driving](docs/screenshots/21-driving.png) | ![Sketch wireframe](docs/screenshots/30-sketch-wireframe.png) |
| **A Notes board: Markdown and its live preview** | **Sessions home** |
| ![Notes board](docs/screenshots/29-notes-board.png) | ![Sessions home](docs/screenshots/10-sessions-home.png) |

More screenshots are in the [user guide](docs/guide.md).

## Requirements

- **Node 22+**
- **One way to reach a model** (or none, for the scripted demo) — see [Choose your agent](#choose-your-agent).
- **Google Chrome** for the best voices. Any browser works; one without speech synthesis shows subtitles only. See [Voices](docs/guide.md#voices).

Kaksin has no speech input of its own: you type, or use your system's dictation (or any dictation tool) to type into the ask box.

## Quick start

```bash
npm install
npm start          # builds the UI, serves http://localhost:4317 and opens it in your browser
```

1. **Coming back?** The first screen is the **sessions home**: **Resume** a session, or press **New session**.
2. **The first time, there's usually nothing to pick.** Kaksin detects what already works on this machine and shows it as **Detected**. If nothing is ready, the **scripted demo** is selected so you can try Kaksin right away.
3. Type **what to build**. Optionally [choose the workspace](docs/sessions.md#choosing-the-workspace) and a model. Change nothing and it's a new `~/KaksinWorkspace/<timestamp>`.
4. Press **Start pairing**. The driver greets you, then works in small steps: it types, explains, runs commands, and asks you at decision points.

Useful environment variables:

| Variable | Meaning |
| --- | --- |
| `KAKSIN_PORT` | The port (default 4317) |
| `KAKSIN_NO_OPEN=1` | Don't open a browser |
| `KAKSIN_WORKSPACE_ROOT` | The parent folder for new workspaces |
| `KAKSIN_MAX_RUNNING` | How many sessions may have a live driver at once (default 4) |
| `KAKSIN_AGENT`, `KAKSIN_PROVIDER`, `KAKSIN_MODEL`, `KAKSIN_BASE_URL`, … | The [agent variables](docs/agents.md#environment-variables) |

## Choose your agent

![The Agent step on first run](docs/screenshots/09-agent-step.png)

Pick **LLM API** (just an API key or a local model), an **Agent SDK**, or the scripted demo. Every option gets the same system prompt, the same Kaksin tools and the same [safety rules](docs/safety.md).

| Backend | What you need | Notes |
| --- | --- | --- |
| [LLM API](docs/agents.md#llm-api) | A key from Anthropic, OpenAI, Google Gemini, OpenRouter, Groq or Azure OpenAI — or Ollama / LM Studio running locally | Simplest: no SDK, Kaksin runs the agent loop itself |
| [GitHub Copilot](docs/agents.md#github-copilot) | A Copilot subscription and the Copilot CLI logged in | No key; many models through one login |
| [Claude Agent SDK](docs/agents.md#claude-agent-sdk) | An Anthropic key, or Claude on Amazon Bedrock or Google Vertex AI | Claude Code's runtime and tools |
| [OpenAI Agents SDK](docs/agents.md#openai-agents-sdk) | An OpenAI key, an Azure OpenAI deployment, or an OpenAI-compatible server | GPT models, Azure, local or third-party models |
| Scripted demo | Nothing | Tries the UI; always builds the same FizzBuzz |

Headless example:

```bash
KAKSIN_AGENT=api KAKSIN_PROVIDER=ollama KAKSIN_MODEL=qwen2.5-coder:14b npm start
```

Your choice is saved in `~/.kaksin/config.json`; keys are saved only if you ask, and never sent to the browser. Full setup for each backend: **[docs/agents.md](docs/agents.md)**.

## Documentation

- [User guide](docs/guide.md) — chapters, change marks, the ask box, the player, panes, voices, settings and keyboard shortcuts.
- [Take the wheel](docs/take-the-wheel.md) — editing the code yourself while the agent waits, and handing back.
- [Design boards](docs/design-boards.md) — Notes and Sketch boards, and the agent's drawing tools.
- [Choose your agent](docs/agents.md) — every backend's setup, environment variables, where keys are stored, and caveats.
- [Sessions](docs/sessions.md) — the sessions home, running several at once, resuming, and choosing the workspace.
- [Safety](docs/safety.md) — the command guard, `show_file` and `delete_file`, the rewind hold, and local-only access.
- [Limitations](docs/limitations.md) — known gaps and trade-offs.
- [Architecture](docs/architecture.md) — the system diagram and how the pieces fit.
- [Development](docs/development.md) — commands, tests, smoke runs, and notes on the Copilot SDK.

## Safety

- **Source is typed, never scripted.** A command guard refuses file-writing commands (`rm`, `mv`, `sed -i`, `>` …) without running them; every file a command changes still shows up as a step.
- **Rewinding or taking the wheel holds the driver.** Nothing starts, runs, returns or is written until you're back at live.
- **Only this page drives Kaksin.** It listens on `127.0.0.1`, needs a local token, and refuses other origins.
- **It isn't a sandbox.** Commands run on your machine, with a time limit; you hear each one first and can interrupt.

Details: [docs/safety.md](docs/safety.md).

## Limitations

- **Voice quality depends on the browser** — Chrome is best; Safari hides macOS's Premium voices.
- **The timeline lives in memory** — a reload or a resumed session starts it empty; earlier history is in Chat.
- **Small or local models may not follow the driver rules** — whole files at once, no narration, no tool calls.

All of them: [docs/limitations.md](docs/limitations.md).

## Development

```bash
npm run dev          # server with reload (:4317) + Vite dev server with HMR (:5173)
npm run typecheck    # tsc --noEmit over the server, client, scripts and tests
npm test             # Vitest unit tests
npm run e2e          # Playwright E2E (run `npx playwright install chromium` once)
npm run smoke:real   # an end-to-end run against the real Copilot SDK
```

More commands, the test inventory and notes on the Copilot SDK: [docs/development.md](docs/development.md).

The same experience is also available as a tile in Workstreams.

## License

[MIT](LICENSE)
