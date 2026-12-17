import { apiFetch } from "./api";
import { icon } from "./icons";
import { agentSummary, autoDetected, initialChoice, keyPlaceholder, modeChoice, modeReady, modelPlaceholder, nothingReady, type Draft } from "./agentView";
import { AGENT_LABELS, modeOf, type AgentChoice, type AgentMode, type AgentKind, type AgentSetupState, type AgentTestResult, type ProviderId, type ProviderStatus } from "../shared/agents";

/**
 * The Agent step: pick the SDK (GitHub Copilot / Claude Agent SDK / OpenAI Agents SDK),
 * the provider, its credentials or endpoint, and the model; test the connection; save
 * the choice for the next session. Talks to /api/agent over HTTP, so an API key goes
 * to the server once and never travels back (only a masked form does).
 */
export class AgentSetup {
  private state: AgentSetupState | undefined;
  private draft: Draft | undefined;
  private open = false;
  private test: AgentTestResult | undefined;
  private busy = "";
  private error = "";
  private readonly el: HTMLElement;
  private loading: Promise<void> | undefined;

  constructor(
    private readonly root: HTMLElement,
    private readonly opts: { id: string; openOnFirstRun: boolean; onSaved?: (state: AgentSetupState) => void; onState?: (state: AgentSetupState) => void },
  ) {
    this.el = document.createElement("section");
    this.el.className = "agent-step";
    this.el.id = opts.id;
    root.append(this.el);
  }

  /** The choice to save before starting, when the navigator never saved one (first run). */
  get pendingFirstRun(): boolean {
    return !!this.state?.firstRun;
  }

  /** The saved choice's model ("" = the backend's default). */
  get currentModel(): string {
    return this.state?.current.model ?? "";
  }

  /** Resolves once the options are loaded (Start waits for it, so it never starts on a stale choice). */
  whenLoaded(): Promise<void> {
    return this.loading ?? this.load();
  }

  load(redetect = false): Promise<void> {
    this.loading = this.fetchState(redetect);
    return this.loading;
  }

  private async fetchState(redetect: boolean): Promise<void> {
    this.render();
    try {
      const res = await apiFetch(redetect ? "/api/agent/detect" : "/api/agent", redetect ? { method: "POST", headers: { "content-type": "application/json" }, body: "{}" } : undefined);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.state = (await res.json()) as AgentSetupState;
      if (!this.draft || redetect) this.draft = initialChoice(this.state, this.draft);
      // First run: a backend found ready is used as is ("Detected"); the step opens only when nothing is.
      if (this.state.firstRun && this.opts.openOnFirstRun && !autoDetected(this.state)) this.open = true;
      this.error = "";
      this.opts.onState?.(this.state);
    } catch (e) {
      this.error = `Could not load the agent options: ${(e as Error).message}`;
    }
    this.render();
  }

