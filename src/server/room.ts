import { dropRecent, MAX_RECENT_FILES, pushRecent } from "../shared/recentFiles";
import fs from "node:fs/promises";
import { WebSocket } from "ws";
import { PauseGate } from "./core/clock";
import { PairSession, transcriptSummary } from "./session";
import { listFiles } from "./files";
import { resolveInWorkspace } from "./core/paths";
import { conditionalWrite } from "./core/safeWrite";
import type { AgentFactory } from "./agent/types";
import type { RenderReply, RenderRequest, UiPort } from "./tools/toolHost";
import type { SessionStore, StoredSession } from "./sessionStore";
import type { WorkspaceBoards } from "./boards";
import { boardNameOf, isBoardPath, sameBoardName, type BoardMeta } from "../shared/boards";
import { setLabelInScene } from "../shared/sketch";
import type { AgentKind, ProviderId } from "../shared/agents";
import { listStatus, type SessionSummary } from "../shared/sessions";
import { API_OWNER, WheelController, DEFAULT_WHEEL_GRACE_MS } from "./wheelController";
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
  /** How long a driving tab may be gone (a reload) before the wheel is handed back for it. */
  wheelGraceMs?: number;
  /** This workspace's design boards (shared with every session on the folder). */
  boards?: WorkspaceBoards;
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
  private readonly globalSettings: Settings;
  /** The player's speed: this session's own (its tabs share one driver), not a global setting. */
  private rate: number;
  status: AgentStatus = "idle";
  private transcriptLog: TranscriptEntry[] = [];
  private seq = 0;
  private files: string[] = [];
  private work: WorkFiles = { editing: null, unfinished: [] };
  private liveDoc: { path: string; content: string } | null = null;
  /** Files opened by the navigator or worked on by the agent, newest first. */
  private recentFiles: string[] = [];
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
  /** The socket that holds the wheel's lease (one at a time); null while it's away (or the API drives). */
  private driver: WebSocket | null = null;
  /** The navigator at the wheel. */
  readonly wheel: WheelController;

  constructor(private readonly deps: RoomDeps) {
    this.id = deps.id;
    this.title = deps.title;
    this.createdAt = deps.createdAt;
    this.updatedAt = deps.stored?.updatedAt ?? Date.now();
    // The global settings object itself (a change anywhere applies here too), plus this session's player speed.
    this.globalSettings = deps.settings;
    this.rate = typeof deps.stored?.settings?.rate === "number" ? deps.stored.settings.rate : 1;
    const s = deps.stored;
    if (s) {
      this.transcriptLog = s.transcript.slice(-MAX_TRANSCRIPT_IN_MEMORY);
      this.seq = this.transcriptLog.reduce((m, e) => Math.max(m, e.id), 0);
      this.work = s.work;
      this.files = s.files ?? [];
      this.recentFiles = Array.isArray(s.recentFiles) ? s.recentFiles.filter((p): p is string => typeof p === "string").slice(0, MAX_RECENT_FILES) : [];
      this.storedResume = s.resume;
    }
    const pendingNotice = s?.wheelNotice;
    this.resumedFromStore = !!s;
    this.session = new PairSession({
      info: this.info,
      factory: this.factory,
      ui: this,
      gate: this.gate,
      settings: () => this.settings,
      hasListeners: () => [...this.clients].some((c) => this.audible.get(c) !== false),
      commandTimeoutMs: deps.commandTimeoutMs,
      onStepEnd: () => this.wheel.stepEnded(),
      onQuestionWaiting: () => this.wheel.questionWaiting(),
      ...(deps.boards ? { boards: deps.boards } : {}),
      render: (req, ms) => this.render(req, ms),
      boardList: () => this.boardCache,
    });
    this.wheel = new WheelController({
      workspace: deps.info.workspace,
      session: this.session,
      live: () => this.live,
      applyHolds: () => this.applyHolds(),
      settled: () => this.settled(),
      announce: () => this.announceWheel(),
      broadcast: (m) => this.broadcast(m),
      reply: (owner, m) => {
        if (owner !== API_OWNER && this.driver && this.wheel.owner === owner) this.send(this.driver, m);
      },
      transcript: (role, text) => this.transcript(role, text),
      saved: (rel, before) => {
        if (!this.baselines.has(rel)) this.baselines.set(rel, before);
        this.filesChanged();
        this.touch();
      },
      ownerConnected: (owner) => owner === API_OWNER || (this.driver !== null && this.wheel.owner === owner),
      graceMs: deps.wheelGraceMs ?? (Number(process.env.KAKSIN_WHEEL_GRACE_MS) || DEFAULT_WHEEL_GRACE_MS),
      // A board saved at the wheel goes to the board store (never the workspace).
      write: async (root, rel, content, expected, opts) => {
        if (!isBoardPath(rel)) return conditionalWrite(root, rel, content, expected);
        const boards = this.deps.boards;
        if (!boards) return { ok: false, reason: "path", message: "Boards aren't available in this session." };
        const out = await boards.write(boardNameOf(rel)!, content, expected, opts?.boardId ? { id: opts.boardId } : {});
        return out.ok ? { ok: true, before: out.before, ...(out.content !== content ? { content: out.content } : {}) } : { ok: false, reason: out.reason === "conflict" ? "conflict" : "io", message: out.message, ...(out.disk !== undefined ? { disk: out.disk } : {}) };
      },
    });
    this.wheel.pendingNotice = pendingNotice;
    this.unwatchBoards = deps.boards?.watch(() => void this.sendBoards());
    void deps.boards?.list().then((list) => (this.boardCache = list), () => undefined);
  }

  private readonly unwatchBoards: (() => void) | undefined;
  /** The workspace's boards as last listed (each prompt carries them). */
  private boardCache: BoardMeta[] = [];

  /** This workspace's boards: to one tab, or (a change) to every tab. */
  private async sendBoards(ws?: WebSocket): Promise<void> {
    const boards = this.deps.boards;
    if (!boards || this.disposed) return;
    const list = await boards.list().catch(() => []);
    this.boardCache = list;
    const msg: ServerMessage = { type: "boards", boards: list };
    if (ws) this.send(ws, msg);
    else this.broadcast(msg);
  }

  get boards(): WorkspaceBoards | undefined {
    return this.deps.boards;
  }

  /** The boards over HTTP (GET /api/sessions/<id>/boards[/<name>]): the list, or one board with its content. */
  async boardsApi(name?: string): Promise<{ status: number; body: unknown }> {
    const boards = this.deps.boards;
    if (!boards) return { status: 404, body: { error: "This session has no boards." } };
    if (name === undefined) return { status: 200, body: await boards.list() };
    const board = await boards.read(name);
    return board ? { status: 200, body: board } : { status: 404, body: { error: `There's no board named "${name}".` } };
  }

  private readonly renders = new Map<string, (reply: RenderReply) => void>();
  private renderSeq = 0;

  /** Asks this session's pages to render (Mermaid, PNG, SVG); the first answer wins. */
  render(req: RenderRequest, timeoutMs: number): Promise<RenderReply> {
    const pages = [...this.clients].filter((c) => c.readyState === WebSocket.OPEN);
    if (pages.length === 0) return Promise.resolve({ ok: false, error: "no page is open to render it (open the session in a browser)." });
    const id = `r${++this.renderSeq}`;
    return new Promise<RenderReply>((resolve) => {
      const timer = setTimeout(() => {
        this.renders.delete(id);
        resolve({ ok: false, error: "no page answered in time (is the session open in a browser?)." });
      }, timeoutMs);
      timer.unref?.();
      this.renders.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      const msg: ServerMessage = req.kind === "mermaid" ? { type: "board_render", id, kind: "mermaid", source: req.source } : { type: "board_render", id, kind: req.kind, scene: req.scene };
      const data = JSON.stringify(msg);
      for (const c of pages) c.send(data);
    });
  }

  /** A board save's frame carries the board's type (a rewind shows a renamed or deleted board as what it was) and id (whose content it is). */
  private withBoardType<M extends ServerMessage>(msg: M): M {
    if (msg.type !== "wheel_saved" || !isBoardPath(msg.path) || msg.boardType) return msg;
    const name = boardNameOf(msg.path)!;
    const b = this.boardCache.find((x) => sameBoardName(x.name, name));
    return b ? { ...msg, boardType: b.type, boardId: b.id } : msg;
  }

  /** My own board edits while the agent is idle: one navigator chapter per board per idle spell (negative "drives"). */
  private idleDrive = -1;
  private readonly idleOriginals = new Map<string, string>();

  /** The agent started working: my next idle edits are a new chapter. */
  private agentWorked(): void {
    if (this.idleOriginals.size === 0) return;
    this.idleDrive--;
    this.idleOriginals.clear();
  }

  private async ownBoardSave(from: WebSocket, msg: Extract<ClientMessage, { type: "board_save" }>): Promise<void> {
    const rev = typeof msg.rev === "number" && Number.isFinite(msg.rev) ? msg.rev : undefined;
    const fail = (message: string, extra: { conflict?: boolean; disk?: string | null; busy?: boolean } = {}) =>
      this.send(from, { type: "wheel_error", path: String(msg.path ?? ""), message, ...(rev !== undefined ? { rev } : {}), ...extra });
    const name = boardNameOf(msg.path);
    if (!this.deps.boards || name === null || typeof msg.content !== "string") return fail("That isn't a board.");
    if (this.busy || this.wheel.state !== "agent") return fail("The agent is working: take the wheel to edit the board.", { busy: true });
    const out = await this.deps.boards.write(name, msg.content, typeof msg.expected === "string" ? msg.expected : null, typeof msg.boardId === "string" ? { id: msg.boardId } : {});
    if (!out.ok) return fail(out.message, out.reason === "conflict" ? { conflict: true, disk: out.disk ?? null } : {});
    const path = msg.path;
    if (!this.idleOriginals.has(path)) this.idleOriginals.set(path, out.before);
    if (!this.baselines.has(path)) this.baselines.set(path, out.before);
    const frame = this.withBoardType({ type: "wheel_saved" as const, path, content: out.content, original: this.idleOriginals.get(path)!, created: false, drive: this.idleDrive } as Extract<ServerMessage, { type: "wheel_saved" }>);
    this.track(frame);
    const data = JSON.stringify(frame);
    for (const c of this.clients) if (c !== from && c.readyState === WebSocket.OPEN) c.send(data);
    this.send(from, { ...frame, ...(rev !== undefined ? { rev } : {}) });
    this.touch();
  }

  /** A board action from a tab (create, rename, delete); a failure is that tab's error. */
  private async boardAction(from: WebSocket, run: (boards: WorkspaceBoards) => Promise<unknown>): Promise<void> {
    const boards = this.deps.boards;
    if (!boards) {
      this.send(from, { type: "error", message: "Boards aren't available in this session." });
      return;
    }
    try {
      await run(boards);
    } catch (e) {
      this.send(from, { type: "error", message: (e as Error).message });
    }
  }

  /** None of the agent's effects is in flight: no token in the gate (a save, a command, a read's hold) and no approved read still running. */
  private async settled(): Promise<void> {
    for (;;) {
      await this.gate.drained();
      await this.session.tools.readsSettled();
      if (!this.gate.busy) return;
    }
  }

  /** The principal of `ws`: its lease while it holds the wheel, else null. */
  private principal(ws: WebSocket): string | null {
    return ws === this.driver ? this.wheel.owner : null;
  }

  /** What `ws` hears about the wheel: who drives, whether it's them — and only the driver gets the lease. */
  private wheelFrame(ws: WebSocket): ServerMessage {
    const mine = this.driver === ws && this.wheel.owner !== null;
    const owner = this.wheel.owner;
    return { type: "wheel", state: this.wheel.shownState, mine, ...(mine && owner?.startsWith("lease:") ? { lease: owner.slice(6) } : {}) };
  }

  /** Each tab hears who drives, and whether it's them. */
  private announceWheel(): void {
    if (this.wheel.owner === null) this.driver = null;
    for (const c of this.clients) this.send(c, this.wheelFrame(c));
  }

  /** A socket presents a drive's lease (a reload): it becomes the one driving socket; any other loses it. */
  private claimLease(ws: WebSocket, lease: string): void {
    if (typeof lease !== "string" || this.wheel.owner !== `lease:${lease}`) return;
    const old = this.driver;
    this.driver = ws;
    this.wheel.reconnected(this.wheel.owner);
    if (old && old !== ws) this.send(old, this.wheelFrame(old));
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
      ...(this.deps.info.branch ? { branch: this.deps.info.branch } : {}),
      agentLabel: this.deps.agent.label,
      model: this.deps.info.model,
      status: listStatus(this.status, this.live),
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }

  // ---- browsers ----

  attach(ws: WebSocket, opts: { lease?: string } = {}): void {
    this.clients.add(ws);
    if (opts.lease) this.claimLease(ws, opts.lease);
    this.send(ws, {
      type: "hello",
      status: this.status,
      settings: this.settings,
      session: this.info,
      transcript: this.transcriptLog.slice(-300),
      files: this.files,
      work: this.work,
      // The file being typed, or — while the navigator drives — the one they saved last (a reload reopens it).
      liveDoc: this.work.editing || this.wheel.holds ? this.liveDoc : null,
      defaultWorkspace: this.deps.defaultWorkspace,
      defaultModel: this.deps.defaultModel(),
      agentKind: this.deps.agent.kind,
      agentLabel: this.deps.agent.label,
      paused: this.gate.paused,
      resumed: this.resumedFromStore && !this.live,
      baselines: Object.fromEntries(this.baselines),
      recentFiles: this.recentFiles,
    });
    this.send(ws, this.wheelFrame(ws));
    void this.sendBoards(ws);
  }

  /** A browser left (closed, or moved to another session): it can't hold the driver any more. */
  detach(ws: WebSocket): void {
    if (!this.clients.delete(ws)) return;
    this.holds.delete(ws);
    this.audible.delete(ws);
    this.applyHolds();
    if (this.driver === ws) {
      this.driver = null;
      this.wheel.disconnected();
    }
    // Nobody is left to report speech completion: don't leave the agent hanging.
    if (![...this.clients].some((c) => this.audible.get(c) !== false)) this.session.speech.releaseAll();
  }

  /** The gate is held while any attached browser holds; every one of them hears about changes. */
  private applyHolds(): void {
    // A navigator at the wheel holds the agent like a rewind does.
    const held = [...this.holds.values()].some(Boolean) || this.wheel.holds;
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
      case "wheel": {
        if (msg.action === "take") {
          if (this.wheel.owner !== null) {
            this.send(from, { type: "wheel_error", path: "", message: "The wheel is already taken." });
            break;
          }
          // A new drive, a new credential: only this socket (or a reload presenting it) drives.
          const owner = `lease:${WheelController.newLease()}`;
          this.driver = from;
          if (this.wheel.take(owner) === null) this.driver = null;
          break;
        }
        const owner = this.principal(from);
        if (owner === null) {
          this.send(from, { type: "wheel_error", path: "", message: "You don't have the wheel." });
          break;
        }
        if (msg.action === "take_now") this.wheel.takeNow(owner);
        else if (msg.action === "handback") await this.handBackWheel(owner, typeof msg.note === "string" ? msg.note : "");
        break;
      }
      case "wheel_save": {
        if (typeof msg.path !== "string" || typeof msg.content !== "string") break;
        const rev = typeof msg.rev === "number" && Number.isFinite(msg.rev) ? msg.rev : undefined;
        const owner = this.principal(from);
        if (owner === null) this.send(from, { type: "wheel_error", path: msg.path, message: "Only the navigator at the wheel can save.", ...(rev !== undefined ? { rev } : {}) });
        else await this.wheel.save(owner, msg.path, msg.content, typeof msg.expected === "string" ? msg.expected : null, rev, typeof msg.boardId === "string" ? msg.boardId : undefined);
        break;
      }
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
      case "recent_file":
        if (typeof msg.path === "string" && msg.path.length > 0 && msg.path.length <= 1000) this.setRecent(pushRecent(this.recentFiles, msg.path));
        break;
      case "board_rendered": {
        const waiting = this.renders.get(String(msg.id));
        if (!waiting) break;
        this.renders.delete(String(msg.id));
        waiting(msg.ok === true && typeof msg.data === "string" ? { ok: true, data: msg.data } : { ok: false, error: typeof msg.error === "string" ? msg.error : "The page couldn't render it." });
        break;
      }
      case "board_export": {
        const formats = ["md", "excalidraw", "svg", "png"];
        if (!formats.includes(String(msg.format))) break;
        const out = await this.session.tools.exportForNavigator({ board: String(msg.board ?? ""), format: msg.format, ...(typeof msg.folder === "string" ? { folder: msg.folder } : {}), ...(typeof msg.data === "string" ? { data: msg.data } : {}), ...(typeof msg.boardId === "string" ? { boardId: msg.boardId } : {}), ...(typeof msg.content === "string" ? { content: msg.content } : {}) });
        this.send(from, out.ok ? { type: "board_exported", board: String(msg.board), path: out.path } : { type: "board_exported", board: String(msg.board), error: out.error });
        break;
      }
      case "board_save":
        await this.ownBoardSave(from, msg);
        break;
      case "board_create":
        await this.boardAction(from, (b) => b.create(String(msg.name ?? ""), msg.boardType));
        break;
      case "board_rename":
        await this.boardAction(from, (b) => b.rename(String(msg.name ?? ""), String(msg.to ?? "")));
        break;
      case "board_delete":
        await this.boardAction(from, (b) => b.delete(String(msg.name ?? "")));
        break;
      case "open_file": {
        let content: string | null = null;
        let boardId: string | undefined;
        try {
          if (isBoardPath(msg.path)) {
            const board = await this.deps.boards?.read(boardNameOf(msg.path)!);
            content = board?.content ?? null;
            boardId = board?.id;
          } else content = await fs.readFile(resolveInWorkspace(this.deps.info.workspace, msg.path), "utf8");
        } catch {
          content = null;
        }
        // A board's content says whose it is (a tab never takes a replaced board's for the new one's).
        this.send(from, { type: "file_content", path: msg.path, content, ...(boardId ? { boardId } : {}) });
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

  /**
   * The wheel over HTTP (POST /api/sessions/<id>/wheel), for scripts: the same actions as a
   * tab, with "api" as the driver. `save` writes like the driving tab's autosave.
   */
  async wheelApi(body: { action?: unknown; note?: unknown; path?: unknown; content?: unknown; expected?: unknown; boardId?: unknown }): Promise<{ status: number; body: unknown }> {
    const note = typeof body.note === "string" ? body.note : "";
    switch (body.action) {
      case "take": {
        if (this.wheel.owner !== null) return { status: 409, body: { error: "The wheel is already taken." } };
        this.driver = null;
        const state = this.wheel.take(API_OWNER);
        return state ? { status: 200, body: { state } } : { status: 409, body: { error: "The wheel is already taken." } };
      }
      case "take_now":
        return this.wheel.takeNow(API_OWNER) ? { status: 200, body: { state: this.wheel.shownState } } : { status: 409, body: { error: "No handover is pending." } };
      case "state":
        return { status: 200, body: { state: this.wheel.shownState, api: this.wheel.owner === API_OWNER } };
      case "handback":
        return (await this.handBackWheel(API_OWNER, note)) ? { status: 200, body: { state: this.wheel.shownState } } : { status: 409, body: { error: "You don't have the wheel (or a save failed)." } };
      case "save": {
        if (typeof body.path !== "string" || typeof body.content !== "string") return { status: 400, body: { error: "Give a path and the content." } };
        const error = await this.wheel.save(API_OWNER, body.path, body.content, typeof body.expected === "string" ? body.expected : null, undefined, typeof body.boardId === "string" ? body.boardId : undefined);
        return error ? { status: 400, body: { error } } : { status: 200, body: { ok: true } };
      }
      default:
        return { status: 400, body: { error: "action must be take, take_now, state, handback or save." } };
    }
  }

  /** Hands the wheel back; with no live backend, what changed is kept (and stored) for when it resumes. */
  async handBackWheel(owner: string, note: string): Promise<boolean> {
    const ok = await this.wheel.handBack(owner, note);
    if (ok && this.wheel.pendingNotice && !this.live) this.persist();
    return ok;
  }

  /** The settings this session runs with: the global ones and its own player speed. */
  get settings(): Settings {
    return { ...this.globalSettings, rate: this.rate };
  }

  /** Its tabs' player speed (clamped like any setting); they all hear it. */
  setRate(rate: unknown): void {
    const s = { ...this.settings };
    applySettings(s, { rate });
    this.rate = s.rate ?? 1;
    this.settingsChanged();
    this.persist();
  }

  /** The settings changed (global, or this session's speed): its tabs hear them. */
  settingsChanged(): void {
    this.broadcast({ type: "settings", settings: this.settings });
  }

  /** A stored (or ended) session: re-create its backend, continuing the conversation if it can. */
  ensureLive(): Promise<void> {
    if (this.live) return Promise.resolve();
    this.liveRequest ??= (async () => {
      try {
        await this.deps.beforeLive(this);
        const outcome = await this.session.resume(this.storedResume?.handle, transcriptSummary(this.deps.info.task, this.transcriptLog, this.files));
        // The navigator drove when Kaksin stopped (or while it wasn't live): the agent hears what changed.
        const notice = this.wheel.pendingNotice;
        this.wheel.pendingNotice = undefined;
        if (notice) this.session.addNotice(notice);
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
    await this.wheel.stopDriving();
    this.applyHolds();
    this.announceWheel();
    const handle = this.session.resumeHandle();
    if (handle !== undefined) this.storedResume = { kind: this.deps.agent.kind, handle };
    await this.session.dispose();
    this.status = "idle";
    this.broadcast({ type: "status", status: "idle" });
    this.transcript("system", "Session ended. It resumes when you speak to it again.");
  }

  // ---- UiPort ----

  broadcast(msg: ServerMessage): void {
    msg = this.withBoardType(msg);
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
    if (status !== "idle") this.agentWorked();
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

  /** The session's recent files: told to its tabs and stored. */
  private setRecent(next: string[]): void {
    if (next.length === this.recentFiles.length && next.every((p, i) => p === this.recentFiles[i])) return;
    this.recentFiles = next;
    this.broadcast({ type: "recent_files", files: next });
    this.persist();
  }

  private track(msg: ServerMessage): void {
    const d = this.liveDoc;
    if (msg.type === "editor_open" || msg.type === "wheel_saved") this.setRecent(pushRecent(this.recentFiles, msg.path));
    else if (msg.type === "editor_removed") this.setRecent(dropRecent(this.recentFiles, msg.path));
    switch (msg.type) {
      case "work_files":
        this.work = { editing: msg.editing, unfinished: msg.unfinished };
        this.persist();
        break;
      case "editor_open":
        if (!this.baselines.has(msg.path)) this.baselines.set(msg.path, msg.original !== undefined ? msg.original : msg.content);
        this.liveDoc = { path: msg.path, content: msg.content };
        break;
      case "wheel_saved":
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
      case "editor_removed":
        // A reload shows no document for a file that's gone.
        if (d?.path === msg.path) this.liveDoc = null;
        break;
      case "editor_scene":
        this.liveDoc = { path: msg.path, content: msg.content };
        break;
      case "editor_label":
        if (d?.path === msg.path) d.content = setLabelInScene(d.content, msg.id, msg.text);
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
      ...(this.deps.info.branch ? { branch: this.deps.info.branch } : {}),
      agent: { kind: this.deps.agent.kind, provider: this.deps.agent.provider, model: this.deps.info.model, label: this.deps.agent.label },
      task: this.deps.info.task,
      transcript: this.transcriptLog,
      work: this.work,
      files: this.files,
      status: listStatus(this.status, this.live),
      settings: this.settings,
      ...(resume ? { resume } : {}),
      ...(this.wheel.pendingNotice ? { wheelNotice: this.wheel.pendingNotice } : {}),
      ...(this.recentFiles.length ? { recentFiles: this.recentFiles } : {}),
    };
  }

  /** Server shutdown: saved (with the resume handle), then the backend is closed. */
  async shutdown(): Promise<void> {
    this.unwatchBoards?.();
    // Driving when Kaksin stops: treated as handed back with what was saved; the agent hears it when it resumes.
    await this.wheel.stopDriving().catch(() => undefined);
    this.wheel.dispose();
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
    this.unwatchBoards?.();
    this.wheel.dispose();
    clearTimeout(this.filesTimer);
    for (const c of this.clients) this.send(c, { type: "session_gone", id: this.id });
    await this.session.dispose();
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
}
