import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import type { PairSession } from "./session";
import { Room, type RoomDeps } from "./room";
import { newSessionId, type SessionStore } from "./sessionStore";
import type { AgentFactory } from "./agent/types";
import type { AgentService } from "./agent/service";
import { AGENT_LABELS, AGENT_PROVIDERS, PROVIDER_LABELS, type AgentKind, type ProviderId } from "../shared/agents";
import { titleFromTask, type SessionSummary } from "../shared/sessions";
import { pickDefaultModel } from "./agent/models";
import { type ClientMessage, type ModelInfo, type ServerMessage, type Settings } from "../shared/protocol";
import { GlobalSettings } from "./globalSettings";
import type { BoardStore } from "./boards";
import { createWorktree, removeWorktree, resolveWorkspacePath } from "./workspaces";

export interface HubOptions {
  /** A fixed backend (tests), or… */
  factory?: AgentFactory;
  /** …the navigator's choice, switchable from the start screen (used when given). */
  agents?: AgentService;
  /** Parent folder for auto-created workspaces (default ~/KaksinWorkspace). */
  workspaceRoot?: string;
  commandTimeoutMs?: number;
  /** Where sessions are stored (none: in memory only). */
  store?: SessionStore;
  /** How many sessions may have a live backend at once (default 4). */
  maxRunning?: number;
  /** How long a driving tab may be gone before the wheel is handed back for it (default 60 s). */
  wheelGraceMs?: number;
  /** The global settings (default: in memory only). */
  settings?: GlobalSettings;
  /** The design boards (none: sessions have no boards). */
  boards?: BoardStore;
}

export const DEFAULT_MAX_RUNNING = 4;

export function timestampName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Owns the pairing sessions (rooms, keyed by id) and the connected browsers. A browser
 * is attached to one session (/s/<id>) or to none (the sessions home and the start
 * screen); everything a session does — frames, holds, interruptions, speech — stays
 * within its room.
 */
export class Hub {
  private rooms = new Map<string, Room>();
  /** Browsers on the sessions home / start screen. */
  private lobby = new Set<WebSocket>();
  private roomOf = new Map<WebSocket, Room>();
  /** The settings, global: every session and tab (see GlobalSettings). */
  readonly global: GlobalSettings;
  private get defaults(): Settings {
    return this.global.settings;
  }
  private defaultModel: string;
  private models: { factory: AgentFactory; models: Promise<ModelInfo[]> } | undefined;
  private listTimer: NodeJS.Timeout | undefined;
  private lastStarted: Room | undefined;
  readonly workspaceRoot: string;
  readonly maxRunning: number;

  constructor(private readonly opts: HubOptions) {
    this.workspaceRoot = path.resolve(opts.workspaceRoot ?? path.join(os.homedir(), "KaksinWorkspace"));
    if (!opts.factory && !opts.agents) throw new Error("Hub needs a factory or an agent service.");
    this.maxRunning = Math.max(1, opts.maxRunning ?? DEFAULT_MAX_RUNNING);
    this.defaultModel = this.factory.defaultModel;
    this.global = opts.settings ?? GlobalSettings.memory();
    opts.agents?.onChange(() => this.agentChanged());
  }

  /** Loads the stored sessions (their backends are re-created when they're next used). */
  async init(): Promise<void> {
    if (!this.opts.store) return;
    for (const rec of await this.opts.store.list()) {
      if (this.rooms.has(rec.id)) continue;
      this.rooms.set(
        rec.id,
        this.makeRoom({
          id: rec.id,
          title: rec.title,
          createdAt: rec.createdAt,
          info: { workspace: rec.workspace, workspaceLabel: tildify(rec.workspace), ...(rec.branch ? { branch: rec.branch } : {}), model: rec.agent.model, task: rec.task, agentKind: rec.agent.kind },
          agent: { kind: rec.agent.kind, provider: rec.agent.provider, label: rec.agent.label },
          settings: this.defaults,
          stored: rec,
        }),
      );
    }
  }

  /** The backend new sessions use. */
  get factory(): AgentFactory {
    return this.opts.agents?.factory() ?? this.opts.factory!;
  }

