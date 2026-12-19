# Kaksin

**Pair programming where the AI drives — out loud — and you navigate.**

🌐 **Website:** https://alejandroechev.github.io/kaksin/

*Kaksin is Finnish for "the two of us together". Formerly **Pairspective**, and before that **PairPilot**. Your `~/.pairspective` (or `~/.pairpilot`) settings, config and stored sessions are copied to `~/.kaksin` on the first start, and the old `PAIRSPECTIVE_*` / `PAIRPILOT_*` environment variables and `x-pairspective-token` / `x-pairpilot-token` headers still work.*

Kaksin's driver is an AI model at the keyboard, reached one of two ways: the **LLM API** mode talks to a provider's API directly — **just an API key** (Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, Azure OpenAI) **or a local model** (Ollama, LM Studio), no SDK — or an **Agent SDK** drives: **GitHub Copilot** (via the [Copilot SDK](https://www.npmjs.com/package/@github/copilot-sdk)), **Claude** (via the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk), on the Anthropic API, Amazon Bedrock or Google Vertex AI) or **any OpenAI model** (via the [OpenAI Agents SDK](https://www.npmjs.com/package/@openai/agents), on OpenAI, Azure OpenAI or an OpenAI-compatible server such as Ollama, LM Studio or OpenRouter). You pick it on the start screen; see [Choose your agent](#choose-your-agent). It types code into a shared editor **at human pace** — character by character — while **explaining out loud** what it's doing and why. Every edit is a **chapter**: a card announces it ("Edit 3 of 7 · fizzbuzz.js · lines 4–5 · Handle 15 first"), the editor glides to the lines it will change, the explanation is spoken **before** anything is typed, and then only what actually changes is typed. Its words appear in a **card in the middle of the editor**, and the editor keeps **marking what the driver changed** (gutter bars, deletion markers, an inline diff) — live, as it types. It runs your project's tooling itself (installs, builds, formatters, tests), moves files with `git mv` and deletes them with `delete_file` — every file it touches is a step you can rewind — and on Copilot and Claude it can also search the web, call MCP tools and sub-agents, and use its own shell, mirrored in a terminal you watch. You watch, listen, and steer from one **ask box**: the first keystroke pauses the driver (your OS's dictation, typing into the box, works the same), Enter interrupts it with your question and resumes. A **video-player bar** with a chapter timeline lets you pause, change the speed, go back to the start of an edit and replay it — and while you look back, **the driver waits**. A **Changes** pane lists every edit in order (or by file). Select code to attach it to your next message. And when it's quicker to just do it yourself, **take the wheel**: you edit the code directly while the agent waits, then hand back with a note and it carries on from your changes. For the design talk around the code there are **design boards**: **Notes** (Markdown with a live preview, Mermaid diagrams included) and **Sketch** boards (an Excalidraw canvas) that you and the agent both work on — it types plans and draws diagrams and UI wireframes element by element, at the same human pace, on the same rewindable timeline; see [Design boards](#design-boards).

![An edit's chapter card and its narration, before it types](docs/screenshots/02-typing-with-subtitles.png)

| Chapters on the timeline, and the Changes pane | Change marks: a removed block on hover |
| --- | --- |
| ![Chapters and the Changes pane](docs/screenshots/15-chapters-changes.png) | ![Change marks](docs/screenshots/13-change-marks.png) |
| **The inline diff** | **The next edit is in another file** |
| ![Inline diff](docs/screenshots/14-inline-diff.png) | ![File switch](docs/screenshots/12-file-switch.png) |
| **Thinking** | **The ask box: chips above, 3–8 lines** |
| ![Thinking](docs/screenshots/16-thinking.png) | ![Ask box](docs/screenshots/17-ask-box.png) |
| **Rewound into an edit** | **Selection chips** |
| ![Rewound](docs/screenshots/03-rewound-timeline.png) | ![Selection chips](docs/screenshots/04-selection-chips.png) |
| **Tools pane (terminal + tool calls)** | **Settings pane** |
| ![Tools pane](docs/screenshots/06-pane-tools.png) | ![Settings pane](docs/screenshots/07-pane-settings.png) |
| **Taking the wheel: you drive, the agent waits** | **The agent needs your input** |
| ![Driving](docs/screenshots/21-driving.png) | ![Needs your input](docs/screenshots/22-long-question.png) |
| **Keyboard shortcuts, rebindable** | **Away from 1×: Back to 1×, voice off** |
| ![Shortcuts pane](docs/screenshots/23-shortcuts.png) | ![Speed](docs/screenshots/24-speed.png) |
| **The voice lab** | **Sessions home** |
| ![Voice lab](docs/screenshots/18-voice-lab.png) | ![Sessions home](docs/screenshots/10-sessions-home.png) |
| **A Notes board: Markdown and its live preview** | **A Sketch board: the wireframe kit** |
| ![Notes board](docs/screenshots/29-notes-board.png) | ![Sketch wireframe](docs/screenshots/30-sketch-wireframe.png) |
| **A Mermaid flow drawn element by element** | **show_board: pointing at elements** |
| ![Sketch flow](docs/screenshots/31-sketch-flow.png) | ![show_board](docs/screenshots/32-show-board.png) |

## Requirements

- **Node 22+**
- **One way to reach a model** (or none, for the scripted demo) — any of:
  - **LLM API (simplest):** an API key from Anthropic, OpenAI, Google Gemini, OpenRouter, Groq or Azure OpenAI — or Ollama / LM Studio running locally, no key at all.
  - **GitHub Copilot:** the Copilot CLI logged in on this machine, with a Copilot subscription.
  - **Claude Agent SDK:** an Anthropic API key, or Claude on Amazon Bedrock or Google Vertex AI.
  - **OpenAI Agents SDK:** an OpenAI API key, an Azure OpenAI deployment, or an OpenAI-compatible server (Ollama, LM Studio, OpenRouter, Groq, vLLM…).

  See [Choose your agent](#choose-your-agent) for the setup of each.
- **Google Chrome** for the best voices (the driver speaks through the browser's speech synthesis). Any browser works; one without speech synthesis shows a banner and you get subtitles only. On macOS, Chrome offers the Premium and Enhanced system voices, which Safari hides (see [Voices](#voices)). Kaksin has no speech input of its own: you type, or use your system's dictation (or any dictation tool) to type into the ask box.

## Quick start

```bash
npm install
npm start          # builds the UI, serves http://localhost:4317 and opens it in your browser
```

0. **Coming back?** The first screen is the **sessions home**: your recent sessions with their status — **Resume** one, or press **New session** (see [Sessions](#sessions)).
1. **The first time, there's usually nothing to pick.** Kaksin detects what already works on this machine — a Copilot login, then the Claude Agent SDK, then an API key or a running Ollama / LM Studio for the LLM API mode — and uses it: the start screen shows it as **Detected**, with **Change** next to it. Only when nothing is ready does it open the **Agent** step (with the **scripted demo** selected, so you can try Kaksin right away); see [Choose your agent](#choose-your-agent).
2. Type **what to build**. Optionally [choose the workspace](#choosing-the-workspace) — a folder (Browse…, Recent, or a New folder… that can be a git repository) or a **new git worktree** of a repository — and a model. Change nothing and it's a new `~/KaksinWorkspace/<timestamp>`.
3. Press **Start pairing**. The driver greets you, then works in small steps: it types, explains, runs commands, and asks you at decision points.

Environment variables: `KAKSIN_PORT` (default 4317), `KAKSIN_NO_OPEN=1` (don't open a browser), `KAKSIN_WORKSPACE_ROOT` (the parent folder for new workspaces), `KAKSIN_MAX_RUNNING` (how many sessions may have a live driver at once, default 4), and the [agent variables](#environment-variables) (`KAKSIN_AGENT`, `KAKSIN_PROVIDER`, `KAKSIN_MODEL`, `KAKSIN_BASE_URL`, …).

## Choose your agent

![The Agent step on first run](docs/screenshots/09-agent-step.png)

The first choice is plain: **LLM API** (just an API key or a local model) or **Agent SDK** (GitHub Copilot, Claude Agent SDK, OpenAI Agents SDK) — or the scripted demo. Every option gets the **same** system prompt, the same Kaksin tools (`say`, `type_code`, `replace_code`, `delete_file`, `show_file`, `run_command`, `ask_navigator`, and the [design-board tools](#design-boards): `draw_on_board`, `create_board`, `list_boards`, `read_board`, `show_board`, `update_board_elements`, `delete_board_elements`, `export_board`), the same read-only file tools, and the same [safety rules](#safety) — reads gated at live, nothing happening while you're rewound. The Copilot and Claude backends also get [their own tools](#the-backends-own-tools), routed through Kaksin.

#### Which should I pick?

| If you have… | Pick | Why |
| --- | --- | --- |
| An API key (Anthropic, OpenAI, Gemini, OpenRouter, Groq, Azure) | **LLM API** | Simplest: paste the key, press Start. No SDK, no extra runtime; Kaksin runs the agent loop itself. |
| Ollama or LM Studio running | **LLM API** → Ollama / LM Studio | Free and private; detected automatically. Quality depends on the model (see [caveats](#backend-differences-and-caveats)). |
| A GitHub Copilot subscription | **Agent SDK** → GitHub Copilot | No key: uses your Copilot CLI login; many models through one subscription. |
| Claude on Bedrock or Vertex, or you want the vendor's own agent runtime | **Agent SDK** → Claude Agent SDK / OpenAI Agents SDK | The vendor's agent loop and conventions (Claude Code's `Read`/`Glob`/`Grep`, the Agents SDK's tool runner). |
| Nothing yet | Scripted demo | Try the whole UI; set a real model up later. |

| Mode | Providers | Good for |
| --- | --- | --- |
| [LLM API](#llm-api) | Anthropic · OpenAI · Google Gemini · Ollama · LM Studio · OpenRouter · Groq · Azure OpenAI · any OpenAI-compatible server | The easiest start: any key or a local model, no SDK |
| Agent SDK: [GitHub Copilot](#github-copilot) | your Copilot subscription | Zero setup if the Copilot CLI is logged in; many models (Claude, GPT, Gemini) through one login |
| Agent SDK: [Claude Agent SDK](#claude-agent-sdk) | Anthropic API · Amazon Bedrock · Google Vertex AI (· any Anthropic-compatible base URL) | Claude models, billed to your Anthropic / AWS / Google Cloud account |
| Agent SDK: [OpenAI Agents SDK](#openai-agents-sdk) | OpenAI · Azure OpenAI · OpenAI-compatible base URL (Ollama, LM Studio, OpenRouter, Groq, vLLM…) | GPT models, Azure deployments, and local or third-party models |
| Scripted demo | built in | Trying the UI with no model and no account (it always builds the same FizzBuzz) |

### The first run

The first time you open Kaksin (no saved choice and no `KAKSIN_AGENT`), it **detects what's ready** (below). If something is, the start screen shows it as **Detected** and goes straight to the task: the step stays closed, and **Change** opens it. If nothing is, the start screen opens the **Agent** step:

1. **How should Kaksin reach a model?** — **LLM API** (just an API key or a local model), **Agent SDK** (then GitHub Copilot, Claude Agent SDK or OpenAI Agents SDK), or **Scripted demo**. Each shows a **Ready** / **Not ready** badge.
2. **Provider** — LLM API presets (Anthropic, OpenAI, Gemini, Ollama, LM Studio, OpenRouter, Groq, Azure, other OpenAI-compatible) carry their base URL and a recommended model, so you only paste a key. Each card says what was detected; the selected one, when it isn't ready, gives a one-line fix, and, when it isn't ready, a one-line fix ("Set `OPENAI_API_KEY`, or paste a key from platform.openai.com → API keys").
3. **Credentials / endpoint** — only the fields that provider needs (API key, base URL, Azure endpoint and API version, AWS region, Google Cloud project and region). Values from the environment are filled in; a key from the environment shows only masked (`••••3f9a (from ANTHROPIC_API_KEY)`).
4. **Model** — **Test connection** lists the provider's models (pick one, or type any id); a failure shows the provider's own error text (`401 Incorrect API key provided`, `Connection error`…).

Kaksin **detects what's ready and picks the best option**, in this order: a Copilot CLI login that already works → the **Claude Agent SDK** (`ANTHROPIC_API_KEY`, or Bedrock / Vertex credentials) → an API key in the environment (`OPENAI_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `AZURE_OPENAI_*`), used through the LLM API mode → a running **Ollama** (`:11434`) or **LM Studio** (`:1234`) → any other ready option. So a new user with only `OPENAI_API_KEY`, or only Ollama, just types the task and presses **Start pairing**. Detection starts when the server starts and is cached for the run (Copilot's check can take a few seconds; until it answers the start screen shows **Detecting…**, and Start waits for it). If nothing is ready, the scripted demo is selected so Start works anyway, and the step stays open on later runs until you choose a real model. **Detect again** re-checks after you set something up; **Setup guide** links to the matching section below.

**Use this agent** (or **Start pairing** on the first run) saves the choice in `~/.kaksin/config.json`. It applies to the **next session**; change it any time from the start screen (**Change**) or the **Settings** pane (**Driver**).

### LLM API

Kaksin's own agent loop, over each provider's HTTP API with plain `fetch` — no SDK, no extra runtime. It sends the conversation and the tool schemas, runs the model's tool calls **one at a time** through the same ToolHost as every backend (pacing, interruptions, the rewind hold), sends the results back, and repeats until the model stops calling tools. Three protocols cover every provider: the **Anthropic Messages API**, **OpenAI Chat Completions** (OpenAI, Azure and every OpenAI-compatible server) and the **Google Gemini API**. Test connection lists the provider's models; the default is the first recommended model the provider lists.

| Provider | Setup | Env vars | Recommended model |
| --- | --- | --- | --- |
| **Anthropic** | Key from [console.anthropic.com](https://console.anthropic.com/) → API keys | `ANTHROPIC_API_KEY` (`ANTHROPIC_BASE_URL` for a gateway) | `claude-sonnet-5-5` |
| **OpenAI** | Key from [platform.openai.com](https://platform.openai.com/) → API keys | `OPENAI_API_KEY` (`OPENAI_BASE_URL`) | `gpt-5.5` |
| **Google Gemini** | Free key from [aistudio.google.com](https://aistudio.google.com/) → Get API key | `GEMINI_API_KEY` or `GOOGLE_API_KEY` | `gemini-3-pro-preview` (else `gemini-2.5-pro`) |
| **Ollama** (local) | Install [Ollama](https://ollama.com), `ollama pull qwen2.5-coder:14b` (any model with tool calling), keep it running. Detected automatically; no key. | — | whatever is pulled (prefers `qwen3-coder`, `qwen2.5-coder`) |
| **LM Studio** (local) | Load a model with tool calling, then Developer → **Start server**. Detected automatically; no key. | — | whatever is loaded |
| **OpenRouter** | Key from [openrouter.ai](https://openrouter.ai/) → Keys; one key, hundreds of models | `OPENROUTER_API_KEY` | `anthropic/claude-sonnet-4.5` |
| **Groq** | Key from [console.groq.com](https://console.groq.com/) → API Keys | `GROQ_API_KEY` | `openai/gpt-oss-120b` |
| **Azure OpenAI** | Endpoint + key from the portal (Keys and Endpoint); the **model is your deployment name**; API version defaults to `2024-10-21` | `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `OPENAI_API_VERSION` | your deployment |
| **Other OpenAI-compatible** | Base URL (+ key if needed) of Together, vLLM, LiteLLM, a proxy… | `KAKSIN_BASE_URL`, `KAKSIN_API_KEY` | the first listed |

Headless examples:

```bash
KAKSIN_AGENT=api KAKSIN_PROVIDER=gemini GEMINI_API_KEY=… npm start
KAKSIN_AGENT=api KAKSIN_PROVIDER=ollama KAKSIN_MODEL=qwen2.5-coder:14b npm start
KAKSIN_AGENT=api KAKSIN_PROVIDER=openrouter KAKSIN_MODEL=openai/gpt-5 OPENROUTER_API_KEY=… npm start
KAKSIN_AGENT=api KAKSIN_PROVIDER=compatible KAKSIN_BASE_URL=http://gpu-box:8000/v1 KAKSIN_MODEL=qwen3-coder npm start
```

- **Errors** show the provider's own message (`Google Gemini API 400: API key not valid…`, `Ollama 404: model 'x' not found`, `Connection error: could not reach http://localhost:11434/v1`). `429` and `5xx` answers are retried twice with backoff (honouring `Retry-After`).
- **Timeouts:** none on Kaksin's side while a tool waits for you (paused, rewound, answering); each model request may take up to 10 minutes (local models can be slow).
- **Interrupting:** Enter mid-edit returns `INTERRUPTED` (with your words and the partial edit) to the model as usual; Stop aborts the in-flight request, answers any pending tool calls `ABORTED`, and the conversation continues with your next message.
- **Ollama's context window** defaults to a few thousand tokens, too small for the instructions, tools and a growing conversation: start it with `OLLAMA_CONTEXT_LENGTH=32768 ollama serve` (or set `num_ctx` in a Modelfile).

### GitHub Copilot

- **Prerequisites:** a GitHub Copilot subscription and the [Copilot CLI](https://docs.github.com/copilot/how-tos/set-up/install-copilot-cli) installed.
- **Setup:** run `copilot`, then `/login`, once. Kaksin uses the SDK's bundled runtime with that login: no key to paste.
- **Model:** any model your plan offers; the default is `claude-opus-5.5` if available, otherwise the first one listed.
- **Headless:** `KAKSIN_AGENT=copilot KAKSIN_MODEL=gpt-5.5 npm start`.
- If the badge says *Not ready*, the detail shows the runtime's error (not logged in, no subscription…). `COPILOT_CLI_PATH` is ignored (see [the SDK notes](#notes-on-the-copilot-sdk-pinned-to-1034)).

### Claude Agent SDK

Kaksin runs the [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview), which ships its own **Claude Code runtime** (a platform-specific binary installed by `npm install`, run as a child process). Your own Claude Code settings, `CLAUDE.md` files, MCP servers and skills are **not** loaded.

- **Anthropic API**
  1. Create a key at [console.anthropic.com](https://console.anthropic.com/) → **API keys** (needs a funded account).
  2. Paste it in the Agent step, or `export ANTHROPIC_API_KEY=sk-ant-…` before `npm start`.
  3. **Test connection** lists your models (e.g. `claude-sonnet-5-5`).
  - **Custom base URL:** the optional **Base URL** field (or `ANTHROPIC_BASE_URL`) points the Anthropic provider at an LLM gateway or proxy that speaks the Anthropic Messages API.
  - Headless: `KAKSIN_AGENT=claude KAKSIN_PROVIDER=anthropic ANTHROPIC_API_KEY=sk-ant-… npm start`
- **Amazon Bedrock**
  1. Enable the Claude models in the Bedrock console for your account and region.
  2. Configure AWS credentials as you would for the AWS CLI: `aws configure`, `aws sso login --profile …` with `AWS_PROFILE`, `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`, or a Bedrock API key in `AWS_BEARER_TOKEN_BEDROCK`.
  3. Set the region in the Agent step or `AWS_REGION=us-east-1`.
  - Models: the aliases `sonnet`, `opus`, `haiku`, or a Bedrock model / inference-profile id. Bedrock models aren't listed by Test connection; credentials are checked when the session starts.
  - Headless: `KAKSIN_AGENT=claude KAKSIN_PROVIDER=bedrock AWS_REGION=us-east-1 AWS_PROFILE=dev npm start` (`CLAUDE_CODE_USE_BEDROCK=1` also selects Bedrock).
- **Google Vertex AI**
  1. Enable the Claude models in Vertex AI Model Garden for your project.
  2. `gcloud auth application-default login` (or set `GOOGLE_APPLICATION_CREDENTIALS` to a service-account file).
  3. Set the project and region in the Agent step, or `ANTHROPIC_VERTEX_PROJECT_ID=my-project CLOUD_ML_REGION=us-east5` (or `global`).
  - Models: `sonnet`, `opus`, `haiku` or a Vertex model id; not listed by Test connection.
  - Headless: `KAKSIN_AGENT=claude KAKSIN_PROVIDER=vertex ANTHROPIC_VERTEX_PROJECT_ID=my-project CLOUD_ML_REGION=us-east5 npm start` (`CLAUDE_CODE_USE_VERTEX=1` also selects Vertex).

### OpenAI Agents SDK

Kaksin runs the [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) in-process. It has no file tools of its own, so Kaksin gives it read-only `view`, `glob` and `grep` confined to the workspace (gated like the other backends' reads). Tracing is turned off, so conversations aren't uploaded to OpenAI's trace viewer.

- **OpenAI**
  1. Create a key at [platform.openai.com](https://platform.openai.com/) → **API keys**.
  2. Paste it, or `export OPENAI_API_KEY=sk-…`. Uses the **Responses API**; the optional **Base URL** (`OPENAI_BASE_URL`) points it at a proxy.
  3. Test connection lists the chat models; without a choice Kaksin prefers `gpt-5.5`, then `gpt-5`, when listed.
  - Headless: `KAKSIN_AGENT=openai KAKSIN_PROVIDER=openai KAKSIN_MODEL=gpt-5.5 OPENAI_API_KEY=sk-… npm start`
- **Azure OpenAI**
  1. In the Azure portal, deploy a model in your Azure OpenAI (or AI Foundry) resource.
  2. From **Keys and Endpoint**, enter the **endpoint** (`https://my-resource.openai.azure.com`) and **key** — or set `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_API_KEY`.
  3. **Model = your deployment name.** The **API version** defaults to `2024-10-21` (`OPENAI_API_VERSION` overrides it). Test connection checks the endpoint and key; Azure doesn't list deployments. Uses Chat Completions.
  - Headless: `KAKSIN_AGENT=openai KAKSIN_PROVIDER=azure KAKSIN_MODEL=my-gpt-deployment AZURE_OPENAI_ENDPOINT=https://my-resource.openai.azure.com AZURE_OPENAI_API_KEY=… npm start`
- **OpenAI-compatible base URL** (Chat Completions with tool calling)
  - **Ollama:** `ollama pull qwen2.5-coder:14b` (or another model with tool support), keep `ollama serve` running; base URL `http://localhost:11434/v1`, no key. Detected automatically.
  - **LM Studio:** load a model with tool support and start the local server; base URL `http://localhost:1234/v1`, no key. Detected automatically.
  - **OpenRouter:** base URL `https://openrouter.ai/api/v1`, key from openrouter.ai → Keys, model like `anthropic/claude-sonnet-5.5` or `openai/gpt-5.5`.
  - **Groq, Together, vLLM, LiteLLM…:** their OpenAI-compatible base URL, key and model id.
  - Headless: `KAKSIN_AGENT=openai KAKSIN_PROVIDER=compatible KAKSIN_BASE_URL=http://localhost:11434/v1 KAKSIN_MODEL=qwen2.5-coder:14b npm start` (a key goes in `KAKSIN_API_KEY`).

### Environment variables

| Variable | Meaning |
| --- | --- |
| `KAKSIN_AGENT` | `api` (the LLM API mode), `copilot`, `claude`, `openai` or `fake` (the scripted demo). Overrides the saved choice for this run and skips the first-run step. |
| `KAKSIN_PROVIDER` | With `api`: `anthropic`, `openai`, `gemini`, `ollama`, `lmstudio`, `openrouter`, `groq`, `azure` or `compatible` (default: the first whose key is set, else `ollama`). With an SDK: `github`, `anthropic`, `bedrock`, `vertex`, `openai`, `azure` or `compatible`. |
| `KAKSIN_MODEL` | The model (Azure: the deployment name). |
| `KAKSIN_BASE_URL` | Base URL for the selected provider (any but Azure, Bedrock, Vertex and Copilot), for this run (not saved). |
| `KAKSIN_API_KEY` | Key for the `compatible` provider. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | Anthropic API. |
| `AWS_REGION` / `AWS_PROFILE` / `AWS_*`, `CLAUDE_CODE_USE_BEDROCK=1` | Amazon Bedrock. |
| `ANTHROPIC_VERTEX_PROJECT_ID`, `CLOUD_ML_REGION`, `CLAUDE_CODE_USE_VERTEX=1` | Google Vertex AI. |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | OpenAI. |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | Google Gemini (LLM API). |
| `OPENROUTER_API_KEY`, `GROQ_API_KEY` | OpenRouter, Groq (LLM API). |
| `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `OPENAI_API_VERSION` | Azure OpenAI. |
| `KAKSIN_CONFIG_DIR` | Where the config, settings, stored sessions and boards live (default `~/.kaksin`). One Kaksin server per settings folder: see below. |
| `KAKSIN_MAX_RUNNING` | How many sessions may have a live driver at once (default 4). |
| `KAKSIN_DETECT_LOCAL=0`, `KAKSIN_SKIP_COPILOT_DETECT=1` | Don't probe for Ollama / LM Studio, or for a Copilot login. |

**One Kaksin server per settings folder.** At startup Kaksin takes `<settings folder>/kaksin.pid` (its pid; removed when it stops, also on Ctrl+C or SIGTERM). A second Kaksin on the same folder refuses to start: *"Another Kaksin is already running with this settings folder (pid N). Stop it or set KAKSIN_CONFIG_DIR."* To run two at once, give each its own `KAKSIN_CONFIG_DIR` (and port). A `kaksin.pid` left by a Kaksin that crashed (its pid no longer running) is taken over.

Precedence: `KAKSIN_*` at startup, then what you chose in the UI (saved), then the provider's own environment variables. A key typed in this run wins over a remembered one, which wins over the environment.

### Where your choice and keys are stored

- `~/.kaksin/config.json` holds the SDK, provider, model and each provider's non-secret settings (base URL, endpoint, region…). The directory is created with mode `0700` and the file `0600` (readable only by you); a too-open existing file is tightened.
- **API keys are saved only if you tick "Remember key".** Otherwise a typed key stays in the server's memory until Kaksin stops. Keys from environment variables are never copied to the file.
- **Keys never go to the browser:** the page only ever receives a masked form (`••••` + the last 4 characters) and where it comes from; WebSocket messages, HTTP responses and the page HTML never contain one (an E2E test checks it). Keys aren't logged.
- The server listens on `127.0.0.1` only. It answers only requests for `localhost`, `127.0.0.1` or `[::1]` (another host name — a DNS-rebinding page — gets `403`; add names with `KAKSIN_ALLOWED_HOSTS`). The sessions and agent APIs and the WebSocket also need the **local token**: a random value made at each start, put in the page the server serves (only a page from this origin can read it) and printed at startup for scripts (`x-kaksin-token` header, `/ws?token=`; fix it with `KAKSIN_TOKEN`). A request from another origin is refused even with the token, and changes must be JSON.
- To forget everything, delete `~/.kaksin/config.json`.

### Backend differences and caveats

- **Tool calls can wait a long time.** A Kaksin tool call blocks while you're paused, rewound or answering a question. the Copilot SDK waits for Kaksin's tool handlers; the Claude backend sets the MCP tool and hook timeouts to 24 hours; OpenAI Agents SDK function tools have none (each model request still has the `openai` client's 10-minute timeout).
- **Interrupting** aborts the turn on every backend (Copilot `session.abort()`, Claude Code `interrupt()`, an `AbortController` on the OpenAI run and on the LLM API mode's request). The conversation **continues** into your next message: Claude keeps one Claude Code session per Kaksin session; the OpenAI backend carries the history, answering any tool call the abort cut off with `ABORTED`.
- **Built-in reads** (`view` / `glob` / `grep`, or Claude's `Read` / `Glob` / `Grep`) are approved only at live and confined to the workspace; their results are handed back only at live. Copilot's and Claude's shell, file editors, web, MCP and sub-agent tools go through Kaksin ([the backend's own tools](#the-backends-own-tools)); their other built-ins (todo lists, notebook editing, background shells) are disallowed. The OpenAI backend and the LLM API mode have only the tools Kaksin gives them.
- **Small and local models** (LLM API with Ollama / LM Studio, or any small model) may ignore the pacing rules: dump a whole file in one `type_code`, skip the spoken explanations, call tools in parallel (Kaksin serializes them) or fail to call tools at all. Larger coding models with solid tool calling work best.
- **Costs:** the LLM API mode (except local models) and the Claude and OpenAI backends bill tokens to your account; every step re-sends the conversation, so long sessions add up. Copilot uses your plan's requests.
- **Bedrock, Vertex and Azure** can't list their models in Test connection: type the alias, model id or deployment name.
- **Validation:** the Copilot backend is checked against the real service (`npm run smoke:real`). The Claude and OpenAI backends are tested with their **real SDKs**, and the LLM API mode with its real loop and HTTP client, against local fake Anthropic, OpenAI-compatible and Gemini servers — not against the live APIs.

## Sessions

![The sessions home](docs/screenshots/10-sessions-home.png)

Every pairing session is saved, and several can run at once.

- **The sessions home** is the first screen once you have sessions (`/`): each one with its title, workspace (and its worktree's branch), driver and model, a status badge — **Running**, **Waiting for you** (the driver asked something), **Idle**, or **Ended** (its driver isn't live; it comes back when you speak to it) — and its last activity. **Resume** opens it in this tab, **Open in new tab** in another, **Rename** edits the title in place (it starts as the task's first line), **End** closes a live driver (freeing a slot; it resumes later), **Delete** asks first and removes the session — never its workspace files. With more than 8 sessions, a search box filters them by title, folder, driver or model. **New session** leads to the start screen and the Agent step.
- **Each session has its own page** (`/s/<id>`), so you can bookmark it, reload it, or open several in different tabs. The browser tab's title shows the session and its status (a ● when it's waiting for you). The **Sessions** menu in the file header lists your other sessions with their status, plus **All sessions** and **New session**.
- **Several at once, isolated.** Each session has its own driver, transcript, files and player. Typing in one session's ask box, or rewinding it, holds only that session's driver; the others keep going. A session keeps running when no tab shows it (it's never held by a tab that left); open it again to catch up — Chat has everything, and the live file is shown as it is now.
- **Only the tab you're looking at speaks.** When two sessions talk at once, the focused, visible tab speaks; the others show subtitles only (and their drivers pace by reading time). Switching tabs hands the voice over.
- **At most 4 sessions have a live driver** (`KAKSIN_MAX_RUNNING`). Starting or resuming another ends the idle one with the oldest activity (it resumes when used again); if all are busy, you get a message asking you to end one on the home or wait.

**Resuming.** Open a saved session (for example after restarting Kaksin) and its **Chat transcript, files (its file in the editor, the others in Open file…) and settings** come back, with a small "Resumed — earlier history is in Chat" note; the rewind timeline starts empty (it's in memory only, as before). The driver is re-created when you next speak, and continues the same conversation:

| Driver | How it resumes |
| --- | --- |
| GitHub Copilot | The Copilot SDK resumes its session by id (`resumeSession`), with the driver rules and Kaksin's tools re-supplied. |
| Claude Agent SDK | Claude Code resumes its session by id (`resume`); Claude Code keeps sessions in its config folder (`~/.claude/projects`, or `CLAUDE_CONFIG_DIR`). |
| OpenAI Agents SDK | Kaksin stores the conversation history and passes it back. |
| LLM API | Kaksin stores the conversation (including providers' own content, such as Gemini's thought signatures) and sends it again. |
| Scripted demo | It continues with replies (the script doesn't restart). |

A tool call that was cut off (by Stop, or by quitting mid-step) is answered `ABORTED` so the conversation stays valid. If a driver can't resume — its session expired or was deleted, the stored history was too large, or the backend changed — Kaksin starts a fresh one, gives it a compact summary of the transcript and the workspace's files with your next message, and says so in Chat.

**Where they're stored.** `~/.kaksin/sessions/<id>.json` (folder `0700`, files `0600`, written atomically): title, timestamps, workspace path, driver (SDK, provider, model — never an API key), task, the transcript (last 1,000 entries), the files being worked on, status, the settings as they were (the settings themselves are [global](#settings-are-global)), the resume handle, and — if Kaksin stopped while you were at the wheel — the summary the agent hears when it resumes (a session id, or the conversation history, up to 4 MB). Unreadable files are skipped with a warning. **Privacy:** transcripts — including what you said and the code discussed — are stored locally in plain text, readable only by your user. Delete a session from the home (or delete its file) to remove it; delete `~/.kaksin/sessions` to remove them all.

### Choosing the workspace

![Browse…: the folders, git repositories marked](docs/screenshots/25-workspace-browse.png)

The start screen's **Workspace folder**:

- **Leave it empty** for a new folder under `~/KaksinWorkspace` (or `KAKSIN_WORKSPACE_ROOT`) — the quick path: open, type the task, Start.
- **Type a path** (absolute, or `~/…`), pick one of the **Recent** workspaces (the last 8, a [global setting](#settings-are-global)), or **Browse…**: the folders on this computer, starting next to the last workspace you used (else your home folder), with git repositories marked by a branch icon; go into one, **↑** up, then **Use this folder**.
- **New folder…** makes a folder where you're browsing, optionally **Initialize a git repository** (`git init`, no commit), and selects it.
- **Work in a new git worktree** (shown when the folder is a repository's top folder with at least one commit): a **new branch** (default `kaksin/<the task, slugified>`, made unique), **from** a base (default the current branch) and the **worktree folder** (default next to the repository: `<parent>/<repo>.worktrees/<branch>`), all editable. Start runs `git worktree add -b <branch> <folder> <base>` and the session works there; the sessions list and the session show the branch. An existing branch or folder, an unknown base, an invalid branch name or a repository with no commits is an error on the start screen, and nothing is left behind (a session that then can't start removes its worktree and branch).

![A new git worktree](docs/screenshots/26-workspace-worktree.png)

Paths are absolute and normalized, never inside a `.git` folder; new folder names can't contain `/`, `\` or be `..`; git runs without a shell (`execFile`) and with a timeout. The folder API (`GET /api/fs/list?path=`, `POST /api/fs/mkdir`, `GET /api/fs/worktree?path=&task=`) needs the local token and this page's origin, like the other APIs.

## How to use it

The screen shows the present, and how it got there. At the top is the **file header**, in two rows: the file, its edit and title (and the change counts), then the toggles and actions — Follow file, Follow scroll, the change marks' view and baseline, next / previous change, Open file… and Sessions; in the middle the **editor** with **subtitles**, then the **player bar** with its chapter timeline, and the **ask box**. On the right is an **icon rail** for the Changes, Files, Chat, Tools, Settings and Shortcuts panes; **Changes** is open until you close it.

### Each edit is a chapter

![An edit's chapter card, before it types](docs/screenshots/11-edit-card.png)

The driver doesn't just start typing somewhere: every edit (`type_code` or `replace_code`) is a short, recorded ritual.

1. **Card.** A chapter card slides in over the editor: `Edit 3 of 7 · fizzbuzz.js · lines 4–5`, the edit's **title** ("Handle 15 first") and what it does (`replace · +2 −1`). "Of 7" counts the edits so far.
2. **Camera.** The editor glides to the lines about to change and outlines them.
3. **Narration first.** The explanation is spoken (and subtitled) **in full before anything is typed**.
4. **Countdown.** A ring on the card counts down the **pause between edits**, then the card slides away and the typing starts.

When the next edit is in **another file**, a short interstitial says so first ("fizzbuzz.js → fizzbuzz.test.js · new file", with the reason). In **Settings**:

- **Pause between edits** (0–10 s, default 1.2 s): right after an edit, half of it lingers on the edit just made (the interstitial, when the next one is in another file), and the other half is the new card's countdown — so the tool call that just finished isn't held up. When something else came between (it spoke, ran a command, asked you), the card counts down the whole pause (an interstitial still gets half).
- **Pause between changes** (0–10 s, default 0.8 s): within one edit that changes several places (a replacement diffed into regions, a built-in edit), it lingers on each finished change, then the editor moves to the next one and starts it at once.
- **Narrate before typing** (on by default) can put the narration back during the typing.

Both pauses shrink with the player's speed (at 2× a 1.2 s pause is 0.6 s), wait while you're paused, rewound or at the wheel, and since they are recorded on the timeline like everything else, a rewind replays them.

![The file-switch interstitial](docs/screenshots/12-file-switch.png)

**Titles** come from the driver: `type_code` and `replace_code` take an optional short `title` (every backend; the system prompt asks for one). Without one, the explanation's first sentence is the title.

**Only what changes is typed.** A `replace_code` — or a `type_code` that overwrites an existing file — is diffed first (lines, then the characters inside changed lines). Unchanged lines never move: only the differences are erased and typed, from the bottom up. The saved file is byte-for-byte what the driver asked for.

### The agent's changes, always visible

![Change marks: a removed block's marker and its tooltip](docs/screenshots/13-change-marks.png)

| | |
| --- | --- |
| ![The inline diff: removed lines struck through](docs/screenshots/14-inline-diff.png) | The editor marks what the driver changed: **green** gutter bars on added lines, **amber** on modified ones, a faint tint on both, and a **red marker** where lines were removed (hover it to see them). A narrow **ruler** on the right marks every change in the file; click a tick to jump there. **Inline diff** shows the removed and replaced lines struck through in red, between the current ones (read-only); **Off** hides the marks. |

The change bar sums it up (`+3 −1 ~2 since session start`) and picks the **baseline**: *since session start* (the default), *since your last message*, or *this edit* (the one at the playhead). **Next change** / ↑ — or <kbd>Option</kbd>+<kbd>↓</kbd> / <kbd>Option</kbd>+<kbd>↑</kbd> — jump between the changes. The marks show **while the driver is still typing** — computed against the live document, at most every 200 ms (a last recompute always follows), and exactly on save — and the line under its caret gets a brighter, pulsing bar until the edit saves. They stay right while it types in the middle of a file, and when you're rewound they compare that moment's version. A reload keeps them: the server remembers each file as it was before its first edit.

### Chapters and the Changes pane

![Chapters on the timeline, and the Changes pane](docs/screenshots/15-chapters-changes.png)

![The two-row file header](docs/screenshots/19-header.png)

- **The timeline is chapters.** The player's bar is split into one segment per edit (after a lead-in), YouTube-style. Hover a segment for its card: time, `edit n`, title, file, `+/−` and a preview of the diff. Click anywhere to jump there.
- **The Changes pane** (the first rail icon, open by default) lists the edits **in time order**, like the timeline: each with its title, its file, time and `+/−`. The edit at the playhead is highlighted, with its diff. Click an edit to jump to the start of its chapter. **Group by file** (this tab's own toggle, off by default) groups them by file instead, with each file's `+/−` totals; click a file to collapse it.
- **No jump to the end of the file:** opening a file for an edit puts no caret at its end — it appears where the typing starts — so Follow scroll (and a seek to an edit) goes straight to the edit's lines.
- **One file header, no tabs**, in two rows (they wrap on a narrow window or a phone):
  - row 1: `fizzbuzz.js · edit 4 of 7 · Handle 15 first`, a ✎ while the driver is typing that file, ⚠ when an interruption left it unfinished, and the change counts;
  - row 2: the toggles and actions below.
  - **Follow file** keeps the editor on the driver's file; opening another file turns it off.
  - **Follow scroll** (on by default) keeps the driver's caret — or the next edit's outlined target — in view. You can scroll the editor by hand at any time; that doesn't turn it off — the driver's next move (an edit, the caret) scrolls back to it. Only the button turns it off: then nothing scrolls the editor for you until you turn it back on, which jumps to where the driver is. **While paused, nothing ever scrolls the editor**: not a seek (the timeline, a chapter, the Changes pane, ↺, <kbd>Option</kbd>+<kbd>←</kbd>/<kbd>→</kbd>), not a replayed frame. A file that comes into view then keeps where you left it (or starts at the top). Both toggles are this tab's own (remembered in this browser, not [global settings](#settings-are-global)).
  - **Open file…** (<kbd>⌘</kbd>+<kbd>P</kbd>, <kbd>Ctrl</kbd>+<kbd>P</kbd> elsewhere) opens the [file explorer](#the-file-explorer) with its search focused.
  - **Find in file** (<kbd>⌘</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>F</kbd> elsewhere) opens CodeMirror's find bar at the top of the editor — read-only or at the wheel: <kbd>Enter</kbd> / <kbd>Shift</kbd>+<kbd>Enter</kbd> for the next / previous match, <kbd>Esc</kbd> closes it and gives the focus back to the ask box (at the wheel, to the editor); <kbd>Esc</kbd> in the read-only editor does too.
  - **Sessions** lists your other sessions (with their status), **All sessions** and **New session**.

### The ask box is the control

![The ask box: chips above a taller text box](docs/screenshots/17-ask-box.png)

- A text box that **grows with what you type, from 3 to 8 lines**; selection chips sit on **their own row above it**, and the Send button is on its right.
- **The first keystroke pauses** the driver's typing and speech.
- **Enter** sends your words, and always resumes; **Shift+Enter** starts a new line. What your words do depends on the driver:
  - **Typing, speaking or running a command:** they interrupt it. The code typed so far is kept and saved, and the command is killed. The driver gets your words, plus exactly what was applied and how to finish. It answers you, then finishes the edit or adjusts it.
  - **Waiting on its question** (`ask_navigator`): they're the answer.
  - **Thinking:** they're queued and delivered before its next step.
  - **Idle:** they start a new turn.
- **Clearing the box** resumes without sending.
- **The ask box keeps the focus.** Clicking the editor or the player gives the focus back to it, so you can always just type.
- **Talking instead of typing:** use your system's dictation (macOS Dictation, Windows voice typing) or any dictation tool that types into the focused box. It pauses the driver just like typing does; press Enter to send.

### Take the wheel

![You at the wheel: the editor is yours, the agent waits](docs/screenshots/21-driving.png)

Sometimes it's quicker to type the change yourself. **Take the wheel** (in the header's second row, or <kbd>Option</kbd>+<kbd>H</kbd>) and you become the driver; hand back when you're done.

- **It's an agreement, never a cut.** The agent finishes the step it's on (an edit, a sentence, a command) — the banner says "Handing over after this step…" — then the wheel is yours. **Take it now** ends that step early instead, the way an interruption does: the agent gets `INTERRUPTED: the navigator took the wheel` with what was applied so far. An idle agent, or one waiting on its question, hands over at once; one still asking it hands over as soon as the question waits for its answer (Take it now cuts the question short — it isn't an answer). You take the wheel at live (a rewound tab jumps there first). The editor becomes yours only once everything the agent had under way has settled — a save, a command, a built-in read — even if its session has ended meanwhile.
- **While you drive, the agent is held** by the same gate as a rewind: its next tool call doesn't start, nothing is returned to it, nothing runs, nothing is spoken, and its built-in reads wait. It's a silent observer.
- **The editor is yours:** editable, with a coloured border and the banner "You're driving — the agent is waiting. Hand back when done." The player's controls (play, speed, ↺, next, the timeline) are off and the subtitles hidden.
  - **The file explorer** (Open file…) edits any workspace file, and its search offers **Create &lt;path&gt;** for a new one (inside the workspace only). Deleting and renaming files aren't part of it.
  - **Saving** is automatic: 500 ms after you stop typing, when you switch files and when you hand back; "Saved" shows in the banner. Saves are:
    - **confined to the workspace**, symbolic links included: a path through a linked folder, or a linked file, is refused;
    - **conditional**: a save applies only if the file is still what your last save left there. If someone changed it meanwhile, **your draft stays** and a bar asks: **Keep mine** (saved over theirs) or **Take disk** (your draft is dropped). Any other failure offers **Retry** or **Discard my change**;
    - **atomic**: a temp file in the same folder, renamed over the file; a new file is linked into place, so it never replaces one that appeared meanwhile.
  - **Line endings**: each line keeps its own (a file mixing CRLF and LF stays mixed); a line you add takes the ending of the line before it. Undo back to the file and it's byte for byte what it was.
  - **Your edits are chapters too:** one navigator chapter per file per turn at the wheel, updated as you save, in their own colour (teal) on the timeline, in the hover cards and in the Changes pane ("You"). The change marks attribute each line to whoever wrote it last: yours are teal, "Changed by you".
- **The ask box becomes the note for the agent** ("Note for the agent (sent when you hand back)…"): <kbd>Enter</kbd> is a new line there, <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Enter</kbd> hands back.
- **Hand back** (the header or the banner, <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>Enter</kbd>, or <kbd>Option</kbd>+<kbd>H</kbd>): editing freezes, every edit is saved — the hand back goes only once each save is confirmed; if one fails you keep the wheel and your drafts. The server stops accepting saves the moment the hand back starts. Then the agent gets a summary of what you **saved** (each file's content before your first save vs. your last save — never a later change by someone else) — each file edited, created or with only its line endings changed, with its `+/−`, unified diffs (up to 200 lines, then "(truncated)") and your note:
  - if its next tool call was waiting, that call is **not run**: its result is `NOT RUN: the navigator took the wheel and changed files. <summary> Re-read files before editing; then continue.` Every other call planned before the hand back (a parallel batch, or calls queued behind a question) is not run either.
  - if it was idle, it gets a new prompt: `The navigator drove and changed: <summary> Note: <note>. Continue.`
  - if it was waiting on its question, that's the answer.
  The driver's rules (every backend) tell it to re-read the changed files, acknowledge your changes briefly by voice, then continue. Playback resumes at live.
- **Several tabs:** only the tab that took the wheel edits; the others show "The navigator is driving in another tab" (read-only) and follow your saves. Taking the wheel gives that tab a **lease** — a credential made by the server for this turn at the wheel, kept in the tab's session storage. A reload presents it and keeps driving (and reopens the file you saved last); only one connection holds it at a time. If the tab goes away for **60 s** (`KAKSIN_WHEEL_GRACE_MS`), the wheel is handed back for you with the note "(navigator disconnected)" — unless it comes back first, even while that hand back is finishing its saves.
- **Kaksin stopping while you drive** counts as handing back with what was saved: the agent hears the summary when the session resumes.
- **From scripts:** `POST /api/sessions/<id>/wheel` with `{"action": "take" | "take_now" | "state" | "handback" | "save", "note", "path", "content", "expected"}` and the local token (like the other session actions). Scripts are a driver of their own: no tab can act for them, and they can't act for a tab.

### Design boards

![A Notes board: the editor and its live preview](docs/screenshots/29-notes-board.png)

Design talk needs somewhere to go besides code: plans, lists, API pseudocode, flowcharts, UI sketches. Kaksin has **boards** for it, in their own **Boards** pane (the grid icon on the rail, <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>O</kbd>):

- **Two kinds.** **Notes** is Markdown, edited beside a **live preview** in which ` ```mermaid ` blocks render as diagrams. **Sketch** is an **Excalidraw** canvas (shapes, arrows, text, freehand), stored in the `.excalidraw` format, so an exported sketch opens on excalidraw.com and in Workstreams' Diagram tile.
- **Yours and the agent's.** **New board** (pick Notes or Sketch and name it), then open it from the list; each board's menu renames or deletes it. A board opens in the main view like a file (the header shows `board:<name>` and its kind). While the agent is idle you just type or draw on it; while it works, your first stroke or keystroke on a board **takes the wheel** (its step ends) — the same rule as code — and handing back tells it what you changed, element by element ("added rectangle "Search"…", "rectangle "Header": moved from … to …") plus your note.
- **Kept by Kaksin, not in your repo.** Boards live in `~/.kaksin/boards/<workspace>/` (or `KAKSIN_CONFIG_DIR`), attached to the **workspace folder**: every session on that folder sees the same boards, a session elsewhere doesn't, and they survive restarts. Creating or editing a board writes nothing in the workspace. When a board belongs in the repo, **Export…** (in the header) writes it into the folder you pick (default `design/`): a note as `.md`, a sketch as `.excalidraw`, `.svg` or `.png` — a normal file change, in the explorer and the Changes pane.
- **The agent types and draws at your pace.** It addresses a board as the path `board:<name>`:
  - **Notes:** `type_code` / `replace_code` on `board:plan` — the same card, narration, typing, change marks and rewind as code (and `show_file` points at its lines).
  - **Sketches:** `draw_on_board` takes a **Mermaid** diagram (flowchart, sequence, class, state — converted in your browser), **primitives** (rectangle, ellipse, diamond, line, arrow between ids, text, frame) or the **wireframe kit** (button, text input, checkbox, toggle, select, card, list, table, navbar, sidebar, tabs, modal, image placeholder, text block — each ordinary shapes, grouped). Its explanation is spoken first, then each element **pops in** one at a time, labels are typed, arrows appear after both of their ends, and the view follows (Follow scroll). Pause stops it mid-drawing, and the player's speed paces it.
  - **Changing what's there:** `update_board_elements` moves, resizes, relabels and restyles elements by id (a move glides, a relabel is typed); `delete_board_elements` erases them. An unknown id changes nothing.
  - **Reading:** `read_board` returns a note's Markdown, or a sketch as text — every element's id, type, label, position and size, its group and frame, and the connections ("A → B (label)"). With the **Copilot SDK** backend it also gets a **PNG snapshot** of the sketch (rendered by your page) as an image; the other backends get the text.
  - **Pointing:** `show_board` glides to elements (or a region) and outlines them while it explains — no change, no chapter.
  - **Managing:** `create_board` and `list_boards`; every prompt ends with a short `[Boards]` list (name, type, last change). It can't rename or delete boards, and it exports (`export_board`) only when you ask.
- **On the timeline.** Every drawing or writing step is a **chapter** in the Changes pane, and rewinding shows a board as it was then (sketches too); Follow file follows the agent onto boards (off: your view stays).
- **Pointing it at things.** Select elements on a sketch and a chip joins the ask box ("2 elements · login"; Shift+click adds to it) — your message carries their ids and labels; select lines of a note for a chip like a code selection.
- **Loaded only when needed.** Excalidraw (with React) is a separate bundle loaded the first time a Sketch board is shown, and Mermaid the first time a diagram is; both, and Excalidraw's fonts, are served by Kaksin itself — no CDN.

| The wireframe kit | Pointing with show_board |
| --- | --- |
| ![Sketch wireframe](docs/screenshots/30-sketch-wireframe.png) | ![show_board](docs/screenshots/32-show-board.png) |

### Thinking

![The thinking card](docs/screenshots/16-thinking.png)

While the model is working out its next step, the editor dims and a card in the middle says so: **Thinking… 0:07**, what it did last (`after: node --test → exit 0`), and — for backends that stream a reasoning summary (Copilot, Claude) — that summary **in full** (it wraps, and scrolls when very long). It's only shown, never read aloud or subtitled. A thin shimmer runs along the top of the editor. After 20 s the card adds "Still working — type to steer". It shows after a moment of thinking, so quick steps don't flash it. Your message, sent while it thinks, shows on it as a small quoted line (`You: “…”`).

**Waiting on a tool** shows the same card, saying what on and since when: **Running a command… 0:12**, **Reading a file…**, **Searching…** (a grep, a glob, the web), **Fetching a page…**, **Calling a tool…** (MCP), **Running a sub-agent…**, and **Waiting for a tool…** otherwise — with what it runs, reads or asks (`node --test`, `fizzbuzz.js`, a URL, a query) underneath in smaller, dimmer monospace. It has the same delay, and it doesn't show while the driver types or speaks, while it waits for your answer (the question has its own card), while you look back, or while you're at the wheel.

### Settings are global

The Settings panel is one global record, for every session and every tab: the base typing speed, mute, the pause between edits and between changes, narrate before typing, the command time limit, the voice and its speech rate, the model new sessions start with, the recent workspaces, and the [keyboard shortcuts](#the-player-a-dvr-on-the-drivers-live-stream) — nothing else. Follow file, Follow scroll, the open pane and the change marks' view and baseline are each tab's own (remembered in this browser); the player's speed is each session's own (its tabs share one driver, so they share its speed). None of them is saved to the settings file or synced to other sessions (older files that have them are read without them). Change one anywhere and every open tab — of any session, and the home — updates at once; new sessions and stored ones use it. It's kept in `~/.kaksin/settings.json` (`0600`, written atomically); the first time, it starts from the most recently used session's settings, and a browser's own older choices (it keeps a copy in its storage, as a cache) fill in what the server doesn't have yet. Scripts can read it with `GET /api/settings` and change it with `POST /api/settings` (JSON; `{"reset": true}` for the defaults), with the local token.

### What's said: a card in the middle

What's being said shows in **one card in the middle of the editor**, in the thinking card's style (a little translucent, so the code shows through), with an icon that says who:

- **The driver's sentence:** a speaker icon and **Speaking**, white, at most three lines. It shows even when you've muted the voice.
- **Your last message:** a person icon and **You**, in blue, until the driver speaks again.
- **One card at a time:** the driver's question first, then its sentence, then your message, then the thinking card — except that your message while it thinks rides on the thinking card, as a small quoted line above its label (`You: “…”`). Rewinds and replays show the same.
- **The line being typed is never under the card:** while the driver types, Follow scroll keeps its caret just above it (an 8 px gap), or below it when there's no room above. The card doesn't dim the editor.
- **The driver's question** is a **card in the middle of the editor** too, like the thinking card — white text in the same font, a yellow border and a raised-hand icon ("Needs your input") — and it stays up until you answer. It's never cut: a long question wraps, and past about 40% of the editor's height it scrolls on its own. **Copy** copies it (the driver is told to put the exact command in the question when it needs you to run one).
- **Tool chips** at the bottom of the editor:
  - a command, e.g. `▶ node fizzbuzz.js → exit 0` (click it to open the Tools pane)
  - `changed a.js, b.js` when a command changed files — each one is also a step on the timeline (see Safety)
  - a backend's own tool (web, MCP, a sub-agent) with its arguments and, once back, its result
- The editor scrolls so the driver's caret is never hidden behind the chips.

### The player: a DVR on the driver's live stream

Every frame the browser receives is recorded on a timeline: each sentence, every typing chunk, each edit's card and countdown, each save, each command's start, output and exit, and your messages and the driver's questions. Recording happens in memory, so a reload starts an empty timeline (the chat history is restored from the server).

- **Play / Pause.** Typing in the ask box pauses too.
- **Speed: − 1× +** steps through 0.5×, 0.75×, 1×, 1.25×, 1.5×, 2×, 3×, 4×, 6×, 8×, 12× and 16×. It applies to replaying the past **and to the live driver**: at 2× it types twice as fast and its pauses are half as long (at 16×, a 1.2 s pause between edits is 75 ms). However fast, typing goes out in chunks of at least one 30 ms tick (several lines at once at high speeds), so neither the page nor the server is flooded. **1× is the base typing speed** set in Settings. The voice speaks **only at 1×**; at every other speed (0.5×, 0.75×, 1.25× and up) you get **subtitles only**, and the driver paces by reading time. Leaving 1× silences what's being said (or queued) at once. Away from 1×, a **1×** button next to the speed brings it back (<kbd>Option</kbd>+<kbd>0</kbd>, "Back to 1×" in the Shortcuts pane), and a **"Voice off · 1× only"** note says why it's quiet; the speed's tooltip says so too.
- **↺ Start of this edit** goes back to the start of the current edit's chapter (its card). Pressed twice within about 1.5 s, it goes to the edit before.
- **⏭ Next edit** jumps to the next edit's chapter; past the last one, to live.
- **Live:** `● live 1:23` at the live edge; behind it, **`0:12 behind · Back to live`**.
- **The timeline:** chapter segments filled up to the playhead; command (green) and your-message (yellow) markers. Click anywhere to jump there; seeking keeps playing (or paused) as it was. Playing catches up with live and stops there.
- **Status label:** e.g. `1× · Speaking`, `1.25× · Replaying`, `2× · Typing · subtitles only` or `Paused`.
- **While you're behind live:**
  - The editor shows the files as they were then, and follows the file being changed at that moment.
  - Rewinding is **view-only**: files on disk are always "now".

Reverse playback and the fast-rewind / fast-forward buttons are gone: you re-watch an edit or jump to a moment instead.

| Keys (the app focused, even with text in the ask box) | Action |
| --- | --- |
| <kbd>Option</kbd>+<kbd>Space</kbd> | Play / pause |
| <kbd>Option</kbd>+<kbd>−</kbd> / <kbd>Option</kbd>+<kbd>=</kbd> | Slower / faster (0.5× … 16×) |
| <kbd>Option</kbd>+<kbd>←</kbd> | Start of this edit (twice: the edit before) |
| <kbd>Option</kbd>+<kbd>→</kbd> | Next edit |
| <kbd>Option</kbd>+<kbd>L</kbd> | Back to live |
| <kbd>Option</kbd>+<kbd>0</kbd> | Back to 1× (the voice plays only at 1×) |
| <kbd>Option</kbd>+<kbd>↓</kbd> / <kbd>Option</kbd>+<kbd>↑</kbd> | Next / previous change in the file |
| <kbd>Option</kbd>+<kbd>H</kbd> | Take the wheel (take it now while handing over; hand it back) |
| <kbd>⌘</kbd>+<kbd>Enter</kbd> (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>) | At the wheel: hand back, with the ask box's text as the note |
| <kbd>⌘</kbd>+<kbd>P</kbd> (<kbd>Ctrl</kbd>+<kbd>P</kbd>) | Open the file explorer (its search focused) |
| <kbd>⌘</kbd>+<kbd>F</kbd> (<kbd>Ctrl</kbd>+<kbd>F</kbd>) | Find in file |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>F</kbd> / <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>S</kbd> | Follow file / Follow scroll |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>M</kbd> | Change marks: marks → inline diff → off |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>B</kbd> | Changes since: session → your last message → this edit |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>V</kbd> | Mute / unmute the voice |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>D</kbd> / <kbd>T</kbd> / <kbd>R</kbd> / <kbd>O</kbd> | The Changes / Chat / Tools / Boards pane (again: close it) |
| <kbd>Option</kbd>+<kbd>,</kbd> / <kbd>Option</kbd>+<kbd>/</kbd> | The Settings / Shortcuts pane (again: close it) |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>K</kbd> | Remove the last selection chip |
| <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>A</kbd> / <kbd>Shift</kbd>+<kbd>Option</kbd>+<kbd>W</kbd> | Focus the ask box / the editor |

Use <kbd>Alt</kbd> instead of <kbd>Option</kbd> on Windows and Linux. These keys take precedence over the ask box's word jumps. They are matched on the physical key, because Option changes the typed character on macOS; the player keys are Option+key and the rest Shift+Option+letter (the same keys as the Workstreams tile, where the app's own Option+letter keys stay free), and the defaults avoid Option+E / N / U / I / ` (accents), Option+1 (¡) and Shift+Option+/ (¿) on a Spanish keyboard. Labels read ⇧⌥F on a Mac, Alt+Shift+F elsewhere. Next / previous change repeat when held; other held keys don't. **At the wheel** the player's keys (play, speed, edits, live, next / previous change) are the editor's; the others still work. Every button's tooltip shows its current key.

**Rebind any of them** in the **Shortcuts** pane (the keyboard icon on the rail, <kbd>Option</kbd>+<kbd>/</kbd>): **Change**, then press the new combo (with Option, ⌘ or Ctrl); <kbd>Esc</kbd> cancels. A combo another action had moves to this one (the other is left unbound). **Reset all** brings back the defaults. The keys are a [global setting](#settings-are-global): only your changes are stored (`shortcuts` in `~/.kaksin/settings.json`), and every session and tab uses them.

### Asking about the moment you're looking at

Send a message while you're rewound, and it carries what you were looking at: the file, the visible lines, how long ago that was, and that version of the file. Then playback jumps to live, where the answer arrives.

### Selection chips

- **Select code** in the editor and a chip `file:L–L` appears on the row above the ask box. When you're rewound, it reads `file:L–L (N ago)`.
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

### Panes

#### The file explorer

![The file explorer](docs/screenshots/28-explorer.png)

The **Files** pane (the folder icon on the rail, closed until you open it; <kbd>⌘</kbd>+<kbd>P</kbd> / <kbd>Ctrl</kbd>+<kbd>P</kbd> or the header's **Open file…** open it with the search focused):

- **A tree of the workspace:** folders first, then files, alphabetically; folders closed, except the ones on the way to the file the editor shows, which is highlighted. Click a folder to open or close it. It follows the same rules as the command snapshots: no build output or vendored folders, nothing `.gitignore` ignores. It refreshes as files change (the driver's edits, commands, deletes), and it also lists the driver's files before they exist on disk.
- **Recent** files on top (with nothing searched): the files you opened and the ones the agent worked on (edited, created, typed), newest first, at most 8, deleted ones dropped — the session's own, stored with it.
- **Search:** type to filter by name or path; only the matches show, their folders open. <kbd>↑</kbd>/<kbd>↓</kbd> move through them, <kbd>Enter</kbd> opens the selected one (the first, to begin with), <kbd>Esc</kbd> clears the search, and once it's empty gives the focus back to the ask box.
- **Opening a file** shows it read-only (Follow file turns off; it's back on with its button) — at the wheel, it opens it for editing, and the search offers **Create &lt;path&gt;**.

- **Changes pane:** the edits in time order, or grouped by file (see above).
- **Files pane:** the [file explorer](#the-file-explorer).
- **Boards pane:** the workspace's [design boards](#design-boards): New board, open, rename, delete.
- **Chat pane:** the full transcript, including warnings.
- **Tools pane:** the terminal output, and every tool call with its result.
- **Settings pane** ([global](#settings-are-global)): voice (Premium and Enhanced voices first; novelty voices filtered out) and the **voice lab**, speech rate (0.7–1.6), mute, base typing speed, **pause between edits**, **pause between changes**, **narrate before typing**, the **command time limit**, the **driver** (the same Agent step as the start screen), model (both apply to the next session) and the workspace path.
- **Shortcuts pane:** every action with its key, and **Change** to rebind it ([above](#the-player-a-dvr-on-the-drivers-live-stream)).
- **Pane layout:** one pane opens at a time and pushes the editor narrower; it overlays the editor in windows narrower than 760 px. The open pane (or none) is remembered across reloads.

### Voices

![The voice lab](docs/screenshots/18-voice-lab.png)

Kaksin speaks with the browser's own voices (the Web Speech API). Their quality varies a lot, so the voice list puts the best first and labels them: **Premium**, then **Enhanced**, then the others (matched by name, like "Ava (Premium)", or by the voice's id, like `com.apple.voice.premium.en-US.Evan`). Your choice is remembered.

- **The voice lab** (Settings → Voice lab) plays a sample sentence — edit it — at a rate you pick, in any voice: **Play** to listen, **Use** to choose it. A sample holds the driver until it ends (or you press Stop sample); a blank sample plays nothing and holds nothing.
- **The chosen voice speaks everything**: every sentence, live or replayed after a rewind, is looked up in the browser's current voice list, so it never falls back to the default voice (Chrome replaces its voice objects when the list changes). If the browser hasn't listed its voices yet when the first sentence comes, that sentence waits for them (a second at most).
- **On macOS, use Chrome for the best voices.** macOS's Premium and Enhanced voices are much more natural than the defaults, but **Safari doesn't offer them to web pages**: WebKit lists only the compact voices, while Chrome lists "Ava (Premium)", "Jamie (Premium)" and the like.
- **To get Premium voices:** System Settings → Accessibility → Spoken Content → System voice → **Manage Voices…**, then download a few (for example Ava, Zoe, Evan, Nathan or Jamie, Premium). Reload Kaksin afterwards. Chrome also offers its own online "Google" voices.

### The backend's own tools

The Copilot and Claude backends come with tools of their own; Kaksin lets the driver use them, and keeps everything visible and replayable:

- **Web, MCP and sub-agents** (Copilot `web_fetch`, `web_search`, `task` and any MCP tools; Claude `WebFetch`, `WebSearch`, `Task` / `Agent`): each starts only at live (while you're paused or rewound it waits), the thinking card says what it's doing ("Searching the web…", "Fetching https://…", "Calling github/get_me…", "Running a sub-agent…"), and it's a **step on the timeline** — a chip with its arguments and, once back, its result (capped), and a marker you can jump to.
- **Its file editors** (Copilot `edit`, `create`, `apply_patch`; Claude `Edit`, `Write`, `MultiEdit`): the backend never writes the file itself. Kaksin takes the change and **types it in the shared editor**, like `type_code` — the card, only what differs typed, marks, rewind — with the same path safety, then tells the backend "Applied in the navigator's shared editor (typed live)… do not retry". A file that changed since the backend read it isn't overwritten; a deletion (Copilot's `apply_patch`) goes the [`delete_file`](#deleting-files) way.
- **Its shell** (Copilot `bash`, Claude `Bash`): a real shell, but it starts only at live and **runs in the open**: its output streams into the terminal (Copilot live; Claude when it finishes), and Stop aborts it. Kaksin snapshots the workspace first (the text of small files, capped) and afterwards shows **each file it changed as a step** of its own ("Changed by \`…\`", with marks and rewind). `run_command` keeps its guard; this shell doesn't refuse writes, it shows them.
- **At the wheel** none of them run (they wait, like everything else).
- The OpenAI Agents SDK and the LLM API mode have no tools of their own: they keep Kaksin's set.

## Safety

- **The driver can't write source with commands.** Hand-written source must be typed with `type_code` or `replace_code`, so you watch it happen.
  - The system prompt and the `run_command` description forbid writing files by hand with commands, "not even if the navigator asks" — but `run_command` **is** for project tooling that writes generated files: installing dependencies (`npm`/`pnpm`/`yarn`/`bun install|add`, `pip install`, `cargo add`, …), builds, codegen and formatters. The driver runs those itself instead of asking you to.
  - A **command guard** refuses file-writing commands **without running them**: `touch`, `rm`, `mv`, `cp`, `mkdir`, `sed -i`, `>`/`>>` redirections, `tee`, `git checkout/restore/apply/rm/…`, `find -delete`, and inline scripts that write files. Redirecting to `/dev/null` and `2>&1` are allowed, and so is **`git mv`** to move or rename a file: the move is shown as a step on the timeline ("Renamed `a` → `b`", or "Moved by `<command>`" for several files), and the driver gets a "Moved: a → b." line for each — not a warning. The driver receives `REFUSED: … was NOT run`, and a warning shows in Chat.
  - The guard is a guard for an honest agent, not a sandbox. Every command is followed by a **before/after snapshot of the workspace** (the text of small files, capped) — never of build output or vendored folders (`node_modules`, `.git`, `dist`, `build`, `target`, `.venv`, `__pycache__`, always skipped) or of what the project's `.gitignore` ignores (in a git repository git lists the files, so every `.gitignore`, `.git/info/exclude` and your global excludes count; without git, the `.gitignore` files are read), so `cargo test` or `npm run build` doesn't flood the timeline. The file list (Open file…) follows the same rules. **Each file it added or modified is a step** on the timeline ("Changed by \`<command>\`", with marks and rewind; a file the timeline already showed uses that text as its "before" when the snapshot didn't keep it; files over 256 KB are only named), a deleted file is a note in Chat, and the result tells the driver "Files it changed (shown to the navigator as steps): a (modified), b (added)." — not a warning.
- <a id="showing-files"></a>**Pointing at code: `show_file`.** When it explains code that's already there, the driver can show it to you: `show_file` (`path`, optional `start_line` / `end_line`, 1-based and clamped to the file, swapped when reversed, and `explanation`) opens the file, glides to those lines and outlines them while the explanation is spoken — like an edit's target, but no chapter and nothing changes. It's a step on the timeline ("Showed \`path\` · lines A–B"), so a rewind shows it again; the outline stays while it talks (its `say`, your messages, a command's output) and goes at its next editor step, edit, command, tool step or question. With Follow file off it doesn't take over your editor. It answers `showing <path> lines A–B`, or an `ERROR` (no such file, a folder, outside the workspace).
- <a id="deleting-files"></a>**Deleting files: `delete_file`.** The driver deletes a file — or a folder and everything in it — with `delete_file` (`path`, optional `explanation` and `title`), never by asking you. Same path safety as `type_code`: inside the workspace only, never the workspace root or `.git`, no symbolic link on the way or as the target. It's paced like an edit (its explanation spoken first, done only at live, waiting while you're paused, rewound or at the wheel; an interruption cancels it) and each file is a step: a chapter **"Deleted \`path\`"** in the Changes pane, the file shown, a beat, then gone ("path was deleted." over the editor). Rewinding before it shows the file again with its last known content. A folder is one step per file it held (up to 200; files in `node_modules`, `.git`, `dist`, `build` and `target` are deleted but not listed), or one step for the folder when none is listed; the count in the result is the total. The driver gets `deleted <path>` or `deleted directory <path> (N files)`, or an `ERROR` (missing, outside the workspace, not allowed). `rm` and `git rm` in `run_command` stay refused; the refusal says "to delete a file or a folder use delete_file."
- **Built-in tools go through Kaksin.** Every backend has the read-only `view`, `glob` and `grep` (Claude: `Read`, `Glob`, `Grep`; OpenAI and the LLM API mode: Kaksin's own workspace-confined versions) and Kaksin's own tools. Copilot and Claude also have [their own tools](#the-backends-own-tools) — web, MCP, sub-agents, their file editors and their shell — each started only at live, visible and on the timeline; their file editors never write themselves (the change is typed in the shared editor instead). The OpenAI Agents SDK and the LLM API mode have no such tools, so they stay on Kaksin's set.
- **Rewinding holds the driver.**
  - While you're paused or behind live, nothing happens: no tool result returns to the driver, no new step starts, no command launches, nothing changes on disk, and built-in reads don't start (or hand back their results) either. An edit's beats — the file-switch interstitial, its card, the countdown, the start of the typing — are shown through the same gate, and their pauses wait while you're held.
  - When you're back at live, the step finishes and the driver continues.
  - A rewind you ask for while a save or a command is in flight waits ("Rewind after save…", "Rewind after command finishes…") until it ends. Enter or going live cancels it.
  - If your browser disconnects, the driver is released.
- **Taking the wheel holds the driver the same way.** While the navigator drives, nothing of the agent's starts, returns, runs, speaks or is written; the calls it planned before the hand back aren't run, and are answered with what the navigator changed. The navigator edits only once the agent's effects in flight have settled. Their own saves are confined to the workspace (no symbolic links), conditional and atomic.
- **Only this page drives Kaksin.** Requests must name this machine (`localhost`, `127.0.0.1`, `[::1]`), the sessions and agent APIs and the WebSocket need the local token in the page, and another origin is refused even with it.
- **Paths are confined to the workspace, symbolic links included.** The agent's edits and the navigator's saves go through one safe write (no symbolic link among the folders or as the file, conditional, atomic, a new file never replacing one); the read tools Kaksin hosts (`view`, `glob`, `grep` for the OpenAI Agents SDK and the LLM API mode) refuse a path that resolves outside the workspace and don't walk into links. Commands run there, with a command time limit — the **Command time limit** setting (10–1800 s, default 120; the driver is told the limit, and a timeout result says it) — but they aren't sandboxed: you hear what the driver is about to run, and can interrupt.

## Architecture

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

- **The wheel** (`shared/wheel.ts`, `server/wheelController.ts`): a state machine (agent → pending → navigator → agent) per room. Taking it while the agent is mid-step waits for `ToolHost`'s `onStepEnd`, which fires in the same synchronous step the step's result is handed back, so the gate is held before the agent can start its next call; the wheel is then one more reason the room's `PauseGate` is held. Once held, the navigator may edit only after `settled()`: no effect token left in the gate and no approved read still running (`ToolHost.readsSettled`, which waits for the read's post-tool hook or the turn's end, not just its rewind timeout). A question is a boundary too (`onQuestionWaiting`). Navigator saves go through `core/safeWrite.ts` (realpath'd root, no symbolic link on the way, conditional, a temp file in the verified folder, re-checked just before a rename — or a no-replace link for a new file), one at a time, each answered with its `rev`; the browser's `Drafts` keeps one save per file in flight, each draft in the file's own line endings (`restoreEol`), and never drops a draft on a refusal. The browser records saves as `nav` timeline events (navigator chapters, per-line authorship; a drive's pre-drive `original` is the provenance boundary). Handing back closes save admission synchronously, drains the accepted saves (one failed → refused, the navigator keeps the wheel), summarises original vs. last committed content, then in one synchronous step bumps the tool host's epoch (every call planned before is stale), gives the first waiting call its `NOT RUN` answer (the rest a short one), or queues it for the next call / the turn's end, or answers the question, or prompts an idle agent, and releases the hold. The wheel's owner is a server-issued lease (`/ws?lease=`), held by one socket at a time; the HTTP API is its own principal. A grace timer hands the wheel back for a socket that's gone, re-checked after the saves drain.
- **Many sessions, one server.** The `Hub` keeps the sessions (`Room`s) by id and the browsers attached to each: a page at `/s/<id>` connects to `/ws?session=<id>`; `/` (the home and the start screen) connects without one and gets the session list. Each `Room` has its own `PauseGate` (so a hold or rewind is scoped to its session), `PairSession`, speech, status, transcript, work files and live document; frames go only to its browsers, and speech only to those that may speak (`audible`). Stored sessions are loaded at startup as rooms without a live backend; the first utterance re-creates it (`PairSession.resume`: the backend's resume handle, else a fresh backend with a transcript summary). `SessionStore` writes each room's record (debounced, temp file + rename) on activity, and everything on shutdown. `DriverAgent.resumeHandle()` gives each backend's handle; `AgentCreateOptions.resume` takes it back (or throws `ResumeUnavailable`).
- **One driver interface, four backends.** `DriverAgent` (send / abort / dispose) is implemented by `ApiAgent` (the LLM API mode), `CopilotAgent`, `ClaudeAgent` and `OpenAIAgent` (plus the scripted `FakeAgent`). All share the system prompt (`systemPrompt.ts`), Kaksin's tool definitions (`toolSpecs.ts`), the read gating (`gating.ts`) and turn tracking (`turns.ts`). `AgentService` builds the chosen backend from `AgentSettings` (env + `~/.kaksin/config.json`), serves the Agent step (`GET/POST /api/agent`, `/api/agent/test`, `/api/agent/detect`) and swaps the backend for the next session.
- **LLM API:** `apiAgent.ts` is the loop (request → tool calls run one at a time through the ToolHost → results → repeat until no tool calls; Stop = an `AbortController` on the request, pending calls answered `ABORTED`, history kept); `llmApi.ts` converts a neutral conversation to the Anthropic Messages, OpenAI Chat Completions and Gemini `generateContent` formats (echoing each provider's raw assistant content, e.g. Gemini thought signatures), with retries and the providers' own error text. Tool arguments are validated with the same zod schemas before anything runs.
- **Claude:** one streaming-input `query()` per session; Kaksin's tools run in an in-process MCP server; `Read` / `Glob` / `Grep` are gated by `PreToolUse` / `PostToolUse` hooks and `canUseTool`; `Bash` (`ToolHost.shellStart` / `shellEnd`), `Edit` / `Write` / `MultiEdit` (denied, computed here and typed through `ToolHost.applyExternalEdit`) and `WebFetch` / `WebSearch` / `Task` / `Agent` and other MCP tools (`toolStart` / `toolEnd`) by the same hooks; the other built-ins disallowed.
- **Copilot's own tools:** the pre-tool-use hook starts web, MCP and sub-agent tools at live (`toolStart`); its permission request runs `bash` at live (`shellStart`, with `tool.shell_output` streamed into the terminal) and turns a `write` (edit / create / apply_patch) into typing (`applyExternalEdit`), denied with "Applied in the navigator's shared editor (typed live)…"; the post-tool-use hooks end them. A shell's changes come from a content snapshot of the workspace before and after (`snapshotContents`, capped).
- **Design boards:** `server/boards.ts` keeps them per workspace folder (one JSON record per board under the config dir, written atomically; conditional writes — a note changed meanwhile conflicts, a sketch merges per element, the last write winning). The text tools resolve `board:<name>` to a Notes board instead of a file (`ToolHost.textTarget`), so pacing, cards, marks and rewind are the code path's. A sketch's content is its `.excalidraw` JSON; `shared/sketch.ts` builds elements (stable ids), `shared/sketchDraw.ts` plans drawing as steps (primitives, the wireframe kit, Mermaid's converted elements; arrows after their ends), describes a scene and diffs two by element id. Drawing goes through `beginEdit` (card, narration, countdown) and then `editor_scene` / `editor_label` frames, gated like typing; the timeline records them (`scene` snapshots, `label` patches), so rewinding rebuilds a sketch at any moment. What only a browser can do — Mermaid to Excalidraw elements, a scene to PNG or SVG — the server asks a page for (`board_render`, the first answer wins, with a timeout). The Copilot adapter returns `read_board`'s PNG as `binaryResultsForLlm`.
- **OpenAI:** a `run()` per navigator turn with the history carried over; function tools for Kaksin's tools; `view` / `glob` / `grep` implemented by Kaksin (`readTools.ts`) and wrapped in `gatedRead`.

- **Pacing is the tool handler.** The SDK waits for a custom tool's handler, so `type_code` returns only once the code was typed and the explanation spoken. Speech goes sentence by sentence (`sentence_start` / `sentence_end` frames drive the subtitles and the timeline).
- **An edit's beats** (`ToolHost.beginEdit`): a `file_switch` frame (when the previous edit was in another file) and a gated pause; then, in one step, `editor_open` and `edit_card` (title, lines, target, `+/−`, a preview); the narration (awaited first when "narrate before typing" is on); `edit_countdown` and a gated pause; `edit_go`, and the typing. Each frame is shown with an effect token, like every other effect; the pauses are `gatedSleep`s, so they stand still while held, and shrink with the player's speed (`Settings.rate`, which also multiplies the typing speed). The browser records the frames on its timeline, so the cards, the countdown and the interstitial replay.
- **Minimal edits** (`shared/editScript.ts`): `editScript(old, new)` is a line diff (longest common subsequence) whose changed blocks are refined to the characters that differ (never splitting a surrogate pair), returned bottom-up so each hunk's offsets stay valid. Large regions are first split at lines that occur once on each side (patience anchors); a region still too big to diff is one atomic hunk, replaced in a single gated step, so it is never saved half-erased. `replace_code` and `type_code` over an existing file animate only those hunks (erase, then type), whole code points and CRLF pairs at a time; an interruption reports exactly what is in the file and how to finish.
- **Change marks** (`shared/changes.ts`, `client/changeMarks.ts`): the shown file is diffed by lines against the chosen baseline (the file before the session — the timeline's first `editor_open`, or the server's `hello.baselines` after a reload —, before my last message, or before the edit at the playhead) and drawn as CodeMirror line decorations, a gutter, block widgets for the inline diff, and a ruler.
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
- `src/server/agent`: the LLM API loop and protocols (`apiAgent`, `llmApi`), the Copilot, Claude, OpenAI and fake drivers, the shared prompt, tool specs, read tools, gating and turns, and the agent choice (`agentSettings`, `detect`, `service`).
- `src/server/{hub,room,session,sessionStore,app,main}.ts`, `workspaces.ts` (the folder browser, New folder, git worktrees) and `boards.ts` (the design boards' store).
- `src/shared`: the protocol, boards (`boards.ts`: names, paths, exports), sketches (`sketch.ts`: the scene model and merge; `sketchDraw.ts`: drawing plans, the wireframe kit, read-as-text, scene changes), the agent / provider catalogue (`agents.ts`), session summaries (`sessions.ts`), the timeline (chapters, cards, playback speeds), minimal edit scripts (`editScript.ts`), change hunks (`changes.ts`), the navigator context, CRLF offsets and sentences.
- `src/client`: the player, the editor and its change marks (`changeMarks.ts`), voice and voices (`tts.ts`, `voices.ts`), view helpers (header, chapters, Changes pane, thinking card, keys), icons, the Agent step (`agentSetup.ts`, `agentView.ts`), the sessions home (`sessionsHome.ts`, `sessionsView.ts`), boards (`notesMarkdown.ts`, `notesPreview.ts`, `sketchView.ts` and the lazily loaded `sketchIsland.ts`) and `main.ts`.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Server with reload (`tsx watch`, :4317), plus a Vite dev server with HMR (:5173, proxies `/ws`) |
| `npm run typecheck` | `tsc --noEmit` over the server, the client, the scripts and the tests |
| `npm test` | Vitest unit tests |
| `npm run e2e` | Playwright E2E in Chromium with mocked speech APIs (run `npx playwright install chromium` once): the scripted driver, and the first-run Agent step against fake OpenAI / Anthropic servers (`e2e/agentServer.ts`); also regenerates `docs/screenshots/` |
| `npm run smoke:real` | An end-to-end run against the **real** Copilot SDK (see below) |
| `npm run smoke:wheel` | A real Copilot **Take the wheel** check: take the wheel once fizzbuzz.js is saved, change a line the agent wrote, hand back with a note; it must re-read, acknowledge the change, keep it and finish with `node --test` passing ([`docs/smoke-wheel-transcript.md`](docs/smoke-wheel-transcript.md)) |
| `npm run smoke:resume` | A real Copilot **resume** check: a tiny task (its edit titled by the model), a server restart, then "what was the task?" in the resumed session |

- **Unit tests (Vitest):**
  - pacing and the gate: tokens, chunks held while paused
  - the ToolHost: partial edits saved on interrupt, held calls that don't start, write or return; results handed back only at live; command tokens; sentence frames; guard refusals; the files a command changed as steps; delete_file; read gating
  - the command guard: dozens of allowed and refused commands
  - snapshots, the hub's holds and rewind handshake, the default model, the prompt and the tool configuration
  - sessions: the store (0700/0600, atomic writes, corrupt files skipped, caps, debounce), the hub's isolation between sessions (holds, frames, interruptions, speech to the focused tab only), the running limit, rename / end / delete and the sessions API, restart → resume with each backend's handle, and the summary fallback when a backend can't resume
  - resume per backend: Copilot (session id → `resumeSession` with the config re-supplied, a stub client), Claude (session id → `resume`), the OpenAI Agents SDK and the LLM API (history restored, cut-off calls answered `ABORTED`, trimmed when large); **integration tests resume through the real Claude Agent SDK, the real OpenAI Agents SDK and the LLM API loop (Anthropic, OpenAI-compatible and Gemini) against the fake servers**
  - the timeline and playback, the player: handshake, replay, speeds (voice only at 1×), start of this edit (twice: the one before), next edit, chapters, cards and the interstitial at any moment, ask-box pause, context on send
  - minimal edits: `editScript` against every pair of short texts (exhaustively) and seeded random ones (CRLF, emoji), bottom-up order, unchanged lines untouched; the ToolHost typing only the differences (replace and overwrite) and finishing an interrupted overwrite
  - the edit beats: card → narration → countdown → typing, the interstitial for another file, narration during typing when it doesn't come first, beats shrinking with the speed, and nothing shown — no interstitial, card, countdown or typing — while held
  - change hunks (added / modified / deleted with the removed text, next / previous), the view helpers (when the editor may scroll by itself, a hand scroll leaving Follow scroll on, where a file coming into view scrolls, file header, chapter segments, Changes groups, card headings, the quick switcher's filter, the thinking card, the ask box's rows, the player's keys) and voices (Premium / Enhanced detection, order, labels, rate at a speed)
  - the navigator context, CRLF offsets, the view helpers and voices
  - full FakeAgent sessions
  - the wheel: the handover state machine; the hand-back summary (edited, created, unchanged byte for byte and line-endings-only files, unified diffs, the 200-line cap, CRLF, the note); the ToolHost holding the next call and answering it NOT RUN, every call of a batch NOT RUN, a hand back with no call waiting going to the next call or the turn's end, Take it now, approved reads part of the step; safe writes (a symlinked folder or file refused, a create never replacing a file, an update re-checked before its rename, a folder swapped for a link); the room (lease-only saves; busy → pending → navigator; the handover waiting for a command or read in flight, even after the session ended; admission closed at hand back; external changes not attributed; a failed save stopping the hand back; a question as a boundary; an idle agent prompted; the grace period, and a reload calling off its hand back; a restart while driving; the lease in the connection, one socket at a time; the HTTP principal); the drafts (one save per file, conflicts kept, retry/discard, line endings); navigator chapters, line authorship (the provenance boundary after a reload) and the switcher's Create; the HTTP actions
  - design boards: the store (per workspace folder, under the config dir, 0600 records, rename / delete, restart, conditional writes, the per-element merge), `board:` paths in the text tools, the Markdown preview (raw HTML never run, safe links), the scene model (primitives, every wireframe-kit component without overlaps, arrows after their ends, Mermaid's elements, read-as-text, changes by id), `draw_on_board` (narration first, element by element, held while paused, faster at 2×, interrupted and saved partly), moving / relabelling / erasing by id (unknown ids change nothing), `read_board` (text everywhere, a PNG only through the Copilot adapter), `show_board`, `create_board` / `list_boards` and the board list in prompts, exports, the wheel on boards (the hand back describing a sketch by element), element chips, the timeline's scenes and `show_board` outline
  - the workspace chooser: absolute normalized paths (never in `.git`), folder names, branch suggestions, listing folders (repositories marked), New folder (with `git init`), worktrees (made from a base; every error — an existing branch or folder, a bad base or name, no commits — leaves nothing behind), the hub starting a session in a new worktree (or undoing it), the recent workspaces, the folder API
  - the first run: Copilot, then Claude, then an LLM API picked; a detected backend skipping the Agent step
  - the local token, host names and origins: the page carries the token; a cross-origin or token-less WebSocket refused; a DNS-rebinding host refused; the APIs need the token
  - the agent choice: the config store (0600/0700, keys only when remembered), env precedence, readiness detection, the Agent API (same-origin JSON only, masked keys), backend switching
  - the LLM API mode: each protocol's request and reply conversion, retries and error text, URLs and headers per preset, and the loop with a stub model (order, argument errors, aborts, continuity); **integration tests running the real loop over HTTP against fake Anthropic, OpenAI-compatible and Gemini servers** (tools in order, file typed, the rewind hold, Stop and continuation, an interruption mid-edit)
  - the Claude and OpenAI adapters with stub SDKs (tool gating, aborts, history), and **integration tests with the real Claude Agent SDK and OpenAI Agents SDK** against local fake Anthropic and OpenAI servers (`tests/fakes/`): Messages, Responses, Chat Completions and Azure routes, held reads while rewound, interrupts and conversation continuity
- **E2E (Playwright):**
  - take the wheel (`e2e/wheel.spec.ts`): after the current step ("Handing over after this step…", the step completes), the agent held (nothing reaches it, no thinking card), rewind off, editing with autosave and "Saved", navigator chapters and marks, creating a file from the switcher, the note and ⌘/Ctrl+Enter, the NOT RUN summary reaching the driver and the driver carrying on; Take it now; an idle agent prompted; a file changed on disk under a draft (the draft kept, Keep mine, Take disk, the hand back refused until resolved, then waiting for the last save); two tabs (read-only watcher, a reload keeps driving, closing hands back after the grace period)
  - feedback round 1 (`e2e/feedback.spec.ts`): the card, narration before typing, the countdown and the file-switch interstitial (and their replay, and the settings that turn them down); change marks against each baseline, the inline diff, the deletion marker's tooltip, next change, the ruler, and marks after a reload; chapter segments with hover cards, the Changes pane, the header and seeking from an edit; a replacement typing only `count` twice (checked on the wire); the voice only at 1× and subtitles only at 1.25×, 0.75× and 2×; every utterance in the chosen voice (before the voice list loads, live, and replayed after a rewind); the thinking card with the reasoning summary; the ask box growing to 8 lines with chips above; the voice order, the voice lab and the remembered voice
  - the focus layout and panes (persisted, overlaying when narrow), the centred card (the agent's sentence, my message, my message on the thinking card, the caret kept clear of it), recent files in the quick switcher (kept after a reload), find in file (⌘F, Esc back to the ask box)
  - the command chip opening the Tools pane
  - the player: pause and play, the speed stepper, start of this edit (and twice), next edit, live, the Option keys, a 1× replay re-speaking past sentences
  - the driver waiting while behind: no tool result, no file written, no input to the driver, then continuing; a rewind pending until a command finishes; a closed page releasing the driver
  - a rewound question carrying the viewing block, selection chips (including a past version)
  - `run_command` refusal, and the files a command changed shown as steps
  - the ask box pausing, interrupting and resuming; the file explorer (⌘P / Ctrl+P: the tree, folders, search, open by click and by Enter, recent files kept after a reload) and Follow file; Follow scroll (scrolling with the driver, still on after a hand scroll, off only by its button and remembered, back on jumping to the driver); nothing scrolling the editor while paused — seeks, ↺, the timeline, the Changes pane, going live; the two-row header wrapping on a phone
  - no speech input (no mic, hands-free or dictate controls; text typed into the box as a dictation tool would pauses and sends), a browser without speech synthesis
  - sessions (`e2e/sessions.spec.ts`, its own server and an isolated `HOME`): two sessions running at once in two tabs, typing or rewinding in one never holding the other, only the focused tab speaking; the home listing both with their status; rename; a **server restart** → both listed as Ended, resume restoring Chat and its files and continuing the conversation; the Sessions menu; delete keeping the workspace
  - the workspace (`e2e/workspace.spec.ts`): Browse… into a folder (repositories marked), Up, Use this folder, Recent; New folder… with git init; a repository's new git worktree (the branch and worktree made, the session running there, the branch listed)
  - design boards (`e2e/boards.spec.ts`, one test per acceptance test AT-1…AT-18; and `e2e/sessions.spec.ts` for boards shared by a folder's sessions and kept across a restart): the Boards pane, Notes with the Mermaid preview, the agent typing a plan, Excalidraw loaded only with a Sketch board (no CDN), drawing and persisting, Mermaid drawn element by element after the narration, the wireframe kit, pause and 2×, edits by id, `read_board` with a real PNG, rewinding boards, Follow file, drawing taking the wheel and the hand back, element and line chips, `show_board`, exports
  - the first-run Agent step (`e2e/agent.spec.ts`, isolated `HOME`): the detected agent skipping the step ("Detected"), the LLM API / Agent SDK choice, readiness badges and fix hints, pre-selection (a new user just presses Start and the detected Claude Agent SDK drives a whole session against a fake Anthropic API), Test connection listing models and showing real errors (bad key, bad URL), the remembered choice after a reload, the Settings-pane selector switching to Gemini for a second session, a full session driven by the OpenAI Agents SDK, and no API key in any WebSocket message, HTTP response or the page HTML
- **Real smoke (`npm run smoke:real`):**
  - Starts the server with the real Copilot driver, and drives it over the WebSocket like the browser does (simulated TTS, 120 chars/s).
  - Interrupts the first edit, and answers any question.
  - Then **rewinds in the middle of the next edit for 6 s**, and asserts that nothing was shown, returned, run or written while behind.
  - Also checks the paced edits, the interruption and its spoken answer, the files, `node --test` passing, that built-in reads went through the gate, that edits came with titles from the model's `title` parameter, and that a replacement typed only what differs (the task ends with a small rename).
  - The model is the server's default; override it with `SMOKE_MODEL`. The latest run is in [`docs/smoke-real-transcript.md`](docs/smoke-real-transcript.md).

### Notes on the Copilot SDK (pinned to 1.0.34)

- **`COPILOT_CLI_PATH` must be unset.** If it points at a newer Copilot CLI, the SDK fails with a protocol version mismatch. Kaksin removes it from its own environment, so the bundled runtime is used.
- **Session config:**
  - `availableTools`: `view`, `glob`, `grep`, Kaksin's own tools, and the backend's own tools it routes (`bash`, `edit`, `create`, `apply_patch`, `web_fetch`, `web_search`, `task`, MCP tools)
  - `skipCustomInstructions`, `enableSkills: false`, `enableSessionStore: false` and `mcpServers: {}` keep your global MCP servers, skills and instruction files out of the driver.
  - `systemMessage: { mode: "append" }` carries the driver rules.
  - The custom tools use `skipPermission: true`.
  - The `onPreToolUse` / `onPostToolUse` / `onPostToolUseFailure` hooks and the `onPermissionRequest` handler gate reads.

## Limitations

- **Voice quality depends on the browser.** Chrome's voices are best; on macOS, Safari hides the Premium and Enhanced voices. Neural or cloud voices aren't built in.
- **Edit transitions add time:** a pause between edits (1.2 s by default) and the narration before typing. Turn them down in Settings, or raise the speed.
- **"Edit n of m" counts the edits so far:** at live the latest edit is "of" itself; the totals grow as the session goes on.
- **Change marks after a server restart** start from the file as it was when the session was reopened (the baselines are kept in memory, not stored).
- **A rewound sentence replays from its start when you go live.** Chrome's pause and resume for speech is unreliable, so the live voice is cut and replayed instead.
- **A forgotten rewind holds the driver indefinitely.** The behind chip and the status label make it visible.
- **The timeline lives in memory** and grows with the session; a reload starts it empty. It records only frames this browser saw.
- **A read whose result never reaches the post-tool-use hooks** (the runtime reports some denials and timeouts without them) holds rewinds for at most 20 s, or until the turn ends. Taking the wheel still waits for it (until the turn ends).
- **The LLM API mode, Claude and OpenAI weren't run against the live APIs** during development (no keys were available); they're tested against local fakes of each API. Please report what differs.
- **Small or local models may not follow the driver rules** (whole files at once, no narration, no tool calls). See [the caveats](#backend-differences-and-caveats).
- **Switching the agent applies to the next session**, not the running one.
- **Taking the wheel edits files, it doesn't delete or rename them**, and only one tab drives at a time. A save re-reads the file just before replacing it, but that re-read and the rename are two system calls: an outside write landing in between (microseconds) is lost. Your edits since taking the wheel reach the agent as a summary with diffs capped at 200 lines; beyond that it has to re-read the files (it's told to).
- **One user.** Kaksin serves `localhost` for you alone. Several tabs on the *same* session mirror it, and any of them holding the driver holds it for all (other sessions are unaffected).
- **A resumed session's timeline starts empty**: rewinding reaches back only to when you reopened it; earlier history is in Chat.
- **Resuming depends on the backend keeping its session:** Copilot and Claude Code keep theirs on disk in their own folders; if one is gone, Kaksin falls back to a summary (the driver then knows what happened, but not every detail).
- **The editor is read-only for you** — except while you've [taken the wheel](#take-the-wheel). Otherwise you steer with words, selections and the player.
- **Design boards:** the agent draws element by element (strokes aren't animated); converting Mermaid and rendering a sketch's PNG or SVG need the session open in a browser (`read_board` then says "snapshot unavailable"); only the Copilot SDK backend gets the picture; two sessions editing one sketch at the same moment merge per element (the last write wins), a note conflicts. The agent can't rename or delete boards.
- **`run_command` isn't sandboxed**, beyond the guard, the before/after snapshot (every changed file shown as a step), the workspace folder and the [command time limit](#safety). Neither is the backends' own shell.

The same experience is also available as a tile in Workstreams.

## License

[MIT](LICENSE)
