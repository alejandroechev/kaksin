import { apiFetch } from "./api";
import { icon } from "./icons";
import { filterSessions, SEARCH_THRESHOLD, timeAgo } from "./sessionsView";
import { LIST_STATUS_LABELS, type SessionSummary } from "../shared/sessions";

/**
 * The sessions home: recent sessions with their status, and Resume / Open in new tab /
 * Rename / Delete; New session leads to the start screen. Renames and deletes go to
 * /api/sessions; the server then tells every tab the new list.
 */
export class SessionsHome {
  private sessions: SessionSummary[] = [];
  private query = "";
  private renaming: string | null = null;
  private confirming: string | null = null;
  private readonly list: HTMLElement;
  private readonly search: HTMLInputElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly opts: { onNew: () => void; onOpen: (id: string) => void; onError: (message: string) => void },
  ) {
    this.list = root.querySelector<HTMLElement>("#home-list")!;
    this.search = root.querySelector<HTMLInputElement>("#home-search")!;
    root.querySelector<HTMLElement>("#home-search-icon")!.innerHTML = icon("magnifying-glass", 14);
    const newBtn = root.querySelector<HTMLButtonElement>("#home-new")!;
    newBtn.innerHTML = icon("plus", 15);
    newBtn.append("New session");
    newBtn.onclick = () => opts.onNew();
    this.search.addEventListener("input", () => {
      this.query = this.search.value;
      this.render();
    });
  }

  get visible(): boolean {
    return !this.root.hidden;
  }

  show(on: boolean): void {
    this.root.hidden = !on;
    if (on) this.render();
  }

  update(sessions: SessionSummary[]): void {
    this.sessions = sessions;
    if (this.renaming && !sessions.some((s) => s.id === this.renaming)) this.renaming = null;
    // A rename in progress keeps its input (and what's typed in it).
    if (this.visible && !this.renaming) this.render();
  }

  render(): void {
    const many = this.sessions.length > SEARCH_THRESHOLD;
    this.root.querySelector<HTMLElement>("#home-search-wrap")!.hidden = !many;
    const shown = many ? filterSessions(this.sessions, this.query) : this.sessions;
    const rows = shown.map((s) => this.row(s));
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "hint home-empty";
      empty.textContent = this.sessions.length ? "No session matches." : "No sessions yet.";
      rows.push(empty);
    }
    this.list.replaceChildren(...rows);
  }

  private row(s: SessionSummary): HTMLElement {
    const el = document.createElement("div");
    el.className = "session-row";
    el.dataset.id = s.id;
    el.dataset.status = s.status;

    const top = document.createElement("div");
    top.className = "session-top";
    if (this.renaming === s.id) {
      const input = document.createElement("input");
      input.className = "session-title-input";
      input.value = s.title;
      input.setAttribute("aria-label", "Session name");
      let done = false;
      const finish = (save: boolean) => {
        if (done) return;
        done = true;
        this.renaming = null;
        if (save && input.value.trim() && input.value.trim() !== s.title) void this.rename(s.id, input.value.trim());
        else this.render();
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") finish(true);
        else if (e.key === "Escape") finish(false);
      });
      input.addEventListener("blur", () => finish(true));
      top.append(input);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    } else {
      const title = document.createElement("button");
      title.type = "button";
      title.className = "session-title";
      title.textContent = s.title;
      title.title = "Resume";
      title.onclick = () => this.opts.onOpen(s.id);
      top.append(title);
    }
    const badge = document.createElement("span");
    badge.className = "status-badge";
    badge.dataset.status = s.status;
    badge.textContent = LIST_STATUS_LABELS[s.status];
    top.append(badge);

    const meta = document.createElement("div");
    meta.className = "session-meta";
    const ws = document.createElement("span");
    ws.className = "session-ws mono";
    ws.title = s.workspace;
    ws.innerHTML = icon("folder", 12);
    ws.append(s.workspaceLabel);
    if (s.branch) {
      const br = document.createElement("span");
      br.className = "session-branch";
      br.title = "The git worktree's branch";
      br.innerHTML = icon("branch", 12);
      br.append(s.branch);
      ws.append(" ", br);
    }
    const backend = document.createElement("span");
    backend.className = "session-backend";
    backend.innerHTML = icon("cpu-chip", 12);
    backend.append(`${s.agentLabel}${s.model ? ` · ${s.model}` : ""}`);
    const when = document.createElement("span");
    when.className = "session-when";
    when.title = new Date(s.updatedAt).toLocaleString();
    when.textContent = timeAgo(s.updatedAt);
    meta.append(ws, backend, when);

    const actions = document.createElement("div");
    actions.className = "session-actions";
    if (this.confirming === s.id) {
      const q = document.createElement("span");
      q.className = "session-confirm-text";
      q.textContent = "Delete this session? Its workspace files stay.";
      const yes = this.button("Delete", "btn danger s-confirm-delete", "trash", () => void this.remove(s.id));
      const no = this.button("Cancel", "btn ghost s-cancel", undefined, () => {
        this.confirming = null;
        this.render();
      });
      actions.append(q, yes, no);
    } else {
      const resume = this.button("Resume", "btn primary s-resume", "play", () => this.opts.onOpen(s.id));
      const tab = document.createElement("a");
      tab.className = "btn ghost s-newtab";
      tab.href = `/s/${encodeURIComponent(s.id)}`;
      tab.target = "_blank";
      tab.rel = "noopener";
      tab.innerHTML = icon("arrow-top-right-on-square", 14);
      tab.append("Open in new tab");
      const rename = this.button("Rename", "btn ghost s-rename", "pencil", () => {
        this.renaming = s.id;
        this.confirming = null;
        this.render();
      });
      const del = this.button("Delete", "btn ghost s-delete", "trash", () => {
        this.confirming = s.id;
        this.renaming = null;
        this.render();
      });
      actions.append(resume, tab, rename);
      // A live backend can be ended (it resumes when next used): frees a slot under the running limit.
      if (s.status !== "ended") actions.append(this.button("End", "btn ghost s-end", "x-mark", () => void this.post(s.id, "end")));
      actions.append(del);
    }
    el.append(top, meta, actions);
    return el;
  }

  private button(text: string, cls: string, iconName: Parameters<typeof icon>[0] | undefined, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    if (iconName) b.innerHTML = icon(iconName, 14);
    b.append(text);
    b.onclick = onClick;
    return b;
  }

  private async post(id: string, action: "rename" | "end" | "delete", body: unknown = {}): Promise<boolean> {
    try {
      const res = await apiFetch(`/api/sessions/${encodeURIComponent(id)}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      return true;
    } catch (e) {
      this.opts.onError(`Could not ${action} the session: ${(e as Error).message}`);
      return false;
    }
  }

  private async rename(id: string, title: string): Promise<void> {
    const s = this.sessions.find((x) => x.id === id);
    if (s) s.title = title;
    this.render();
    await this.post(id, "rename", { title });
  }

  private async remove(id: string): Promise<void> {
    this.confirming = null;
    if (await this.post(id, "delete")) this.sessions = this.sessions.filter((s) => s.id !== id);
    this.render();
  }
}
