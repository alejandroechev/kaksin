# PairPilot

**Voice-first pair programming where the AI drives and you navigate.**

🌐 **Website:** https://alejandroechev.github.io/pairpilot/

PairPilot's driver is an AI model at the keyboard, reached one of two ways: the **LLM API** mode talks to a provider's API directly — **just an API key** (Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, Azure OpenAI) **or a local model** (Ollama, LM Studio), no SDK — or an **Agent SDK** drives: **GitHub Copilot** (via the [Copilot SDK](https://www.npmjs.com/package/@github/copilot-sdk)), **Claude** (via the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk), on the Anthropic API, Amazon Bedrock or Google Vertex AI) or **any OpenAI model** (via the [OpenAI Agents SDK](https://www.npmjs.com/package/@openai/agents), on OpenAI, Azure OpenAI or an OpenAI-compatible server such as Ollama, LM Studio or OpenRouter). You pick it on the start screen; see [Choose your agent](#choose-your-agent). It types code into a shared editor **at human pace** — character by character — while **explaining out loud** what it's doing and why. Its words appear as **subtitles over the code**. You watch, listen, and steer from one **ask box**: the first keystroke (or word you dictate) pauses the driver, Enter interrupts it with your question and resumes. A **video-player bar** lets you pause, step back through what you missed, scrub the timeline and replay it — and while you look back, **the driver waits**. Select code to attach it to your next message.

![Typing with subtitles](docs/screenshots/02-typing-with-subtitles.png)

| Start | Rewound, with the timeline's markers |
| --- | --- |
| ![Start](docs/screenshots/01-start.png) | ![Rewound](docs/screenshots/03-rewound-timeline.png) |
| **Selection chips in the ask box** | **Tools pane (terminal + tool calls)** |
| ![Selection chips](docs/screenshots/04-selection-chips.png) | ![Tools pane](docs/screenshots/06-pane-tools.png) |
| **Chat pane** | **Settings pane** |
| ![Chat pane](docs/screenshots/05-pane-chat.png) | ![Settings pane](docs/screenshots/07-pane-settings.png) |
| **Sessions home** | |
| ![Sessions home](docs/screenshots/10-sessions-home.png) | |

## Requirements

- **Node 22+**
- **One way to reach a model** (or none, for the scripted demo) — any of:
  - **LLM API (simplest):** an API key from Anthropic, OpenAI, Google Gemini, OpenRouter, Groq or Azure OpenAI — or Ollama / LM Studio running locally, no key at all.
  - **GitHub Copilot:** the Copilot CLI logged in on this machine, with a Copilot subscription.
  - **Claude Agent SDK:** an Anthropic API key, or Claude on Amazon Bedrock or Google Vertex AI.
  - **OpenAI Agents SDK:** an OpenAI API key, an Azure OpenAI deployment, or an OpenAI-compatible server (Ollama, LM Studio, OpenRouter, Groq, vLLM…).

  See [Choose your agent](#choose-your-agent) for the setup of each.
- **Google Chrome** for voice (Web Speech API for speech recognition and synthesis). Other browsers work without voice: you'll see a banner, and you type instead.

## Quick start

```bash
npm install
npm start          # builds the UI, serves http://localhost:4317 and opens it in your browser
```

0. **Coming back?** The first screen is the **sessions home**: your recent sessions with their status — **Resume** one, or press **New session** (see [Sessions](#sessions)).
1. **The first time, pick your agent.** The start screen opens the **Agent** step with whatever already works on this machine pre-selected — a Copilot login, an API key in your environment, a running Ollama or LM Studio — so usually you just press Start (see [Choose your agent](#choose-your-agent)). If nothing is set up, the **scripted demo** is selected, so you can try PairPilot right away.
2. Type (or hold **Hold to dictate**) **what to build**. Optionally pick a workspace folder (default: a new `~/PairPilotWorkspace/<timestamp>`) and a model.
3. Press **Start pairing**. The driver greets you, then works in small steps: it types, explains, runs commands, and asks you at decision points.

Environment variables: `PAIRPILOT_PORT` (default 4317), `PAIRPILOT_NO_OPEN=1` (don't open a browser), `PAIRPILOT_WORKSPACE_ROOT` (the parent folder for new workspaces), `PAIRPILOT_MAX_RUNNING` (how many sessions may have a live driver at once, default 4), and the [agent variables](#environment-variables) (`PAIRPILOT_AGENT`, `PAIRPILOT_PROVIDER`, `PAIRPILOT_MODEL`, `PAIRPILOT_BASE_URL`, …).

## Choose your agent

![The Agent step on first run](docs/screenshots/09-agent-step.png)

The first choice is plain: **LLM API** (just an API key or a local model) or **Agent SDK** (GitHub Copilot, Claude Agent SDK, OpenAI Agents SDK) — or the scripted demo. Every option gets the **same** system prompt, the same five PairPilot tools (`say`, `type_code`, `replace_code`, `run_command`, `ask_navigator`), the same read-only file tools, and the same [safety rules](#safety) — no write or shell built-ins, reads gated at live, nothing happening while you're rewound.

#### Which should I pick?

| If you have… | Pick | Why |
| --- | --- | --- |
| An API key (Anthropic, OpenAI, Gemini, OpenRouter, Groq, Azure) | **LLM API** | Simplest: paste the key, press Start. No SDK, no extra runtime; PairPilot runs the agent loop itself. |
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

The first time you open PairPilot (no saved choice and no `PAIRPILOT_AGENT`), the start screen opens the **Agent** step:

1. **How should PairPilot reach a model?** — **LLM API** (just an API key or a local model), **Agent SDK** (then GitHub Copilot, Claude Agent SDK or OpenAI Agents SDK), or **Scripted demo**. Each shows a **Ready** / **Not ready** badge.
2. **Provider** — LLM API presets (Anthropic, OpenAI, Gemini, Ollama, LM Studio, OpenRouter, Groq, Azure, other OpenAI-compatible) carry their base URL and a recommended model, so you only paste a key. Each card says what was detected; the selected one, when it isn't ready, gives a one-line fix, and, when it isn't ready, a one-line fix ("Set `OPENAI_API_KEY`, or paste a key from platform.openai.com → API keys").
3. **Credentials / endpoint** — only the fields that provider needs (API key, base URL, Azure endpoint and API version, AWS region, Google Cloud project and region). Values from the environment are filled in; a key from the environment shows only masked (`••••3f9a (from ANTHROPIC_API_KEY)`).
4. **Model** — **Test connection** lists the provider's models (pick one, or type any id); a failure shows the provider's own error text (`401 Incorrect API key provided`, `Connection error`…).

PairPilot **detects what's ready and pre-selects the best option**, in this order: a Copilot CLI login that already works → an API key in the environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `AZURE_OPENAI_*`), used through the LLM API mode → a running **Ollama** (`:11434`) or **LM Studio** (`:1234`) → other ready SDK options (Claude on Bedrock / Vertex). So a new user with only `OPENAI_API_KEY`, or only Ollama, just presses **Start pairing**. If nothing is ready, the scripted demo is selected so Start works anyway, and the step stays open on later runs until you choose a real model. **Detect again** re-checks after you set something up; **Setup guide** links to the matching section below.

**Use this agent** (or **Start pairing** on the first run) saves the choice in `~/.pairpilot/config.json`. It applies to the **next session**; change it any time from the start screen (**Change**) or the **Settings** pane (**Driver**).

### LLM API

PairPilot's own agent loop, over each provider's HTTP API with plain `fetch` — no SDK, no extra runtime. It sends the conversation and the tool schemas, runs the model's tool calls **one at a time** through the same ToolHost as every backend (pacing, interruptions, the rewind hold), sends the results back, and repeats until the model stops calling tools. Three protocols cover every provider: the **Anthropic Messages API**, **OpenAI Chat Completions** (OpenAI, Azure and every OpenAI-compatible server) and the **Google Gemini API**. Test connection lists the provider's models; the default is the first recommended model the provider lists.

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
| **Other OpenAI-compatible** | Base URL (+ key if needed) of Together, vLLM, LiteLLM, a proxy… | `PAIRPILOT_BASE_URL`, `PAIRPILOT_API_KEY` | the first listed |

Headless examples:

```bash
PAIRPILOT_AGENT=api PAIRPILOT_PROVIDER=gemini GEMINI_API_KEY=… npm start
PAIRPILOT_AGENT=api PAIRPILOT_PROVIDER=ollama PAIRPILOT_MODEL=qwen2.5-coder:14b npm start
PAIRPILOT_AGENT=api PAIRPILOT_PROVIDER=openrouter PAIRPILOT_MODEL=openai/gpt-5 OPENROUTER_API_KEY=… npm start
PAIRPILOT_AGENT=api PAIRPILOT_PROVIDER=compatible PAIRPILOT_BASE_URL=http://gpu-box:8000/v1 PAIRPILOT_MODEL=qwen3-coder npm start
```

- **Errors** show the provider's own message (`Google Gemini API 400: API key not valid…`, `Ollama 404: model 'x' not found`, `Connection error: could not reach http://localhost:11434/v1`). `429` and `5xx` answers are retried twice with backoff (honouring `Retry-After`).
- **Timeouts:** none on PairPilot's side while a tool waits for you (paused, rewound, answering); each model request may take up to 10 minutes (local models can be slow).
- **Interrupting:** Enter mid-edit returns `INTERRUPTED` (with your words and the partial edit) to the model as usual; Stop aborts the in-flight request, answers any pending tool calls `ABORTED`, and the conversation continues with your next message.
- **Ollama's context window** defaults to a few thousand tokens, too small for the instructions, tools and a growing conversation: start it with `OLLAMA_CONTEXT_LENGTH=32768 ollama serve` (or set `num_ctx` in a Modelfile).

### GitHub Copilot

- **Prerequisites:** a GitHub Copilot subscription and the [Copilot CLI](https://docs.github.com/copilot/how-tos/set-up/install-copilot-cli) installed.
- **Setup:** run `copilot`, then `/login`, once. PairPilot uses the SDK's bundled runtime with that login: no key to paste.
- **Model:** any model your plan offers; the default is `claude-opus-5.5` if available, otherwise the first one listed.
- **Headless:** `PAIRPILOT_AGENT=copilot PAIRPILOT_MODEL=gpt-5.5 npm start`.
- If the badge says *Not ready*, the detail shows the runtime's error (not logged in, no subscription…). `COPILOT_CLI_PATH` is ignored (see [the SDK notes](#notes-on-the-copilot-sdk-pinned-to-1034)).

### Claude Agent SDK

PairPilot runs the [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview), which ships its own **Claude Code runtime** (a platform-specific binary installed by `npm install`, run as a child process). Your own Claude Code settings, `CLAUDE.md` files, MCP servers and skills are **not** loaded.

- **Anthropic API**
  1. Create a key at [console.anthropic.com](https://console.anthropic.com/) → **API keys** (needs a funded account).
  2. Paste it in the Agent step, or `export ANTHROPIC_API_KEY=sk-ant-…` before `npm start`.
  3. **Test connection** lists your models (e.g. `claude-sonnet-5-5`).
  - **Custom base URL:** the optional **Base URL** field (or `ANTHROPIC_BASE_URL`) points the Anthropic provider at an LLM gateway or proxy that speaks the Anthropic Messages API.
  - Headless: `PAIRPILOT_AGENT=claude PAIRPILOT_PROVIDER=anthropic ANTHROPIC_API_KEY=sk-ant-… npm start`
- **Amazon Bedrock**
  1. Enable the Claude models in the Bedrock console for your account and region.
  2. Configure AWS credentials as you would for the AWS CLI: `aws configure`, `aws sso login --profile …` with `AWS_PROFILE`, `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`, or a Bedrock API key in `AWS_BEARER_TOKEN_BEDROCK`.
  3. Set the region in the Agent step or `AWS_REGION=us-east-1`.
  - Models: the aliases `sonnet`, `opus`, `haiku`, or a Bedrock model / inference-profile id. Bedrock models aren't listed by Test connection; credentials are checked when the session starts.
  - Headless: `PAIRPILOT_AGENT=claude PAIRPILOT_PROVIDER=bedrock AWS_REGION=us-east-1 AWS_PROFILE=dev npm start` (`CLAUDE_CODE_USE_BEDROCK=1` also selects Bedrock).
- **Google Vertex AI**
  1. Enable the Claude models in Vertex AI Model Garden for your project.
  2. `gcloud auth application-default login` (or set `GOOGLE_APPLICATION_CREDENTIALS` to a service-account file).
  3. Set the project and region in the Agent step, or `ANTHROPIC_VERTEX_PROJECT_ID=my-project CLOUD_ML_REGION=us-east5` (or `global`).
  - Models: `sonnet`, `opus`, `haiku` or a Vertex model id; not listed by Test connection.
  - Headless: `PAIRPILOT_AGENT=claude PAIRPILOT_PROVIDER=vertex ANTHROPIC_VERTEX_PROJECT_ID=my-project CLOUD_ML_REGION=us-east5 npm start` (`CLAUDE_CODE_USE_VERTEX=1` also selects Vertex).

### OpenAI Agents SDK

PairPilot runs the [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) in-process. It has no file tools of its own, so PairPilot gives it read-only `view`, `glob` and `grep` confined to the workspace (gated like the other backends' reads). Tracing is turned off, so conversations aren't uploaded to OpenAI's trace viewer.

- **OpenAI**
  1. Create a key at [platform.openai.com](https://platform.openai.com/) → **API keys**.
  2. Paste it, or `export OPENAI_API_KEY=sk-…`. Uses the **Responses API**; the optional **Base URL** (`OPENAI_BASE_URL`) points it at a proxy.
  3. Test connection lists the chat models; without a choice PairPilot prefers `gpt-5.5`, then `gpt-5`, when listed.
  - Headless: `PAIRPILOT_AGENT=openai PAIRPILOT_PROVIDER=openai PAIRPILOT_MODEL=gpt-5.5 OPENAI_API_KEY=sk-… npm start`
- **Azure OpenAI**
  1. In the Azure portal, deploy a model in your Azure OpenAI (or AI Foundry) resource.
  2. From **Keys and Endpoint**, enter the **endpoint** (`https://my-resource.openai.azure.com`) and **key** — or set `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_API_KEY`.
  3. **Model = your deployment name.** The **API version** defaults to `2024-10-21` (`OPENAI_API_VERSION` overrides it). Test connection checks the endpoint and key; Azure doesn't list deployments. Uses Chat Completions.
  - Headless: `PAIRPILOT_AGENT=openai PAIRPILOT_PROVIDER=azure PAIRPILOT_MODEL=my-gpt-deployment AZURE_OPENAI_ENDPOINT=https://my-resource.openai.azure.com AZURE_OPENAI_API_KEY=… npm start`
- **OpenAI-compatible base URL** (Chat Completions with tool calling)
  - **Ollama:** `ollama pull qwen2.5-coder:14b` (or another model with tool support), keep `ollama serve` running; base URL `http://localhost:11434/v1`, no key. Detected automatically.
  - **LM Studio:** load a model with tool support and start the local server; base URL `http://localhost:1234/v1`, no key. Detected automatically.
  - **OpenRouter:** base URL `https://openrouter.ai/api/v1`, key from openrouter.ai → Keys, model like `anthropic/claude-sonnet-5.5` or `openai/gpt-5.5`.
  - **Groq, Together, vLLM, LiteLLM…:** their OpenAI-compatible base URL, key and model id.
  - Headless: `PAIRPILOT_AGENT=openai PAIRPILOT_PROVIDER=compatible PAIRPILOT_BASE_URL=http://localhost:11434/v1 PAIRPILOT_MODEL=qwen2.5-coder:14b npm start` (a key goes in `PAIRPILOT_API_KEY`).

### Environment variables

| Variable | Meaning |
| --- | --- |
| `PAIRPILOT_AGENT` | `api` (the LLM API mode), `copilot`, `claude`, `openai` or `fake` (the scripted demo). Overrides the saved choice for this run and skips the first-run step. |
| `PAIRPILOT_PROVIDER` | With `api`: `anthropic`, `openai`, `gemini`, `ollama`, `lmstudio`, `openrouter`, `groq`, `azure` or `compatible` (default: the first whose key is set, else `ollama`). With an SDK: `github`, `anthropic`, `bedrock`, `vertex`, `openai`, `azure` or `compatible`. |
| `PAIRPILOT_MODEL` | The model (Azure: the deployment name). |
| `PAIRPILOT_BASE_URL` | Base URL for the selected provider (any but Azure, Bedrock, Vertex and Copilot), for this run (not saved). |
| `PAIRPILOT_API_KEY` | Key for the `compatible` provider. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | Anthropic API. |
| `AWS_REGION` / `AWS_PROFILE` / `AWS_*`, `CLAUDE_CODE_USE_BEDROCK=1` | Amazon Bedrock. |
| `ANTHROPIC_VERTEX_PROJECT_ID`, `CLOUD_ML_REGION`, `CLAUDE_CODE_USE_VERTEX=1` | Google Vertex AI. |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | OpenAI. |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | Google Gemini (LLM API). |
| `OPENROUTER_API_KEY`, `GROQ_API_KEY` | OpenRouter, Groq (LLM API). |
| `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `OPENAI_API_VERSION` | Azure OpenAI. |
| `PAIRPILOT_CONFIG_DIR` | Where the config and the stored sessions live (default `~/.pairpilot`). |
| `PAIRPILOT_MAX_RUNNING` | How many sessions may have a live driver at once (default 4). |
| `PAIRPILOT_DETECT_LOCAL=0`, `PAIRPILOT_SKIP_COPILOT_DETECT=1` | Don't probe for Ollama / LM Studio, or for a Copilot login. |

Precedence: `PAIRPILOT_*` at startup, then what you chose in the UI (saved), then the provider's own environment variables. A key typed in this run wins over a remembered one, which wins over the environment.

### Where your choice and keys are stored

- `~/.pairpilot/config.json` holds the SDK, provider, model and each provider's non-secret settings (base URL, endpoint, region…). The directory is created with mode `0700` and the file `0600` (readable only by you); a too-open existing file is tightened.
- **API keys are saved only if you tick "Remember key".** Otherwise a typed key stays in the server's memory until PairPilot stops. Keys from environment variables are never copied to the file.
- **Keys never go to the browser:** the page only ever receives a masked form (`••••` + the last 4 characters) and where it comes from; WebSocket messages, HTTP responses and the page HTML never contain one (an E2E test checks it). Keys aren't logged.
- The server listens on `127.0.0.1` only, and the endpoints that change the agent accept only same-origin JSON requests.
- To forget everything, delete `~/.pairpilot/config.json`.

### Backend differences and caveats

- **Tool calls can wait a long time.** A PairPilot tool call blocks while you're paused, rewound or answering a question. the Copilot SDK waits for PairPilot's tool handlers; the Claude backend sets the MCP tool and hook timeouts to 24 hours; OpenAI Agents SDK function tools have none (each model request still has the `openai` client's 10-minute timeout).
- **Interrupting** aborts the turn on every backend (Copilot `session.abort()`, Claude Code `interrupt()`, an `AbortController` on the OpenAI run and on the LLM API mode's request). The conversation **continues** into your next message: Claude keeps one Claude Code session per PairPilot session; the OpenAI backend carries the history, answering any tool call the abort cut off with `ABORTED`.
- **Built-in reads** (`view` / `glob` / `grep`, or Claude's `Read` / `Glob` / `Grep`) are approved only at live and confined to the workspace; their results are handed back only at live. Claude's `Bash`, `Write`, `Edit`, web, task and todo tools are disallowed; the OpenAI backend has only the tools PairPilot gives it.
- **Small and local models** (LLM API with Ollama / LM Studio, or any small model) may ignore the pacing rules: dump a whole file in one `type_code`, skip the spoken explanations, call tools in parallel (PairPilot serializes them) or fail to call tools at all. Larger coding models with solid tool calling work best.
- **Costs:** the LLM API mode (except local models) and the Claude and OpenAI backends bill tokens to your account; every step re-sends the conversation, so long sessions add up. Copilot uses your plan's requests.
- **Bedrock, Vertex and Azure** can't list their models in Test connection: type the alias, model id or deployment name.
- **Validation:** the Copilot backend is checked against the real service (`npm run smoke:real`). The Claude and OpenAI backends are tested with their **real SDKs**, and the LLM API mode with its real loop and HTTP client, against local fake Anthropic, OpenAI-compatible and Gemini servers — not against the live APIs.

## Sessions

![The sessions home](docs/screenshots/10-sessions-home.png)

Every pairing session is saved, and several can run at once.

- **The sessions home** is the first screen once you have sessions (`/`): each one with its title, workspace, driver and model, a status badge — **Running**, **Waiting for you** (the driver asked something), **Idle**, or **Ended** (its driver isn't live; it comes back when you speak to it) — and its last activity. **Resume** opens it in this tab, **Open in new tab** in another, **Rename** edits the title in place (it starts as the task's first line), **End** closes a live driver (freeing a slot; it resumes later), **Delete** asks first and removes the session — never its workspace files. With more than 8 sessions, a search box filters them by title, folder, driver or model. **New session** leads to the start screen and the Agent step.
- **Each session has its own page** (`/s/<id>`), so you can bookmark it, reload it, or open several in different tabs. The browser tab's title shows the session and its status (a ● when it's waiting for you). The **⋯ menu** in the tabs bar lists your other sessions with their status, plus **All sessions** and **New session**.
- **Several at once, isolated.** Each session has its own driver, transcript, files and player. Typing in one session's ask box, or rewinding it, holds only that session's driver; the others keep going. A session keeps running when no tab shows it (it's never held by a tab that left); open it again to catch up — Chat has everything, and the live file is shown as it is now.
- **Only the tab you're looking at speaks.** When two sessions talk at once, the focused, visible tab speaks; the others show subtitles only (and their drivers pace by reading time). Switching tabs hands the voice over.
- **At most 4 sessions have a live driver** (`PAIRPILOT_MAX_RUNNING`). Starting or resuming another ends the idle one with the oldest activity (it resumes when used again); if all are busy, you get a message asking you to end one on the home or wait.

**Resuming.** Open a saved session (for example after restarting PairPilot) and its **Chat transcript, files (as tabs) and settings** come back, with a small "Resumed — earlier history is in Chat" note; the rewind timeline starts empty (it's in memory only, as before). The driver is re-created when you next speak, and continues the same conversation:

| Driver | How it resumes |
| --- | --- |
| GitHub Copilot | The Copilot SDK resumes its session by id (`resumeSession`), with the driver rules and PairPilot's tools re-supplied. |
| Claude Agent SDK | Claude Code resumes its session by id (`resume`); Claude Code keeps sessions in its config folder (`~/.claude/projects`, or `CLAUDE_CONFIG_DIR`). |
| OpenAI Agents SDK | PairPilot stores the conversation history and passes it back. |
| LLM API | PairPilot stores the conversation (including providers' own content, such as Gemini's thought signatures) and sends it again. |
| Scripted demo | It continues with replies (the script doesn't restart). |

A tool call that was cut off (by Stop, or by quitting mid-step) is answered `ABORTED` so the conversation stays valid. If a driver can't resume — its session expired or was deleted, the stored history was too large, or the backend changed — PairPilot starts a fresh one, gives it a compact summary of the transcript and the workspace's files with your next message, and says so in Chat.

**Where they're stored.** `~/.pairpilot/sessions/<id>.json` (folder `0700`, files `0600`, written atomically): title, timestamps, workspace path, driver (SDK, provider, model — never an API key), task, the transcript (last 1,000 entries), the files being worked on, status, speed and mute, and the resume handle (a session id, or the conversation history, up to 4 MB). Unreadable files are skipped with a warning. **Privacy:** transcripts — including what you said and the code discussed — are stored locally in plain text, readable only by your user. Delete a session from the home (or delete its file) to remove it; delete `~/.pairpilot/sessions` to remove them all.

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
- **⋯ menu:** lists the workspace's files to open, your other sessions (with their status), **All sessions** and **New session**.
- **Chat pane:** the full transcript, including warnings.
- **Tools pane:** the terminal output, and every tool call with its result.
- **Settings pane:** voice (novelty voices filtered out), speech rate (0.7–1.6), mute, base typing speed, the **driver** (the same Agent step as the start screen), model (both apply to the next session), hands-free dictation and the workspace path.
- **Pane layout:** one pane opens at a time and pushes the editor narrower; it overlays the editor in windows narrower than 760 px. The open pane is remembered across reloads.

## Safety

- **The driver can't change files with commands.** Every file change must be typed with `type_code` or `replace_code`, so you watch it happen.
  - The system prompt and the `run_command` description forbid writing files with commands, "not even if the navigator asks".
  - A **command guard** refuses file-writing commands **without running them**: `touch`, `rm`, `mv`, `cp`, `mkdir`, `sed -i`, `>`/`>>` redirections, `tee`, `git checkout/restore/apply/…`, `find -delete`, and inline scripts that write files. Redirecting to `/dev/null` and `2>&1` are allowed. The driver receives `REFUSED: … was NOT run`, and a warning shows in Chat.
  - The guard is a guard for an honest agent, not a sandbox. Every command is followed by a **before/after snapshot of the workspace**. Any file a command changed anyway raises a **warning chip** under the subtitles and adds a `WARNING` naming the files to the tool result.
- **Built-in tools are limited** to the read-only `view`, `glob` and `grep` (Claude: `Read`, `Glob`, `Grep`; OpenAI: PairPilot's own workspace-confined versions), plus PairPilot's five tools. Everything else is unavailable, on every backend.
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
    HUB["Hub<br/>sessions by id · /ws?session=<id><br/>running limit · /api/sessions"]
    ROOM["Room (one per session)<br/>its browsers' holds · speech to the focused tab<br/>transcript · work files"]
    GATE["PauseGate (per session)<br/>effect tokens (step/write/command/read)"]
    SES["PairSession + InterruptRouter<br/>start · resume (handle or summary)"]
    STORE[("SessionStore<br/>~/.pairpilot/sessions/<id>.json")]
    TH["ToolHost<br/>say · type_code · replace_code<br/>run_command (guard + snapshot) · ask_navigator"]
    SVC["AgentService<br/>Agent step API · detection<br/>~/.pairpilot/config.json"]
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
  PL --> ED & SUB & TTS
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
  CP -- "view / glob / grep<br/>(start and result wait for live)" --> FS
  CC -- "Read / Glob / Grep<br/>(gated by hooks)" --> FS
  OA -- "view / glob / grep<br/>(gatedRead)" --> FS
  AA -- "view / glob / grep<br/>(gatedRead)" --> FS
```

- **Many sessions, one server.** The `Hub` keeps the sessions (`Room`s) by id and the browsers attached to each: a page at `/s/<id>` connects to `/ws?session=<id>`; `/` (the home and the start screen) connects without one and gets the session list. Each `Room` has its own `PauseGate` (so a hold or rewind is scoped to its session), `PairSession`, speech, status, transcript, work files and live document; frames go only to its browsers, and speech only to those that may speak (`audible`). Stored sessions are loaded at startup as rooms without a live backend; the first utterance re-creates it (`PairSession.resume`: the backend's resume handle, else a fresh backend with a transcript summary). `SessionStore` writes each room's record (debounced, temp file + rename) on activity, and everything on shutdown. `DriverAgent.resumeHandle()` gives each backend's handle; `AgentCreateOptions.resume` takes it back (or throws `ResumeUnavailable`).
- **One driver interface, four backends.** `DriverAgent` (send / abort / dispose) is implemented by `ApiAgent` (the LLM API mode), `CopilotAgent`, `ClaudeAgent` and `OpenAIAgent` (plus the scripted `FakeAgent`). All share the system prompt (`systemPrompt.ts`), PairPilot's tool definitions (`toolSpecs.ts`), the read gating (`gating.ts`) and turn tracking (`turns.ts`). `AgentService` builds the chosen backend from `AgentSettings` (env + `~/.pairpilot/config.json`), serves the Agent step (`GET/POST /api/agent`, `/api/agent/test`, `/api/agent/detect`) and swaps the backend for the next session.
- **LLM API:** `apiAgent.ts` is the loop (request → tool calls run one at a time through the ToolHost → results → repeat until no tool calls; Stop = an `AbortController` on the request, pending calls answered `ABORTED`, history kept); `llmApi.ts` converts a neutral conversation to the Anthropic Messages, OpenAI Chat Completions and Gemini `generateContent` formats (echoing each provider's raw assistant content, e.g. Gemini thought signatures), with retries and the providers' own error text. Tool arguments are validated with the same zod schemas before anything runs.
- **Claude:** one streaming-input `query()` per session; PairPilot's tools run in an in-process MCP server; `Read` / `Glob` / `Grep` are gated by `PreToolUse` / `PostToolUse` hooks and `canUseTool`, with the other built-ins disallowed.
- **OpenAI:** a `run()` per navigator turn with the history carried over; function tools for PairPilot's tools; `view` / `glob` / `grep` implemented by PairPilot (`readTools.ts`) and wrapped in `gatedRead`.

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
- `src/server/agent`: the LLM API loop and protocols (`apiAgent`, `llmApi`), the Copilot, Claude, OpenAI and fake drivers, the shared prompt, tool specs, read tools, gating and turns, and the agent choice (`agentSettings`, `detect`, `service`).
- `src/server/{hub,room,session,sessionStore,app,main}.ts`.
- `src/shared`: the protocol, the agent / provider catalogue (`agents.ts`), session summaries (`sessions.ts`), the timeline and playback, the navigator context, CRLF offsets, sentences and the echo filter.
- `src/client`: the player, the editor, voice, view helpers, icons, the Agent step (`agentSetup.ts`, `agentView.ts`), the sessions home (`sessionsHome.ts`, `sessionsView.ts`) and `main.ts`.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Server with reload (`tsx watch`, :4317), plus a Vite dev server with HMR (:5173, proxies `/ws`) |
| `npm run typecheck` | `tsc --noEmit` over the server, the client, the scripts and the tests |
| `npm test` | Vitest unit tests |
| `npm run e2e` | Playwright E2E in Chromium with mocked speech APIs (run `npx playwright install chromium` once): the scripted driver, and the first-run Agent step against fake OpenAI / Anthropic servers (`e2e/agentServer.ts`); also regenerates `docs/screenshots/` |
| `npm run smoke:real` | An end-to-end run against the **real** Copilot SDK (see below) |
| `npm run smoke:resume` | A real Copilot **resume** check: a tiny task, a server restart, then "what was the task?" in the resumed session |

- **Unit tests (Vitest):**
  - pacing and the gate: tokens, chunks held while paused
  - the ToolHost: partial edits saved on interrupt, held calls that don't start, write or return; results handed back only at live; command tokens; sentence frames; guard refusals; snapshot warnings; read gating
  - the command guard: dozens of allowed and refused commands
  - snapshots, the hub's holds and rewind handshake, the default model, the prompt and the tool configuration
  - sessions: the store (0700/0600, atomic writes, corrupt files skipped, caps, debounce), the hub's isolation between sessions (holds, frames, interruptions, speech to the focused tab only), the running limit, rename / end / delete and the sessions API, restart → resume with each backend's handle, and the summary fallback when a backend can't resume
  - resume per backend: Copilot (session id → `resumeSession` with the config re-supplied, a stub client), Claude (session id → `resume`), the OpenAI Agents SDK and the LLM API (history restored, cut-off calls answered `ABORTED`, trimmed when large); **integration tests resume through the real Claude Agent SDK, the real OpenAI Agents SDK and the LLM API loop (Anthropic, OpenAI-compatible and Gemini) against the fake servers**
  - the timeline and playback, the player: handshake, replay, speeds, live clamp, ask-box pause, context on send
  - the navigator context, CRLF offsets, the view helpers and voices
  - full FakeAgent sessions
  - the agent choice: the config store (0600/0700, keys only when remembered), env precedence, readiness detection, the Agent API (same-origin JSON only, masked keys), backend switching
  - the LLM API mode: each protocol's request and reply conversion, retries and error text, URLs and headers per preset, and the loop with a stub model (order, argument errors, aborts, continuity); **integration tests running the real loop over HTTP against fake Anthropic, OpenAI-compatible and Gemini servers** (tools in order, file typed, the rewind hold, Stop and continuation, an interruption mid-edit)
  - the Claude and OpenAI adapters with stub SDKs (tool gating, aborts, history), and **integration tests with the real Claude Agent SDK and OpenAI Agents SDK** against local fake Anthropic and OpenAI servers (`tests/fakes/`): Messages, Responses, Chat Completions and Azure routes, held reads while rewound, interrupts and conversation continuity
- **E2E (Playwright):**
  - the focus layout and panes (persisted, overlaying when narrow), subtitles (sentence, my message, sticky question)
  - the command chip opening the Tools pane
  - the player: pause and play, Option keys, steps, markers, 2×/4× clamped at live, reverse, a 1× replay re-speaking past sentences
  - the driver waiting while behind: no tool result, no file written, no input to the driver, then continuing; a rewind pending until a command finishes; a closed page releasing the driver
  - a rewound question carrying the viewing block, selection chips (including a past version)
  - `run_command` refusal and the changed-files warning
  - the ask box pausing, interrupting and resuming; tabs, the ⋯ menu and Follow
  - push-to-talk and hands-free dictation into the ask box, the echo filter, an unsupported browser
  - sessions (`e2e/sessions.spec.ts`, its own server and an isolated `HOME`): two sessions running at once in two tabs, typing or rewinding in one never holding the other, only the focused tab speaking; the home listing both with their status; rename; a **server restart** → both listed as Ended, resume restoring Chat and tabs and continuing the conversation; the ⋯ switcher; delete keeping the workspace
  - the first-run Agent step (`e2e/agent.spec.ts`, isolated `HOME`): the LLM API / Agent SDK choice, readiness badges and fix hints, pre-selection (a new user just presses Start and the LLM API mode drives a whole session against a fake Anthropic API), Test connection listing models and showing real errors (bad key, bad URL), the remembered choice after a reload, the Settings-pane selector switching to Gemini for a second session, a full session driven by the OpenAI Agents SDK, and no API key in any WebSocket message, HTTP response or the page HTML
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
- **The LLM API mode, Claude and OpenAI weren't run against the live APIs** during development (no keys were available); they're tested against local fakes of each API. Please report what differs.
- **Small or local models may not follow the driver rules** (whole files at once, no narration, no tool calls). See [the caveats](#backend-differences-and-caveats).
- **Switching the agent applies to the next session**, not the running one.
- **One user.** PairPilot serves `localhost` for you alone. Several tabs on the *same* session mirror it, and any of them holding the driver holds it for all (other sessions are unaffected).
- **A resumed session's timeline starts empty**: rewinding reaches back only to when you reopened it; earlier history is in Chat.
- **Resuming depends on the backend keeping its session:** Copilot and Claude Code keep theirs on disk in their own folders; if one is gone, PairPilot falls back to a summary (the driver then knows what happened, but not every detail).
- **The editor is read-only for you.** You steer with words, selections and the player.
- **`run_command` isn't sandboxed**, beyond the guard, the snapshot warning, the workspace folder and the 120 s timeout.

PairPilot is also available as a tile in Workstreams.

## License

[MIT](LICENSE)
