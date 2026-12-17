import { apiFetch } from "./api";
import { icon } from "./icons";
import { folderNameError, worktreeOption, type FolderListing, type WorktreeRequest } from "../shared/workspaces";

/**
 * The start screen's workspace chooser: a path (empty: a new folder under the default
 * root), Browse… (the server lists folders, marking git repositories; New folder…, with
 * git init), the recent workspaces, and — for a repository's top folder — "Work in a new
 * git worktree" (branch, base, path; made by the server when the session starts).
 */
export class WorkspacePicker {
  private readonly input: HTMLInputElement;
  private readonly recentEl: HTMLElement;
  private readonly browser: HTMLElement;
  private readonly worktreeEl: HTMLElement;
  private listing: FolderListing | null = null;
  /** The chosen path's git info (when it's an existing folder). */
  private chosen: FolderListing | null = null;
  private wt: (WorktreeRequest & { edited: boolean }) | null = null;
  private checkTimer = 0;
  /** The server's home folder (from a listing): paths under it are shown as ~/… */
  private home = "";
  private wtTimer = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly task: () => string,
  ) {
    root.replaceChildren();
    const row = el("div", "ws-row");
    this.input = document.createElement("input");
    this.input.id = "workspace-input";
    this.input.placeholder = "a new folder under the default one";
    this.input.autocomplete = "off";
    this.input.spellcheck = false;
    this.input.oninput = () => this.pathChanged();
    const browse = button("ws-browse", "Browse…", () => void this.toggleBrowser());
    browse.innerHTML = icon("folder", 14);
    browse.append("Browse…");
    row.append(this.input, browse);
    this.recentEl = el("div", "ws-recent");
    this.recentEl.id = "ws-recent";
    this.browser = el("div", "ws-browser");
    this.browser.id = "ws-browser";
    this.browser.hidden = true;
    this.worktreeEl = el("div", "ws-worktree");
    this.worktreeEl.id = "ws-worktree";
    this.worktreeEl.hidden = true;
    root.append(row, this.recentEl, this.browser, this.worktreeEl);
  }

  set placeholder(text: string) {
    this.input.placeholder = text;
  }

  /** The recent workspaces (global settings), most recent first. */
  setRecent(paths: readonly string[] | undefined): void {
    this.recentEl.replaceChildren();
    const list = (paths ?? []).slice(0, 8);
    this.recentEl.hidden = list.length === 0;
    if (!list.length) return;
    // Paths under the home folder read as ~/…: learn where that is once.
    if (!this.home) {
      void this.fetchList().then(
        (l) => {
          this.home = l.home;
          this.setRecent(paths);
        },
        () => undefined,
      );
    }
    this.recentEl.append(el("span", "ws-recent-label", "Recent"));
    for (const p of list) {
      const b = button("", shortPath(p, this.home), () => this.choose(p));
      b.className = "ws-recent-item";
      b.title = p;
      this.recentEl.append(b);
    }
  }

  /** What Start sends: the folder (or none: a new one under the default root) and the worktree to make. */
  value(): { workspace?: string; worktree?: { branch: string; base: string; path: string } } {
    const workspace = this.input.value.trim() || undefined;
    const on = (this.worktreeEl.querySelector<HTMLInputElement>("#ws-worktree-on")?.checked ?? false) && !this.worktreeEl.hidden;
    if (!workspace || !on || !this.wt) return workspace ? { workspace } : {};
    return { workspace, worktree: { branch: this.wt.branch.trim(), base: this.wt.base.trim(), path: this.wt.path.trim() } };
  }

  /** The task changed: a worktree's default branch follows it (until edited). */
  taskChanged(): void {
    if (!this.wt || this.wt.edited) return;
    window.clearTimeout(this.wtTimer);
    this.wtTimer = window.setTimeout(() => void this.loadWorktreeDefaults(), 400);
  }

  choose(path: string): void {
    this.input.value = shortPath(path, this.home, false);
    this.browser.hidden = true;
    this.pathChanged(0);
  }

  private pathChanged(delay = 300): void {
    window.clearTimeout(this.checkTimer);
    this.chosen = null;
    this.wt = null;
    this.renderWorktree();
    const p = this.input.value.trim();
    if (!p) return;
    this.checkTimer = window.setTimeout(async () => {
      const l = await this.fetchList(p).catch(() => null);
      if (this.input.value.trim() !== p) return;
      this.chosen = l;
      if (l) this.home = l.home;
      this.renderWorktree();
    }, delay);
  }

  private async fetchList(p?: string): Promise<FolderListing> {
    const res = await apiFetch(`/api/fs/list${p ? `?path=${encodeURIComponent(p)}` : ""}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body as FolderListing;
  }

  private async toggleBrowser(): Promise<void> {
    if (!this.browser.hidden) {
      this.browser.hidden = true;
      return;
    }
    this.browser.hidden = false;
    await this.browse(this.input.value.trim() || undefined);
  }

  private async browse(p?: string): Promise<void> {
    try {
      this.listing = await this.fetchList(p);
      this.home = this.listing.home;
      this.renderBrowser();
    } catch (e) {
      // A typed path that doesn't exist (yet): start from the default place instead.
      if (p) return this.browse();
      this.renderBrowser((e as Error).message);
    }
  }

  private renderBrowser(error = ""): void {
    const b = this.browser;
    b.replaceChildren();
    const l = this.listing;
    const head = el("div", "ws-browser-head");
    const up = button("ws-up", "", () => l?.parent && void this.browse(l.parent));
    up.innerHTML = icon("arrow-up", 13);
    up.title = "Up one folder";
    up.disabled = !l?.parent;
    const where = el("span", "ws-browser-path mono", l ? shortPath(l.path, l.home) : "…");
    where.id = "ws-browser-path";
    where.title = l?.path ?? "";
    head.append(up, where);
    if (l?.git.repo) head.append(gitBadge(l.git.branch));
    b.append(head);
    const list = el("div", "ws-entries");
    for (const e of l?.entries ?? []) {
      const row = button("", "", () => void this.browse(e.path));
      row.className = "ws-entry";
      row.dataset.name = e.name;
      row.dataset.git = String(e.git);
      row.innerHTML = icon(e.git ? "branch" : "folder", 14);
      row.append(e.name);
      if (e.git) row.title = "A git repository";
      list.append(row);
    }
    if (l && !l.entries.length) list.append(el("div", "ws-empty", "No folders here."));
    b.append(list);
    const actions = el("div", "ws-actions");
    const use = button("ws-use", "Use this folder", () => l && this.choose(l.path));
    use.className = "btn primary small";
    use.disabled = !l;
    const mk = button("ws-new", "", () => this.showNewFolder());
    mk.className = "btn small";
    mk.innerHTML = icon("folder-plus", 13);
    mk.append("New folder…");
    actions.append(use, mk);
    b.append(actions);
    const err = el("div", "hint error ws-error", error);
    err.id = "ws-browser-error";
    err.hidden = !error;
    b.append(err);
  }

  private showNewFolder(): void {
    const l = this.listing;
    if (!l || this.browser.querySelector(".ws-newform")) return;
    const form = el("div", "ws-newform");
    const name = document.createElement("input");
    name.id = "ws-new-name";
    name.placeholder = "Folder name";
    name.spellcheck = false;
    const gitLabel = document.createElement("label");
    gitLabel.className = "check";
    const git = document.createElement("input");
    git.type = "checkbox";
    git.id = "ws-new-git";
    gitLabel.append(git, " Initialize a git repository");
    const create = button("ws-new-create", "Create", async () => {
      const err = this.browser.querySelector<HTMLElement>("#ws-browser-error")!;
      const bad = folderNameError(name.value);
      if (bad) return show(err, bad);
      create.disabled = true;
      try {
        const res = await apiFetch("/api/fs/mkdir", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ parent: l.path, name: name.value.trim(), git: git.checked }) });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        this.choose(body.path as string);
      } catch (e) {
        show(err, (e as Error).message);
      } finally {
        create.disabled = false;
      }
    });
    create.className = "btn primary small";
    name.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        create.click();
      }
    };
    form.append(name, gitLabel, create);
    this.browser.querySelector(".ws-actions")!.after(form);
    name.focus();
  }

  private renderWorktree(): void {
    const w = this.worktreeEl;
    const l = this.chosen;
    const option = l ? worktreeOption(l.git, l.path) : "none";
    w.hidden = option === "none";
    if (w.hidden) {
      w.replaceChildren();
      return;
    }
    const existing = w.querySelector<HTMLInputElement>("#ws-worktree-on");
    if (!existing || w.dataset.for !== l!.path) {
      w.dataset.for = l!.path;
      w.replaceChildren();
      const label = document.createElement("label");
      label.className = "check";
      const on = document.createElement("input");
      on.type = "checkbox";
      on.id = "ws-worktree-on";
      on.onchange = () => {
        if (on.checked && !this.wt) void this.loadWorktreeDefaults();
        this.renderWorktreeFields();
      };
      label.append(on, " Work in a new git worktree");
      w.append(label, gitBadge(l!.git.branch));
      const fields = el("div", "ws-wt-fields");
      fields.id = "ws-wt-fields";
      w.append(fields);
    }
    const on = w.querySelector<HTMLInputElement>("#ws-worktree-on")!;
    on.disabled = option === "no-commits";
    if (option === "no-commits") {
      on.checked = false;
      on.parentElement!.title = "The repository has no commits yet: a worktree needs one.";
    }
    this.renderWorktreeFields();
  }

  private renderWorktreeFields(): void {
    const fields = this.worktreeEl.querySelector<HTMLElement>("#ws-wt-fields");
    if (!fields) return;
    const on = this.worktreeEl.querySelector<HTMLInputElement>("#ws-worktree-on")?.checked ?? false;
    fields.hidden = !on;
    fields.replaceChildren();
    if (!on) return;
    if (!this.wt) {
      fields.append(el("span", "hint", "Choosing a branch…"));
      return;
    }
    const wt = this.wt;
    const field = (id: string, label: string, key: "branch" | "base" | "path") => {
      const f = document.createElement("label");
      f.className = "ws-wt-field";
      const input = document.createElement("input");
      input.id = id;
      input.value = wt[key];
      input.spellcheck = false;
      input.oninput = () => {
        wt[key] = input.value;
        wt.edited = true;
      };
      f.append(el("span", "", label), input);
      return f;
    };
    fields.append(field("ws-branch", "New branch", "branch"), field("ws-base", "From", "base"), field("ws-wt-path", "Worktree folder", "path"));
  }

  private async loadWorktreeDefaults(): Promise<void> {
    const l = this.chosen;
    if (!l) return;
    try {
      const res = await apiFetch(`/api/fs/worktree?path=${encodeURIComponent(l.path)}&task=${encodeURIComponent(this.task())}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      if (this.chosen !== l) return;
      const d = body as WorktreeRequest;
      this.wt = { ...d, path: shortPath(d.path, this.home, false), edited: false };
    } catch (e) {
      this.wt = null;
      const fields = this.worktreeEl.querySelector<HTMLElement>("#ws-wt-fields");
      if (fields) fields.replaceChildren(el("span", "hint error", (e as Error).message));
      return;
    }
    this.renderWorktreeFields();
  }
}

function el(tag: string, cls: string, text = ""): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function button(id: string, text: string, onclick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  if (id) b.id = id;
  b.className = "btn small";
  b.textContent = text;
  b.onclick = onclick;
  return b;
}

function gitBadge(branch: string | undefined): HTMLElement {
  const b = el("span", "ws-git");
  b.innerHTML = icon("branch", 12);
  b.append(branch ?? "git");
  b.title = "A git repository";
  return b;
}

function show(err: HTMLElement, text: string): void {
  err.textContent = text;
  err.hidden = false;
}

/** ~/… for paths under the home folder (when known); else (`abbreviate`) the path's last three parts. */
function shortPath(p: string, home?: string, abbreviate = true): string {
  if (home && (p === home || p.startsWith(`${home}/`))) return `~${p.slice(home.length)}`;
  const parts = p.split(/[\\/]/).filter(Boolean);
  return abbreviate && parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : p;
}
