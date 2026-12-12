import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { PauseGate } from "./core/clock";
import { PairSession } from "./session";
import { listFiles } from "./files";
import { resolveInWorkspace } from "./core/paths";
import type { AgentFactory } from "./agent/types";
import type { AgentService } from "./agent/service";
import { AGENT_LABELS, PROVIDER_LABELS, type ProviderId } from "../shared/agents";
import { pickDefaultModel } from "./agent/models";
import type { UiPort } from "./tools/toolHost";
import {
  DEFAULT_SPEED,
  type AgentStatus,
  type ClientMessage,
  type ModelInfo,
  type ServerMessage,
  type Settings,
  type TranscriptEntry,
  type TranscriptRole,
  type WorkFiles,
} from "../shared/protocol";

export interface HubOptions {
  /** A fixed backend (tests), or… */
  factory?: AgentFactory;
  /** …the navigator's choice, switchable from the start screen (used when given). */
  agents?: AgentService;
  /** Parent folder for auto-created workspaces (default ~/PairPilotWorkspace). */
  workspaceRoot?: string;
  commandTimeoutMs?: number;
}

export function timestampName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Owns the connected browsers, shared settings and the current pairing session. */
export class Hub implements UiPort {
  private clients = new Set<WebSocket>();
  private settings: Settings = { speed: DEFAULT_SPEED, muted: false };
  /** Held while any connected navigator is paused or behind live: the driver waits. */
  readonly gate = new PauseGate();
  private holds = new Map<WebSocket, boolean>();
  private defaultModel: string;
  private session: PairSession | undefined;
  private status: AgentStatus = "idle";
  private transcriptLog: TranscriptEntry[] = [];
  private seq = 0;
  private files: string[] = [];
  private work: WorkFiles = { editing: null, unfinished: [] };
  /** Live content of the file the driver is typing, so a reloaded page can show it. */
  private liveDoc: { path: string; content: string } | null = null;
  private models: { factory: AgentFactory; models: Promise<ModelInfo[]> } | undefined;
  /** The backend the current session was created with (shut down once a session on another one starts). */
  private sessionFactory: AgentFactory | undefined;
  private filesTimer: NodeJS.Timeout | undefined;
  readonly workspaceRoot: string;

  constructor(private readonly opts: HubOptions) {
    this.workspaceRoot = path.resolve(opts.workspaceRoot ?? path.join(os.homedir(), "PairPilotWorkspace"));
    if (!opts.factory && !opts.agents) throw new Error("Hub needs a factory or an agent service.");
    this.defaultModel = this.factory.defaultModel;
    opts.agents?.onChange(() => this.agentChanged());
  }

  /** The backend new sessions use. */
  get factory(): AgentFactory {
    return this.opts.agents?.factory() ?? this.opts.factory!;
  }

  /** Which SDK and provider, for display. */
  private agentInfo(): { agentKind: AgentFactory["kind"]; agentLabel: string } {
    const sel = this.opts.agents?.settings.selection();
    const kind = this.factory.kind;
    const provider = sel && sel.agent === kind ? PROVIDER_LABELS[sel.provider as ProviderId].replace(/ \(.*\)$/, "") : undefined;
    return { agentKind: kind, agentLabel: provider && kind !== "copilot" && kind !== "fake" ? `${AGENT_LABELS[kind]} · ${provider}` : AGENT_LABELS[kind] };
  }

  /** The navigator switched SDK or provider: models are re-listed, and the next session uses it. */
  private agentChanged(): void {
    this.models = undefined;
    this.defaultModel = this.factory.defaultModel;
    this.broadcast({ type: "agent", ...this.agentInfo() });
    for (const c of this.clients) void this.sendModels(c);
  }

  get currentSession(): PairSession | undefined {
    return this.session;
  }