  /** Saves the current draft (first run: the pre-selected option) — Start does this before starting. */
  async save(): Promise<boolean> {
    if (!this.draft) return false;
    this.busy = "save";
    this.render();
    try {
      const res = await apiFetch("/api/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(this.choice()) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      this.state = body as AgentSetupState;
      this.draft = initialChoice(this.state);
      this.open = false;
      this.error = "";
      this.opts.onState?.(this.state);
      this.opts.onSaved?.(this.state);
      return true;
    } catch (e) {
      this.error = (e as Error).message;
      return false;
    } finally {
      this.busy = "";
      this.render();
    }
  }

  private choice(): AgentChoice {
    const d = this.draft!;
    const fields: AgentChoice["fields"] = {};
    for (const [k, v] of Object.entries(d.fields)) if (v !== undefined) fields[k as keyof typeof fields] = v;
    return { agent: d.agent, provider: d.provider, model: d.model, fields, rememberKey: d.rememberKey };
  }

  private async runTest(): Promise<void> {
    this.busy = "test";
    this.test = undefined;
    this.render();
    try {
      const res = await apiFetch("/api/agent/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(this.choice()) });
      const body = await res.json();
      this.test = res.ok ? (body as AgentTestResult) : { ok: false, models: [], error: body.error ?? `HTTP ${res.status}` };
      if (this.test.ok && this.draft && !this.draft.model && this.test.models[0]) this.draft.model = this.test.models[0].id;
    } catch (e) {
      this.test = { ok: false, models: [], error: (e as Error).message };
    } finally {
      this.busy = "";
      this.render();
    }
  }

  private provider(id?: ProviderId): ProviderStatus | undefined {
    const d = this.draft;
    return this.state?.options.find((o) => o.kind === d?.agent)?.providers.find((p) => p.id === (id ?? d?.provider));
  }

  private render(): void {
    const s = this.state;
    const d = this.draft;
    const el = this.el;
    el.replaceChildren();
    el.dataset.open = String(this.open);
    const head = document.createElement("div");
    head.className = "agent-head";
    const label = document.createElement("span");
    label.className = "agent-label";
    label.innerHTML = icon("cpu-chip", 15);
    label.append("Agent");
    const summary = document.createElement("span");
    summary.className = "agent-summary";
    summary.dataset.testid = "agent-summary";
    summary.textContent = s ? agentSummary(s) : this.error || "Detecting…";
    head.append(label, summary);
    if (!s && !this.error) {
      const chip = document.createElement("span");
      chip.className = "badge detecting";
      chip.dataset.testid = "agent-detecting";
      chip.innerHTML = icon("arrow-path", 13);
      chip.append("Detecting…");
      head.append(chip);
    }
    if (s) {
      const cur = s.options.find((o) => o.kind === s.current.agent)?.providers.find((p) => p.id === s.current.provider);
      if (autoDetected(s) && this.opts.openOnFirstRun) {
        const chip = badge(true, "Detected");
        chip.dataset.testid = "agent-detected";
        chip.title = `${cur?.detail ?? "Ready"} Press Change to pick another.`;
        head.append(chip);
      } else if (cur) head.append(badge(cur.ready));
      const toggle = button(this.open ? "Close" : "Change", "link-btn agent-toggle", () => {
        this.open = !this.open;
        if (this.open && s) this.draft = initialChoice(s, this.draft);
        this.render();
      });
      head.append(toggle);
    }
    el.append(head);
    if (!s || !d || !this.open) {
      if (this.error) el.append(hint(this.error, "error"));
      return;
    }
    if (s.firstRun && nothingReady(s)) {
      const h = hint("Nothing is set up yet, so the scripted demo is selected: press Start below to try Pairspective without a model. For a real model, the simplest is LLM API: paste an API key, or start Ollama or LM Studio and press Detect again.");
      h.dataset.testid = "agent-nothing-ready";
      el.append(h);
    } else if (s.firstRun) {
      const h = hint("We picked what's already working on this machine: press Start below, or choose another option. You can change this later in Settings.");
      h.dataset.testid = "agent-preselected";
      el.append(h);
    }

    // 1. The plain-language first choice: an LLM API, an agent SDK, or the demo.
    const mode = modeOf(d.agent);
    const modes = group("How should Pairspective reach a model?", "mode");
    const MODES: { id: AgentMode; title: string; sub: string }[] = [
      { id: "api", title: "LLM API", sub: "Just an API key or a local model" },
      { id: "sdk", title: "Agent SDK", sub: "GitHub Copilot, Claude Agent SDK, OpenAI Agents SDK" },
      { id: "demo", title: "Scripted demo", sub: "No model, no account" },
    ];
    for (const m of MODES) {
      const b = button("", "mode-opt", () => {
        if (!this.draft || modeOf(this.draft.agent) === m.id) return;
        this.draft = modeChoice(s, m.id);
        this.test = undefined;
        this.render();
      });
      b.dataset.mode = m.id;
      b.setAttribute("aria-pressed", String(m.id === mode));
      const top = document.createElement("span");
      top.className = "provider-top";
      top.append(strong(m.title), badge(modeReady(s, m.id)));
      b.append(top, small(m.sub, "provider-detail"));
      modes.body.append(b);
    }
    el.append(modes.el);

    // 2. The SDK (Agent SDK mode)
    const sdks = group("SDK");
    if (mode === "sdk") el.append(sdks.el);
    for (const o of s.options) {
      if (modeOf(o.kind) !== "sdk") continue;
      const b = button("", "agent-opt", () => {
        if (!this.draft || this.draft.agent === o.kind) return;
        this.draft = initialChoice(s, { ...this.draft, agent: o.kind, provider: (o.providers.find((p) => p.ready) ?? o.providers[0]!).id, model: "", fields: {} });
        this.test = undefined;
        this.render();
      });
      b.dataset.agent = o.kind;
      b.setAttribute("aria-pressed", String(o.kind === d.agent));
      b.append(strong(o.label), badge(o.ready));
      sdks.body.append(b);
    }

    // 3. The provider
    const option = s.options.find((o) => o.kind === d.agent)!;
    if (option.providers.length > 1 || option.kind === "copilot") {
      const provs = group("Provider");
      if (mode === "api") provs.el.classList.add("provider-grid");
      for (const p of option.providers) {
        const b = button("", "provider-opt", () => {
          if (!this.draft || this.draft.provider === p.id) return;
          this.draft = initialChoice(s, { ...this.draft, provider: p.id, model: "", fields: {} });
          this.test = undefined;
          this.render();
        });
        b.dataset.provider = p.id;
        b.setAttribute("aria-pressed", String(p.id === d.provider));
        const top = document.createElement("span");
        top.className = "provider-top";
        top.append(strong(p.label), badge(p.ready));
        b.append(top, small(p.detail, "provider-detail"));
        // The fix shows on the selected card (the others' badges say enough).
        if (!p.ready && p.fix && p.id === d.provider) b.append(small(p.fix, "provider-fix"));
        provs.body.append(b);
      }
      el.append(provs.el);
    }
    const p = this.provider()!;
    const docs = document.createElement("a");
    docs.href = p.docs;
    docs.target = "_blank";
    docs.rel = "noopener";
    docs.className = "agent-docs";
    docs.innerHTML = icon("book-open", 13);
    docs.append(d.agent === "fake" ? "Setup guides" : `Setup guide: ${AGENT_LABELS[d.agent as AgentKind]}`);

    // 4. Credentials / endpoint
    if (p.fields.length) {
      const creds = group("Credentials");
      for (const f of p.fields) {
        const wrap = document.createElement("label");
        wrap.className = "field agent-field";
        const name = document.createElement("span");
        name.textContent = `${f.label}${f.optional ? " (optional)" : ""}`;
        const input = document.createElement("input");
        input.dataset.field = f.key;
        input.autocomplete = "off";
        input.spellcheck = false;
        if (f.key === "apiKey") {
          input.type = "password";
          input.placeholder = keyPlaceholder(p, f.env);
          input.value = d.fields.apiKey ?? "";
        } else {
          input.placeholder = f.placeholder ?? "";
          input.value = d.fields[f.key] ?? p.values[f.key] ?? (f.key === "baseUrl" ? (p.suggestedBaseUrl ?? "") : "");
        }
        input.addEventListener("input", () => {
          if (this.draft) this.draft.fields[f.key] = input.value;
        });
        wrap.append(name, input);
        creds.body.append(wrap);
      }
      if (p.fields.some((f) => f.key === "apiKey")) {
        const rem = document.createElement("label");
        rem.className = "agent-remember";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.id = `${this.opts.id}-remember`;
        cb.dataset.remember = "";
        cb.checked = d.rememberKey;
        cb.addEventListener("change", () => this.draft && (this.draft.rememberKey = cb.checked));
        rem.append(cb, ` Remember key (saved in ${s.configPath}, readable only by you); otherwise it's kept in memory until Pairspective stops.`);
        creds.body.append(rem);
      }
      el.append(creds.el);
    }

    // 5. Model (the scripted demo has none)
    const model = group("Model");
    if (d.agent === "fake") model.el.hidden = true;
    const row = document.createElement("div");
    row.className = "row";
    const input = document.createElement("input");
    input.dataset.model = "";
    input.className = "agent-model";
    input.placeholder = modelPlaceholder(d.agent, d.provider);
    input.value = d.model;
    const listId = `${this.opts.id}-models`;
    input.setAttribute("list", listId);
    input.addEventListener("input", () => this.draft && (this.draft.model = input.value));
    const list = document.createElement("datalist");
    list.id = listId;
    for (const m of this.test?.models ?? []) {
      const o = document.createElement("option");
      o.value = m.id;
      if (m.name !== m.id) o.label = m.name;
      list.append(o);
    }
    const testBtn = button(this.busy === "test" ? "Testing…" : "Test connection", "btn agent-test", () => void this.runTest());
    testBtn.disabled = !!this.busy;
    row.append(input, list, testBtn);
    model.body.append(row);
    if (this.test) {
      const r = small(
        this.test.ok ? `Connected · ${this.test.models.length} model${this.test.models.length === 1 ? "" : "s"}${this.test.note ? ` · ${this.test.note}` : ""}` : `Failed: ${this.test.error}`,
        `agent-test-result ${this.test.ok ? "ok" : "error"}`,
      );
      r.dataset.ok = String(this.test.ok);
      model.body.append(r);
    }
    el.append(model.el);

    const actions = document.createElement("div");
    actions.className = "row agent-actions";
    const save = button(this.busy === "save" ? "Saving…" : "Use this agent", "btn primary agent-save", () => void this.save());
    save.disabled = !!this.busy;
    const redetect = button("", "btn ghost agent-redetect", () => void this.load(true));
    redetect.innerHTML = icon("arrow-path", 14);
    redetect.append("Detect again");
    actions.append(save, redetect, docs);
    el.append(actions);
    el.append(hint(`Applies to the next session. Saved in ${s.configPath}.`));
    if (this.error) el.append(hint(this.error, "error"));
  }
}

function button(text: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  if (text) b.textContent = text;
  b.onclick = onClick;
  return b;
}

function badge(ready: boolean, text = ready ? "Ready" : "Not ready"): HTMLElement {
  const b = document.createElement("span");
  b.className = `badge ${ready ? "ready" : "not-ready"}`;
  b.dataset.ready = String(ready);
  b.innerHTML = icon(ready ? "check-circle" : "exclamation-circle", 13);
  b.append(text);
  return b;
}

function group(title: string, id = title.toLowerCase()): { el: HTMLElement; body: HTMLElement } {
  const el = document.createElement("div");
  el.className = "agent-group";
  el.dataset.group = id;
  const h = document.createElement("div");
  h.className = "agent-group-title";
  h.textContent = title;
  const body = document.createElement("div");
  body.className = "agent-group-body";
  el.append(h, body);
  return { el, body };
}

function strong(text: string): HTMLElement {
  const s = document.createElement("strong");
  s.textContent = text;
  return s;
}

function small(text: string, cls: string): HTMLElement {
  const s = document.createElement("span");
  s.className = cls;
  s.textContent = text;
  return s;
}

function hint(text: string, cls = ""): HTMLElement {
  const p = document.createElement("p");
  p.className = `hint ${cls}`.trim();
  p.textContent = text;
  return p;
}
