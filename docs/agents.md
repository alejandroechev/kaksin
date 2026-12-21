# Choose your agent

How to pick and set up the model that drives Kaksin: the LLM API mode, the GitHub Copilot, Claude Agent and OpenAI Agents SDKs, or the scripted demo.

[← Back to README](../README.md)

## Contents

- [The options](#the-options)
- [Which should I pick?](#which-should-i-pick)
- [The first run](#the-first-run)
- [LLM API](#llm-api)
- [GitHub Copilot](#github-copilot)
- [Claude Agent SDK](#claude-agent-sdk)
- [OpenAI Agents SDK](#openai-agents-sdk)
- [Environment variables](#environment-variables)
- [Where your choice and keys are stored](#where-your-choice-and-keys-are-stored)
- [Backend differences and caveats](#backend-differences-and-caveats)

![The Agent step on first run](screenshots/09-agent-step.png)

## The options

The first choice is plain:

- **LLM API** — just an API key (Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, Azure OpenAI) or a local model (Ollama, LM Studio). No SDK.
- **Agent SDK** — one of:
  - **GitHub Copilot**, via the [Copilot SDK](https://www.npmjs.com/package/@github/copilot-sdk);
  - **Claude**, via the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk), on the Anthropic API, Amazon Bedrock or Google Vertex AI;
  - **any OpenAI model**, via the [OpenAI Agents SDK](https://www.npmjs.com/package/@openai/agents), on OpenAI, Azure OpenAI or an OpenAI-compatible server such as Ollama, LM Studio or OpenRouter.
- **Scripted demo** — no model at all.

**Every option gets the same:**

- system prompt;
- Kaksin tools: `say`, `type_code`, `replace_code`, `delete_file`, `show_file`, `run_command`, `ask_navigator`, and the [design-board tools](design-boards.md#all-the-board-tools) (`draw_on_board`, `create_board`, `list_boards`, `read_board`, `show_board`, `update_board_elements`, `delete_board_elements`, `export_board`);
- read-only file tools;
- [safety rules](safety.md): reads gated at live, nothing happening while you're rewound.

The Copilot and Claude backends also get [their own tools](guide.md#the-backends-own-tools), routed through Kaksin.

| Mode | Providers | Good for |
| --- | --- | --- |
| [LLM API](#llm-api) | Anthropic · OpenAI · Google Gemini · Ollama · LM Studio · OpenRouter · Groq · Azure OpenAI · any OpenAI-compatible server | The easiest start: any key or a local model, no SDK |
| Agent SDK: [GitHub Copilot](#github-copilot) | your Copilot subscription | Zero setup if the Copilot CLI is logged in; many models (Claude, GPT, Gemini) through one login |
| Agent SDK: [Claude Agent SDK](#claude-agent-sdk) | Anthropic API · Amazon Bedrock · Google Vertex AI (· any Anthropic-compatible base URL) | Claude models, billed to your Anthropic / AWS / Google Cloud account |
| Agent SDK: [OpenAI Agents SDK](#openai-agents-sdk) | OpenAI · Azure OpenAI · OpenAI-compatible base URL (Ollama, LM Studio, OpenRouter, Groq, vLLM…) | GPT models, Azure deployments, and local or third-party models |
| Scripted demo | built in | Trying the UI with no model and no account (it always builds the same FizzBuzz) |

## Which should I pick?

| If you have… | Pick | Why |
| --- | --- | --- |
| An API key (Anthropic, OpenAI, Gemini, OpenRouter, Groq, Azure) | **LLM API** | Simplest: paste the key, press Start. No SDK, no extra runtime; Kaksin runs the agent loop itself. |
| Ollama or LM Studio running | **LLM API** → Ollama / LM Studio | Free and private; detected automatically. Quality depends on the model (see [caveats](#backend-differences-and-caveats)). |
| A GitHub Copilot subscription | **Agent SDK** → GitHub Copilot | No key: uses your Copilot CLI login; many models through one subscription. |
| Claude on Bedrock or Vertex, or you want the vendor's own agent runtime | **Agent SDK** → Claude Agent SDK / OpenAI Agents SDK | The vendor's agent loop and conventions (Claude Code's `Read`/`Glob`/`Grep`, the Agents SDK's tool runner). |
| Nothing yet | Scripted demo | Try the whole UI; set a real model up later. |

## The first run

The first time you open Kaksin (no saved choice and no `KAKSIN_AGENT`), it **detects what's ready**.

- **If something is ready**, the start screen shows it as **Detected** and goes straight to the task. The Agent step stays closed; **Change** opens it.
- **If nothing is**, the start screen opens the **Agent** step.

### The Agent step

1. **How should Kaksin reach a model?** — **LLM API** (just an API key or a local model), **Agent SDK** (then GitHub Copilot, Claude Agent SDK or OpenAI Agents SDK), or **Scripted demo**. Each shows a **Ready** / **Not ready** badge.
2. **Provider** — LLM API presets (Anthropic, OpenAI, Gemini, Ollama, LM Studio, OpenRouter, Groq, Azure, other OpenAI-compatible) carry their base URL and a recommended model, so you only paste a key.
   Each card says what was detected. The selected one, when it isn't ready, gives a one-line fix ("Set `OPENAI_API_KEY`, or paste a key from platform.openai.com → API keys").
3. **Credentials / endpoint** — only the fields that provider needs (API key, base URL, Azure endpoint and API version, AWS region, Google Cloud project and region). Values from the environment are filled in. A key from the environment shows only masked (`••••3f9a (from ANTHROPIC_API_KEY)`).
4. **Model** — **Test connection** lists the provider's models (pick one, or type any id). A failure shows the provider's own error text (`401 Incorrect API key provided`, `Connection error`…).

### Detection order

Kaksin **detects what's ready and picks the best option**, in this order:

1. a Copilot CLI login that already works;
2. the **Claude Agent SDK** (`ANTHROPIC_API_KEY`, or Bedrock / Vertex credentials);
3. an API key in the environment (`OPENAI_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `AZURE_OPENAI_*`), used through the LLM API mode;
4. a running **Ollama** (`:11434`) or **LM Studio** (`:1234`);
5. any other ready option.

So a new user with only `OPENAI_API_KEY`, or only Ollama, just types the task and presses **Start pairing**.

- Detection starts when the server starts and is cached for the run. Copilot's check can take a few seconds; until it answers, the start screen shows **Detecting…**, and Start waits for it.
- If nothing is ready, the scripted demo is selected so Start works anyway, and the step stays open on later runs until you choose a real model.
- **Detect again** re-checks after you set something up. **Setup guide** links to the matching section below.

### Saving the choice

**Use this agent** (or **Start pairing** on the first run) saves the choice in `~/.kaksin/config.json`. It applies to the **next session**. Change it any time from the start screen (**Change**) or the **Settings** pane (**Driver**).

## LLM API

Kaksin's own agent loop, over each provider's HTTP API with plain `fetch` — no SDK, no extra runtime.

**How it works:**

1. It sends the conversation and the tool schemas.
2. It runs the model's tool calls **one at a time** through the same ToolHost as every backend (pacing, interruptions, the rewind hold).
3. It sends the results back, and repeats until the model stops calling tools.

Three protocols cover every provider: the **Anthropic Messages API**, **OpenAI Chat Completions** (OpenAI, Azure and every OpenAI-compatible server) and the **Google Gemini API**. Test connection lists the provider's models; the default is the first recommended model the provider lists.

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
- **Timeouts:** none on Kaksin's side while a tool waits for you (paused, rewound, answering). Each model request may take up to 10 minutes (local models can be slow).
- **Interrupting:** Enter mid-edit returns `INTERRUPTED` (with your words and the partial edit) to the model as usual. Stop aborts the in-flight request, answers any pending tool calls `ABORTED`, and the conversation continues with your next message.
- **Ollama's context window** defaults to a few thousand tokens, too small for the instructions, tools and a growing conversation. Start it with `OLLAMA_CONTEXT_LENGTH=32768 ollama serve` (or set `num_ctx` in a Modelfile).

## GitHub Copilot

- **Prerequisites:** a GitHub Copilot subscription and the [Copilot CLI](https://docs.github.com/copilot/how-tos/set-up/install-copilot-cli) installed.
- **Setup:** run `copilot`, then `/login`, once. Kaksin uses the SDK's bundled runtime with that login: no key to paste.
- **Model:** any model your plan offers. The default is `claude-opus-5.5` if available, otherwise the first one listed.
- **Headless:** `KAKSIN_AGENT=copilot KAKSIN_MODEL=gpt-5.5 npm start`.
- **Not ready?** The badge's detail shows the runtime's error (not logged in, no subscription…).
- `COPILOT_CLI_PATH` is ignored (see [the SDK notes](development.md#notes-on-the-copilot-sdk-pinned-to-1034)).

## Claude Agent SDK

Kaksin runs the [Claude Agent SDK](https://docs.claude.com/en/docs/agent-sdk/overview), which ships its own **Claude Code runtime**: a platform-specific binary installed by `npm install`, run as a child process.

Your own Claude Code settings, `CLAUDE.md` files, MCP servers and skills are **not** loaded.

### Anthropic API

1. Create a key at [console.anthropic.com](https://console.anthropic.com/) → **API keys** (needs a funded account).
2. Paste it in the Agent step, or `export ANTHROPIC_API_KEY=sk-ant-…` before `npm start`.
3. **Test connection** lists your models (e.g. `claude-sonnet-5-5`).

- **Custom base URL:** the optional **Base URL** field (or `ANTHROPIC_BASE_URL`) points the Anthropic provider at an LLM gateway or proxy that speaks the Anthropic Messages API.
- **Headless:** `KAKSIN_AGENT=claude KAKSIN_PROVIDER=anthropic ANTHROPIC_API_KEY=sk-ant-… npm start`

### Amazon Bedrock

1. Enable the Claude models in the Bedrock console for your account and region.
2. Configure AWS credentials as you would for the AWS CLI: `aws configure`, `aws sso login --profile …` with `AWS_PROFILE`, `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`, or a Bedrock API key in `AWS_BEARER_TOKEN_BEDROCK`.
3. Set the region in the Agent step or `AWS_REGION=us-east-1`.

- **Models:** the aliases `sonnet`, `opus`, `haiku`, or a Bedrock model / inference-profile id. Bedrock models aren't listed by Test connection; credentials are checked when the session starts.
- **Headless:** `KAKSIN_AGENT=claude KAKSIN_PROVIDER=bedrock AWS_REGION=us-east-1 AWS_PROFILE=dev npm start` (`CLAUDE_CODE_USE_BEDROCK=1` also selects Bedrock).

### Google Vertex AI

1. Enable the Claude models in Vertex AI Model Garden for your project.
2. `gcloud auth application-default login` (or set `GOOGLE_APPLICATION_CREDENTIALS` to a service-account file).
3. Set the project and region in the Agent step, or `ANTHROPIC_VERTEX_PROJECT_ID=my-project CLOUD_ML_REGION=us-east5` (or `global`).

- **Models:** `sonnet`, `opus`, `haiku` or a Vertex model id; not listed by Test connection.
- **Headless:** `KAKSIN_AGENT=claude KAKSIN_PROVIDER=vertex ANTHROPIC_VERTEX_PROJECT_ID=my-project CLOUD_ML_REGION=us-east5 npm start` (`CLAUDE_CODE_USE_VERTEX=1` also selects Vertex).

## OpenAI Agents SDK

Kaksin runs the [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) in-process.

- It has no file tools of its own, so Kaksin gives it read-only `view`, `glob` and `grep` confined to the workspace (gated like the other backends' reads).
- Tracing is turned off, so conversations aren't uploaded to OpenAI's trace viewer.

### OpenAI

1. Create a key at [platform.openai.com](https://platform.openai.com/) → **API keys**.
2. Paste it, or `export OPENAI_API_KEY=sk-…`. It uses the **Responses API**; the optional **Base URL** (`OPENAI_BASE_URL`) points it at a proxy.
3. Test connection lists the chat models. Without a choice, Kaksin prefers `gpt-5.5`, then `gpt-5`, when listed.

- **Headless:** `KAKSIN_AGENT=openai KAKSIN_PROVIDER=openai KAKSIN_MODEL=gpt-5.5 OPENAI_API_KEY=sk-… npm start`

### Azure OpenAI

1. In the Azure portal, deploy a model in your Azure OpenAI (or AI Foundry) resource.
2. From **Keys and Endpoint**, enter the **endpoint** (`https://my-resource.openai.azure.com`) and **key** — or set `AZURE_OPENAI_ENDPOINT` and `AZURE_OPENAI_API_KEY`.
3. **Model = your deployment name.** The **API version** defaults to `2024-10-21` (`OPENAI_API_VERSION` overrides it).

- Test connection checks the endpoint and key; Azure doesn't list deployments. It uses Chat Completions.
- **Headless:** `KAKSIN_AGENT=openai KAKSIN_PROVIDER=azure KAKSIN_MODEL=my-gpt-deployment AZURE_OPENAI_ENDPOINT=https://my-resource.openai.azure.com AZURE_OPENAI_API_KEY=… npm start`

### OpenAI-compatible base URL

Any server with Chat Completions and tool calling:

| Server | Setup |
| --- | --- |
| **Ollama** | `ollama pull qwen2.5-coder:14b` (or another model with tool support), keep `ollama serve` running. Base URL `http://localhost:11434/v1`, no key. Detected automatically. |
| **LM Studio** | Load a model with tool support and start the local server. Base URL `http://localhost:1234/v1`, no key. Detected automatically. |
| **OpenRouter** | Base URL `https://openrouter.ai/api/v1`, key from openrouter.ai → Keys, model like `anthropic/claude-sonnet-5.5` or `openai/gpt-5.5`. |
| **Groq, Together, vLLM, LiteLLM…** | Their OpenAI-compatible base URL, key and model id. |

- **Headless:** `KAKSIN_AGENT=openai KAKSIN_PROVIDER=compatible KAKSIN_BASE_URL=http://localhost:11434/v1 KAKSIN_MODEL=qwen2.5-coder:14b npm start` (a key goes in `KAKSIN_API_KEY`).

## Environment variables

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
| `KAKSIN_CONFIG_DIR` | Where the config, settings, stored sessions and boards live (default `~/.kaksin`). See [one server per settings folder](#one-kaksin-server-per-settings-folder). |
| `KAKSIN_MAX_RUNNING` | How many sessions may have a live driver at once (default 4). |
| `KAKSIN_DETECT_LOCAL=0`, `KAKSIN_SKIP_COPILOT_DETECT=1` | Don't probe for Ollama / LM Studio, or for a Copilot login. |

Other variables: `KAKSIN_PORT`, `KAKSIN_NO_OPEN`, `KAKSIN_WORKSPACE_ROOT` (see the [README](../README.md#quick-start)), `KAKSIN_ALLOWED_HOSTS` and `KAKSIN_TOKEN` ([below](#where-your-choice-and-keys-are-stored)), and `KAKSIN_WHEEL_GRACE_MS` ([Take the wheel](take-the-wheel.md#several-tabs-reloads-and-disconnects)).

**Precedence:**

1. `KAKSIN_*` at startup;
2. then what you chose in the UI (saved);
3. then the provider's own environment variables.

A key typed in this run wins over a remembered one, which wins over the environment.

### One Kaksin server per settings folder

- At startup Kaksin takes `<settings folder>/kaksin.pid` (its pid). It's removed when Kaksin stops, also on Ctrl+C or SIGTERM.
- A second Kaksin on the same folder refuses to start: *"Another Kaksin is already running with this settings folder (pid N). Stop it or set KAKSIN_CONFIG_DIR."*
- To run two at once, give each its own `KAKSIN_CONFIG_DIR` (and port).
- A `kaksin.pid` left by a Kaksin that crashed (its pid no longer running) is taken over.

## Where your choice and keys are stored

- **`~/.kaksin/config.json`** holds the SDK, provider, model and each provider's non-secret settings (base URL, endpoint, region…). The directory is created with mode `0700` and the file `0600` (readable only by you); a too-open existing file is tightened.
- **API keys are saved only if you tick "Remember key".** Otherwise a typed key stays in the server's memory until Kaksin stops. Keys from environment variables are never copied to the file.
- **Keys never go to the browser.** The page only ever receives a masked form (`••••` + the last 4 characters) and where it comes from. WebSocket messages, HTTP responses and the page HTML never contain one (an E2E test checks it). Keys aren't logged.
- **The server listens on `127.0.0.1` only.**
  - It answers only requests for `localhost`, `127.0.0.1` or `[::1]`. Another host name — a DNS-rebinding page — gets `403`; add names with `KAKSIN_ALLOWED_HOSTS`.
  - The sessions and agent APIs and the WebSocket also need the **local token**: a random value made at each start, put in the page the server serves (only a page from this origin can read it) and printed at startup for scripts (`x-kaksin-token` header, `/ws?token=`; fix it with `KAKSIN_TOKEN`).
  - A request from another origin is refused even with the token, and changes must be JSON.
- **To forget everything**, delete `~/.kaksin/config.json`.

## Backend differences and caveats

- **Tool calls can wait a long time.** A Kaksin tool call blocks while you're paused, rewound or answering a question.
  - The Copilot SDK waits for Kaksin's tool handlers.
  - The Claude backend sets the MCP tool and hook timeouts to 24 hours.
  - OpenAI Agents SDK function tools have none (each model request still has the `openai` client's 10-minute timeout).
- **Interrupting** aborts the turn on every backend: Copilot `session.abort()`, Claude Code `interrupt()`, an `AbortController` on the OpenAI run and on the LLM API mode's request. The conversation **continues** into your next message:
  - Claude keeps one Claude Code session per Kaksin session.
  - The OpenAI backend carries the history, answering any tool call the abort cut off with `ABORTED`.
- **Built-in reads** (`view` / `glob` / `grep`, or Claude's `Read` / `Glob` / `Grep`) are approved only at live and confined to the workspace; their results are handed back only at live.
  - Copilot's and Claude's shell, file editors, web, MCP and sub-agent tools go through Kaksin ([the backend's own tools](guide.md#the-backends-own-tools)). Their other built-ins (todo lists, notebook editing, background shells) are disallowed.
  - The OpenAI backend and the LLM API mode have only the tools Kaksin gives them.
- **Small and local models** (LLM API with Ollama / LM Studio, or any small model) may ignore the pacing rules: dump a whole file in one `type_code`, skip the spoken explanations, call tools in parallel (Kaksin serializes them) or fail to call tools at all. Larger coding models with solid tool calling work best.
- **Costs:** the LLM API mode (except local models) and the Claude and OpenAI backends bill tokens to your account. Every step re-sends the conversation, so long sessions add up. Copilot uses your plan's requests.
- **Bedrock, Vertex and Azure** can't list their models in Test connection: type the alias, model id or deployment name.
- **Validation:** the Copilot backend is checked against the real service (`npm run smoke:real`). The Claude and OpenAI backends are tested with their **real SDKs**, and the LLM API mode with its real loop and HTTP client, against local fake Anthropic, OpenAI-compatible and Gemini servers — not against the live APIs.