  /** The backend for a stored session's own SDK, provider and model. */
  private factoryFor(agent: { kind: AgentKind; provider: ProviderId }, model: string): AgentFactory {
    if (this.opts.agents) return this.opts.agents.buildFor({ agent: agent.kind, provider: agent.provider, model });
    return this.opts.factory!;
  }

  /** Which SDK and provider, for display. */
  private agentInfo(): { agentKind: AgentFactory["kind"]; agentLabel: string; provider: ProviderId } {
    const sel = this.opts.agents?.settings.selection();
    const kind = this.factory.kind;
    const providerId = (sel && sel.agent === kind ? sel.provider : AGENT_PROVIDERS[kind][0]!) as ProviderId;
    const provider = sel && sel.agent === kind ? PROVIDER_LABELS[providerId].replace(/ \(.*\)$/, "") : undefined;
    return { agentKind: kind, provider: providerId, agentLabel: provider && kind !== "copilot" && kind !== "fake" ? `${AGENT_LABELS[kind]} · ${provider}` : AGENT_LABELS[kind] };
  }

  /** The navigator switched SDK or provider: models are re-listed, and the next session uses it. */
  private agentChanged(): void {
    this.models = undefined;
    this.defaultModel = this.factory.defaultModel;
    const { agentKind, agentLabel } = this.agentInfo();
    for (const c of this.allClients()) {
      // A session's own driver doesn't change; its Settings pane shows the choice for new sessions.
      this.send(c, { type: "agent", agentKind, agentLabel });
      void this.sendModels(c);
    }
  }

  private *allClients(): Iterable<WebSocket> {
    yield* this.lobby;
    for (const r of this.rooms.values()) yield* r.clients;
  }

  /** The most recently started session (tests, diagnostics). */
  get currentSession(): PairSession | undefined {
    return this.lastStarted?.session;
  }

  room(id: string): Room | undefined {
    return this.rooms.get(id);
  }

