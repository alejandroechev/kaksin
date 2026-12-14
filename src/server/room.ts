import fs from "node:fs/promises";
import { WebSocket } from "ws";
import { PauseGate } from "./core/clock";
import { PairSession, transcriptSummary } from "./session";
import { listFiles } from "./files";
import { resolveInWorkspace } from "./core/paths";
import type { AgentFactory } from "./agent/types";
import type { UiPort } from "./tools/toolHost";
import type { SessionStore, StoredSession } from "./sessionStore";
import type { AgentKind, ProviderId } from "../shared/agents";
import { listStatus, type SessionSummary } from "../shared/sessions";
import { applySettings, type AgentStatus, type ClientMessage, type ServerMessage, type SessionInfo, type Settings, type TranscriptEntry, type TranscriptRole, type WorkFiles } from "../shared/protocol";

export const MAX_TRANSCRIPT_IN_MEMORY = 1000;

export interface RoomDeps {
  id: string;
  title: string;
  createdAt: number;
  info: Omit<SessionInfo, "id" | "title">;
  agent: { kind: AgentKind; provider: ProviderId; label: string };
  settings: Settings;
  /** The backend for this session's SDK, provider and model (built when first needed). */
  factory: () => AgentFactory;
  store?: SessionStore;
  /** The session list changed (status, title, activity). */
  onChange: () => void;
  /** Called before a backend is created (the hub may end an idle session to stay under the limit). */
  beforeLive: (room: Room) => Promise<void>;
  defaultWorkspace: string;
  defaultModel: () => string;
  commandTimeoutMs?: number;
  /** Restored from the store. */
  stored?: StoredSession;
}

/**
 * One pairing session and the browsers attached to it: its own gate (rewind holds),
 * speech, status, transcript, work files and live document. Its backend may be live,
 * or not (a stored session): it's re-created, resuming the conversation, when the
 * navigator next speaks.
 */
export class Room implements UiPort {
  readonly id: string;
  title: string;
  readonly createdAt: number;
  updatedAt: number;
  readonly gate = new PauseGate();
  readonly clients = new Set<WebSocket>();
  private holds = new Map<WebSocket, boolean>();
  private audible = new Map<WebSocket, boolean>();
  settings: Settings;
  status: AgentStatus = "idle";
  private transcriptLog: TranscriptEntry[] = [];
  private seq = 0;
  private files: string[] = [];
  private work: WorkFiles = { editing: null, unfinished: [] };
  private liveDoc: { path: string; content: string } | null = null;
  /** Each file the driver edited this lifetime, as it was before its first edit (the change marks' baseline after a reload). */
  private baselines = new Map<string, string | null>();
  private filesTimer: NodeJS.Timeout | undefined;
  readonly session: PairSession;
  private factoryCache: AgentFactory | undefined;
  /** The backend's resume handle while it isn't live (from the store, or taken when it ended). */
  private storedResume: { kind: AgentKind; handle: unknown } | undefined;
  private liveRequest: Promise<void> | undefined;
  /** Opened from the store and not live yet (the "Resumed" note). */
  private resumedFromStore: boolean;
  private disposed = false;

  constructor(private readonly deps: RoomDeps) {
    this.id = deps.id;
    this.title = deps.title;
    this.createdAt = deps.createdAt;
    this.updatedAt = deps.stored?.updatedAt ?? Date.now();
    this.settings = { ...deps.settings };
    const s = deps.stored;
    if (s) {
      this.transcriptLog = s.transcript.slice(-MAX_TRANSCRIPT_IN_MEMORY);
      this.seq = this.transcriptLog.reduce((m, e) => Math.max(m, e.id), 0);
      this.work = s.work;
      this.files = s.files ?? [];
      this.storedResume = s.resume;
    }
    this.resumedFromStore = !!s;
    this.session = new PairSession({
      info: this.info,
      factory: this.factory,
      ui: this,
      gate: this.gate,
      settings: () => this.settings,
      hasListeners: () => [...this.clients].some((c) => this.audible.get(c) !== false),
      commandTimeoutMs: deps.commandTimeoutMs,
    });
  }

  get info(): SessionInfo {
    return { id: this.id, title: this.title, ...this.deps.info };
  }

  get agentKind(): AgentKind {
    return this.deps.agent.kind;
  }

  /** The backend, built once (a lazy proxy so the session can be created before it's needed). */
  private get factory(): AgentFactory {
    const build = () => (this.factoryCache ??= this.deps.factory());
    return {
      kind: this.deps.agent.kind,
      get defaultModel() {
        return build().defaultModel;
      },
      listModels: () => build().listModels(),
      create: (o) => build().create(o),
      shutdown: async () => {},
    };
  }

  get live(): boolean {
    return this.session.live;
  }