  attach(ws: WebSocket): void {
    this.clients.add(ws);
    this.send(ws, {
      type: "hello",
      status: this.status,
      settings: this.settings,
      session: this.session?.info ?? null,
      transcript: this.transcriptLog.slice(-300),
      files: this.files,
      work: this.work,
      liveDoc: this.work.editing ? this.liveDoc : null,
      defaultWorkspace: tildify(path.join(this.workspaceRoot, "<timestamp>")),
      defaultModel: this.defaultModel,
      ...this.agentInfo(),
      paused: this.gate.paused,
    });
    void this.sendModels(ws);
    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        return;
      }
      this.handle(msg, ws).catch((e: Error) => this.broadcast({ type: "error", message: e.message }));
    });
    ws.on("close", () => {
      this.clients.delete(ws);
      // A navigator who left can't hold the driver any more.
      this.holds.delete(ws);
      this.applyHolds();
      // Nobody is left to report speech completion: don't leave the agent hanging.
      if (this.clients.size === 0) this.session?.speech.releaseAll();
    });
  }

  /** The gate is held while any connected client holds; every client hears about changes. */
  private applyHolds(): void {
    const held = [...this.holds.values()].some(Boolean);
    if (held === this.gate.paused) return;
    if (held) this.gate.pause();
    else this.gate.resume();
    this.broadcast({ type: "paused", paused: held });
  }

  async handle(msg: ClientMessage, from?: WebSocket): Promise<void> {
    switch (msg.type) {
      case "start":
        await this.startSession(msg.task, msg.workspace, msg.model);
        break;
      case "utterance":
        this.session?.utterance(msg.text, msg.message, msg.label);
        break;
      case "speech_started":
        break;
      case "speech_done":
        this.session?.speech.done(msg.id);
        break;
      case "settings":
        if (typeof msg.speed === "number" && Number.isFinite(msg.speed)) this.settings.speed = Math.max(0, Math.min(1000, msg.speed));
        if (typeof msg.muted === "boolean") this.settings.muted = msg.muted;
        this.broadcast({ type: "settings", settings: this.settings });
        break;
      case "hold": {
        if (!from) break;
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
        if (this.session) {
          try {
            content = await fs.readFile(resolveInWorkspace(this.session.info.workspace, msg.path), "utf8");
          } catch {
            content = null;
          }
        }
        this.broadcast({ type: "file_content", path: msg.path, content });
        break;
      }
    }
  }

  async startSession(task: string, workspace: string | undefined, model: string | undefined): Promise<void> {
    if (!task?.trim()) throw new Error("Tell me what to build first.");
    if (this.session) await this.session.dispose();
    this.session = undefined;
    const factory = this.factory;
    // The previous session ran on another backend: it's done with it.
    if (this.sessionFactory && this.sessionFactory !== factory) await this.sessionFactory.shutdown().catch(() => undefined);
    this.sessionFactory = factory;
    const ws = workspace?.trim() ? path.resolve(expandHome(workspace.trim())) : path.join(this.workspaceRoot, timestampName());
    await fs.mkdir(ws, { recursive: true });
    this.transcriptLog = [];
    const info = { workspace: ws, workspaceLabel: tildify(ws), model: model?.trim() || (await this.listedDefault(factory)), task: task.trim(), agentKind: factory.kind };
    const session = new PairSession({
      info,
      factory,
      ui: this,
      gate: this.gate,
      settings: () => this.settings,
      hasListeners: () => this.clients.size > 0,
      commandTimeoutMs: this.opts.commandTimeoutMs,
    });
    this.session = session;
    this.broadcast({ type: "session_started", session: info });
    this.transcript("system", `Session started in ${info.workspaceLabel} with ${info.model} (${this.agentInfo().agentLabel}).`);
    this.transcript("navigator", info.task);
    this.files = await listFiles(ws);
    this.broadcast({ type: "files", files: this.files });
    this.setStatus("thinking");
    try {
      await session.start();
    } catch (e) {
      this.setStatus("idle");
      this.transcript("system", `Could not start the driver: ${(e as Error).message}`);
      throw e;
    }
  }

  // ---- UiPort ----
  broadcast(msg: ServerMessage): void {
    this.track(msg);
    const data = JSON.stringify(msg);
    for (const c of this.clients) if (c.readyState === WebSocket.OPEN) c.send(data);
  }

  setStatus(status: AgentStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.broadcast({ type: "status", status });
  }

  transcript(role: TranscriptRole, text: string): void {
    const entry: TranscriptEntry = { id: ++this.seq, role, text, ts: Date.now() };
    this.transcriptLog.push(entry);
    if (this.transcriptLog.length > 1000) this.transcriptLog.splice(0, this.transcriptLog.length - 1000);
    this.broadcast({ type: "transcript", entry });
  }

  private track(msg: ServerMessage): void {
    const d = this.liveDoc;
    switch (msg.type) {
      case "work_files":
        this.work = { editing: msg.editing, unfinished: msg.unfinished };
        break;
      case "editor_open":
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

  filesChanged(): void {
    if (this.filesTimer) return;
    this.filesTimer = setTimeout(async () => {
      this.filesTimer = undefined;
      if (!this.session) return;
      this.files = await listFiles(this.session.info.workspace);
      this.broadcast({ type: "files", files: this.files });
    }, 150);
  }

  async shutdown(): Promise<void> {
    await this.session?.dispose();
    for (const c of this.clients) c.close();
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

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}