  /** The sessions, newest activity first. */
  sessions(): SessionSummary[] {
    return [...this.rooms.values()].map((r) => r.summary()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** A browser connects to session `sessionId` (/s/<id>), or to the sessions home. */
  attach(ws: WebSocket, sessionId?: string, opts: { lease?: string } = {}): void {
    const room = sessionId ? this.rooms.get(sessionId) : undefined;
    // The list first: the page knows whether to show the sessions home when hello arrives.
    this.send(ws, { type: "sessions", sessions: this.sessions() });
    if (room) this.join(ws, room, opts.lease);
    else {
      this.lobby.add(ws);
      this.send(ws, this.lobbyHello());
      if (sessionId) this.send(ws, { type: "error", message: "That session doesn't exist any more." });
    }
    void this.sendModels(ws);
    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        return;
      }
      this.handle(msg, ws).catch((e: Error) => this.send(ws, { type: "error", message: e.message }));
    });
    ws.on("close", () => {
      this.lobby.delete(ws);
      this.roomOf.get(ws)?.detach(ws);
      this.roomOf.delete(ws);
    });
  }

  /** `lease`: a reload of the driving tab presents its drive's credential, and keeps driving. */
  private join(ws: WebSocket, room: Room, lease?: string): void {
    this.lobby.delete(ws);
    this.roomOf.get(ws)?.detach(ws);
    this.roomOf.set(ws, room);
    room.attach(ws, lease ? { lease } : {});
  }

  private lobbyHello(): ServerMessage {
    const { agentKind, agentLabel } = this.agentInfo();
    return {
      type: "hello",
      status: "idle",
      settings: this.defaults,
      session: null,
      transcript: [],
      files: [],
      work: { editing: null, unfinished: [] },
      liveDoc: null,
      defaultWorkspace: tildify(path.join(this.workspaceRoot, "<timestamp>")),
      defaultModel: this.defaultModel,
      agentKind,
      agentLabel,
      paused: false,
      resumed: false,
    };
  }

  async handle(msg: ClientMessage, from: WebSocket): Promise<void> {
    if (msg.type === "start") {
      await this.startSession(msg.task, msg.workspace, msg.model, from, msg.worktree);
      return;
    }
    if (msg.type === "settings") {
      const { type: _t, rate, ...change } = msg;
      // The player's speed is the session's own (its tabs share one driver); the rest is global.
      if (rate !== undefined) this.roomOf.get(from)?.setRate(rate);
      if (Object.keys(change).length) this.changeSettings(change);
      return;
    }
    await this.roomOf.get(from)?.handle(msg, from);
  }

  /** A new session on the current backend; `from` (its browser) moves into it. */
  async startSession(task: string, workspace: string | undefined, model: string | undefined, from?: WebSocket, worktree?: { branch: string; base: string; path: string }): Promise<Room> {
    if (!task?.trim()) throw new Error("Tell me what to build first.");
    const factory = this.factory;
    let ws = workspace?.trim() ? resolveWorkspacePath(workspace) : path.join(this.workspaceRoot, timestampName());
    // A new git worktree of the chosen repository: made first; undone if the session can't start.
    let made: { repo: string; path: string; branch: string } | undefined;
    if (worktree) {
      const wt = await createWorktree({ repo: ws, branch: worktree.branch, base: worktree.base, path: worktree.path });
      made = { repo: ws, ...wt };
      ws = wt.path;
    } else await fs.mkdir(ws, { recursive: true });
    let room: Room;
    try {
      const chosenModel = model?.trim() || (await this.listedDefault(factory));
      const { agentKind, agentLabel, provider } = this.agentInfo();
      room = this.makeRoom({
        id: newSessionId(),
        title: titleFromTask(task),
        createdAt: Date.now(),
        info: { workspace: ws, workspaceLabel: tildify(ws), ...(made ? { branch: made.branch } : {}), model: chosenModel, task: task.trim(), agentKind },
        agent: { kind: agentKind, provider, label: agentLabel },
        settings: this.defaults,
        factory: () => factory,
      });
      // Within the limit first: a session that can't start isn't listed.
      await this.makeRoomForLive(room);
    } catch (e) {
      if (made) await removeWorktree(made.repo, made.path, made.branch);
      throw e;
    }
    const recent = this.global.settings.recentWorkspaces ?? [];
    this.changeSettings({ recentWorkspaces: [made ? made.repo : ws, ...recent] });
    this.rooms.set(room.id, room);
    this.lastStarted = room;
    if (from) {
      this.join(from, room);
      this.send(from, { type: "session_started", session: room.info });
    }
    await room.start();
    this.listChanged();
    return room;
  }

  private makeRoom(o: {
    id: string;
    title: string;
    createdAt: number;
    info: RoomDeps["info"];
    agent: RoomDeps["agent"];
    settings: Settings;
    stored?: RoomDeps["stored"];
    factory?: () => AgentFactory;
  }): Room {
    return new Room({
      ...o,
      factory: o.factory ?? (() => this.factoryFor(o.agent, o.info.model)),
      store: this.opts.store,
      onChange: () => this.listChanged(),
      beforeLive: (room) => this.makeRoomForLive(room),
      defaultWorkspace: tildify(path.join(this.workspaceRoot, "<timestamp>")),
      defaultModel: () => this.defaultModel,
      commandTimeoutMs: this.opts.commandTimeoutMs,
      wheelGraceMs: this.opts.wheelGraceMs,
      ...(this.opts.boards ? { boards: this.opts.boards.forWorkspace(o.info.workspace) } : {}),
    });
  }

  /**
   * At most `maxRunning` sessions have a live backend: to make room, the idle one with
   * the oldest activity (preferably with no browser attached) is ended — it resumes
   * when next used. When every live session is busy, the new one can't start.
   */
  private async makeRoomForLive(room: Room): Promise<void> {
    const live = [...this.rooms.values()].filter((r) => r !== room && r.live);
    if (live.length < this.maxRunning) return;
    const idle = live.filter((r) => !r.busy).sort((a, b) => Number(a.clients.size > 0) - Number(b.clients.size > 0) || a.updatedAt - b.updatedAt);
    const victim = idle[0];
    if (!victim) {
      throw new Error(`${this.maxRunning} sessions are already running, the limit (KAKSIN_MAX_RUNNING). End one on the sessions home (it can be resumed later), or wait for one to finish.`);
    }
    await victim.end();
  }

  /** Renames a session; false if there is no such session. */
  rename(id: string, title: string): boolean {
    const room = this.rooms.get(id);
    if (!room) return false;
    room.rename(title);
    return true;
  }

  /** Ends a session's backend (it stays listed and resumes when next used); false if there is no such session. */
  async end(id: string): Promise<boolean> {
    const room = this.rooms.get(id);
    if (!room) return false;
    await room.end();
    return true;
  }

  /** Deletes a session: its backend is closed and its file removed (the workspace stays). */
  async delete(id: string): Promise<boolean> {
    const room = this.rooms.get(id);
    if (!room) return false;
    this.rooms.delete(id);
    await room.delete();
    await this.opts.store?.delete(id);
    this.listChanged();
    return true;
  }

  /** Every browser hears the session list (debounced). */
  private listChanged(): void {
    if (this.listTimer) return;
    this.listTimer = setTimeout(() => {
      this.listTimer = undefined;
      const msg: ServerMessage = { type: "sessions", sessions: this.sessions() };
      for (const c of this.allClients()) this.send(c, msg);
    }, 150);
    this.listTimer.unref?.();
  }

  /** The global settings changed: applied once, saved, and every tab (every session, the home) hears it. */
  changeSettings(change: Partial<Record<keyof Settings, unknown>>, reset = false): Settings {
    if (reset) this.global.reset();
    this.global.apply(change);
    for (const c of this.lobby) this.send(c, { type: "settings", settings: this.defaults });
    for (const r of this.rooms.values()) r.settingsChanged();
    return this.defaults;
  }

  async shutdown(): Promise<void> {
    clearTimeout(this.listTimer);
    await Promise.all([...this.rooms.values()].map((r) => r.shutdown().catch(() => undefined)));
    await this.opts.store?.flush();
    await this.global.flush();
    for (const c of this.lobby) c.close();
  }

  /** No model given: the backend's pick among the models it lists (waits briefly for the listing), else its default. */
  private async listedDefault(factory: AgentFactory): Promise<string> {
    if (!factory.pickDefault) return this.defaultModel || factory.defaultModel;
    if (this.models?.factory !== factory) {
      const listing = factory.listModels();
      listing.catch(() => {
        if (this.models?.models === listing) this.models = undefined;
      });
      this.models = { factory, models: listing };
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const models = await Promise.race([this.models.models, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), 15_000)))]);
      return factory.pickDefault(models) || factory.defaultModel;
    } catch {
      return factory.defaultModel;
    } finally {
      clearTimeout(timer);
    }
  }

  private async sendModels(ws: WebSocket): Promise<void> {
    // First run: no backend was chosen yet (the Agent step has its own model field); don't start one.
    if (this.opts.agents?.settings.firstRun) {
      this.send(ws, { type: "models", models: [], defaultModel: "" });
      return;
    }
    const factory = this.factory;
    if (this.models?.factory !== factory) {
      const listing = factory.listModels();
      this.models = { factory, models: listing };
      listing.catch(() => {
        if (this.models?.models === listing) this.models = undefined;
      });
    }
    const pending = this.models;
    try {
      let models = await pending.models;
      if (this.models !== pending) return;
      const chosen = factory.pickDefault ? factory.pickDefault(models) : pickDefaultModel(models, factory.defaultModel);
      if (chosen && !models.some((m) => m.id === chosen)) models = [{ id: chosen, name: chosen }, ...models];
      this.defaultModel = chosen || factory.defaultModel;
      this.send(ws, { type: "models", models, defaultModel: this.defaultModel });
    } catch (e) {
      if (this.models && this.models !== pending) return;
      const fallback = factory.defaultModel;
      this.send(ws, { type: "models", models: fallback ? [{ id: fallback, name: fallback }] : [], defaultModel: fallback });
      this.send(ws, { type: "error", message: `Could not list models: ${(e as Error).message}` });
    }
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}

/** A path under the home folder as ~/…, for display. */
export function tildify(p: string): string {
  const home = os.homedir();
  return p === home ? "~" : p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}