  /** Busy: a turn is going (or waiting for the navigator's answer). */
  get busy(): boolean {
    return this.live && this.status !== "idle";
  }

  summary(): SessionSummary {
    return {
      id: this.id,
      title: this.title,
      workspace: this.deps.info.workspace,
      workspaceLabel: this.deps.info.workspaceLabel,
      agentLabel: this.deps.agent.label,
      model: this.deps.info.model,
      status: listStatus(this.status, this.live),
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }

  // ---- browsers ----

  attach(ws: WebSocket): void {
    this.clients.add(ws);
    this.send(ws, {
      type: "hello",
      status: this.status,
      settings: this.settings,
      session: this.info,
      transcript: this.transcriptLog.slice(-300),
      files: this.files,
      work: this.work,
      liveDoc: this.work.editing ? this.liveDoc : null,
      defaultWorkspace: this.deps.defaultWorkspace,
      defaultModel: this.deps.defaultModel(),
      agentKind: this.deps.agent.kind,
      agentLabel: this.deps.agent.label,
      paused: this.gate.paused,
      resumed: this.resumedFromStore && !this.live,
      baselines: Object.fromEntries(this.baselines),
    });
  }

  /** A browser left (closed, or moved to another session): it can't hold the driver any more. */
  detach(ws: WebSocket): void {
    if (!this.clients.delete(ws)) return;
    this.holds.delete(ws);
    this.audible.delete(ws);
    this.applyHolds();
    // Nobody is left to report speech completion: don't leave the agent hanging.
    if (![...this.clients].some((c) => this.audible.get(c) !== false)) this.session.speech.releaseAll();
  }

  /** The gate is held while any attached browser holds; every one of them hears about changes. */
  private applyHolds(): void {
    const held = [...this.holds.values()].some(Boolean);
    if (held === this.gate.paused) return;
    if (held) this.gate.pause();
    else this.gate.resume();
    this.broadcast({ type: "paused", paused: held });
  }

  async handle(msg: ClientMessage, from: WebSocket): Promise<void> {
    switch (msg.type) {
      case "utterance":
        await this.ensureLive();
        this.session.utterance(msg.text, msg.message, msg.label);
        break;
      case "speech_done":
        this.session.speech.done(msg.id);
        break;
      case "settings":
        applySettings(this.settings, msg);
        this.broadcast({ type: "settings", settings: this.settings });
        this.persist();
        break;
      case "audible":
        this.audible.set(from, msg.audible === true);
        if (!msg.audible && ![...this.clients].some((c) => this.audible.get(c) !== false)) this.session.speech.releaseAll();
        break;
      case "hold": {
        this.holds.set(from, msg.hold === true);
        this.applyHolds();
        const id = msg.rewind;
        if (msg.hold && typeof id === "number") {
          // The gate is held from now on, so nothing new starts; the rewind may begin once
          // no save or command is in flight (disk never changes while the navigator is behind).
          const long = this.gate.inFlight().find((k): k is "write" | "command" => k === "write" || k === "command");
          if (long) this.send(from, { type: "rewind_pending", id, kind: long });
          void this.gate.drained().then(() => this.send(from, { type: "rewind_ready", id }));
        }
        break;
      }
      case "open_file": {
        let content: string | null = null;
        try {
          content = await fs.readFile(resolveInWorkspace(this.deps.info.workspace, msg.path), "utf8");
        } catch {
          content = null;
        }
        this.send(from, { type: "file_content", path: msg.path, content });
        break;
      }
      default:
        break;
    }
  }

  // ---- the backend ----

  /** A new session: the backend starts on the task. */
  async start(): Promise<void> {
    await this.deps.beforeLive(this);
    this.transcript("system", `Session started in ${this.deps.info.workspaceLabel} with ${this.deps.info.model} (${this.deps.agent.label}).`);
    this.transcript("navigator", this.deps.info.task);
    this.files = await listFiles(this.deps.info.workspace);
    this.broadcast({ type: "files", files: this.files });
    this.setStatus("thinking");
    try {
      await this.session.start();
    } catch (e) {
      this.setStatus("idle");
      this.transcript("system", `Could not start the driver: ${(e as Error).message}`);
      throw e;
    }
  }

  /** A stored (or ended) session: re-create its backend, continuing the conversation if it can. */
  ensureLive(): Promise<void> {
    if (this.live) return Promise.resolve();
    this.liveRequest ??= (async () => {
      try {
        await this.deps.beforeLive(this);
        const outcome = await this.session.resume(this.storedResume?.handle, transcriptSummary(this.deps.info.task, this.transcriptLog, this.files));
        this.transcript("system", outcome === "resumed" ? `Resumed with ${this.deps.info.model} (${this.deps.agent.label}).` : `Restarted the driver with ${this.deps.info.model} (${this.deps.agent.label}).`);
        this.resumedFromStore = false;
        this.deps.onChange();
      } finally {
        this.liveRequest = undefined;
      }
    })();
    return this.liveRequest;
  }

  /** Ends the backend (it can resume later); the session stays listed. */
  async end(): Promise<void> {
    if (!this.live) return;
    const handle = this.session.resumeHandle();
    if (handle !== undefined) this.storedResume = { kind: this.deps.agent.kind, handle };
    await this.session.dispose();
    this.status = "idle";
    this.broadcast({ type: "status", status: "idle" });
    this.transcript("system", "Session ended. It resumes when you speak to it again.");
  }

  // ---- UiPort ----

  broadcast(msg: ServerMessage): void {
    this.track(msg);
    const data = JSON.stringify(msg);
    for (const c of this.clients) {
      // Only a tab that may speak gets the speech (the others show subtitles).
      if (msg.type === "speak" && this.audible.get(c) === false) continue;
      if (c.readyState === WebSocket.OPEN) c.send(data);
    }
  }

  setStatus(status: AgentStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.broadcast({ type: "status", status });
    this.touch();
  }

  transcript(role: TranscriptRole, text: string): void {
    const entry: TranscriptEntry = { id: ++this.seq, role, text, ts: Date.now() };
    this.transcriptLog.push(entry);
    if (this.transcriptLog.length > MAX_TRANSCRIPT_IN_MEMORY) this.transcriptLog.splice(0, this.transcriptLog.length - MAX_TRANSCRIPT_IN_MEMORY);
    this.broadcast({ type: "transcript", entry });
    this.touch();
  }

  filesChanged(): void {
    if (this.filesTimer) return;
    this.filesTimer = setTimeout(async () => {
      this.filesTimer = undefined;
      if (this.disposed) return;
      this.files = await listFiles(this.deps.info.workspace);
      this.broadcast({ type: "files", files: this.files });
      this.persist();
    }, 150);
  }

  private track(msg: ServerMessage): void {
    const d = this.liveDoc;
    switch (msg.type) {
      case "work_files":
        this.work = { editing: msg.editing, unfinished: msg.unfinished };
        this.persist();
        break;
      case "editor_open":
        if (!this.baselines.has(msg.path)) this.baselines.set(msg.path, msg.original !== undefined ? msg.original : msg.content);
        this.liveDoc = { path: msg.path, content: msg.content };
        break;
      case "editor_rollback":
      case "editor_saved":
        this.liveDoc = { path: msg.path, content: msg.content };
        break;
      case "editor_insert":
        if (d?.path === msg.path) d.content = d.content.slice(0, msg.at) + msg.text + d.content.slice(msg.at);
        break;
      case "editor_delete":
        if (d?.path === msg.path) d.content = d.content.slice(0, msg.from) + d.content.slice(msg.to);
        break;
    }
  }

  // ---- persistence ----

  /** Activity: the list shows it, and the session is saved (debounced). */
  private touch(): void {
    this.updatedAt = Date.now();
    this.persist();
    this.deps.onChange();
  }

  rename(title: string): void {
    this.title = title;
    this.persist();
    this.deps.onChange();
  }

  persist(): void {
    if (this.disposed) return;
    this.deps.store?.schedule(this.id, () => this.toRecord());
  }

  toRecord(): StoredSession {
    const handle = this.live ? this.session.resumeHandle() : undefined;
    const resume = handle !== undefined ? { kind: this.deps.agent.kind, handle } : this.storedResume;
    return {
      version: 1,
      id: this.id,
      title: this.title,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      workspace: this.deps.info.workspace,
      agent: { kind: this.deps.agent.kind, provider: this.deps.agent.provider, model: this.deps.info.model, label: this.deps.agent.label },
      task: this.deps.info.task,
      transcript: this.transcriptLog,
      work: this.work,
      files: this.files,
      status: listStatus(this.status, this.live),
      settings: this.settings,
      ...(resume ? { resume } : {}),
    };
  }

  /** Server shutdown: saved (with the resume handle), then the backend is closed. */
  async shutdown(): Promise<void> {
    if (this.live) {
      const handle = this.session.resumeHandle();
      if (handle !== undefined) this.storedResume = { kind: this.deps.agent.kind, handle };
    }
    this.persist();
    this.disposed = true;
    clearTimeout(this.filesTimer);
    await this.session.dispose();
    for (const c of this.clients) c.close();
  }

  /** Deleted: the backend is closed and its browsers are told. */
  async delete(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.filesTimer);
    for (const c of this.clients) this.send(c, { type: "session_gone", id: this.id });
    await this.session.dispose();
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}
