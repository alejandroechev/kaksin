import { commandTimeoutSec } from "./tools/toolHost";
import { DEFAULT_COMMAND_TIMEOUT_SEC } from "../shared/protocol";
import { InterruptRouter } from "./core/router";
import { realClock, type Clock, type PauseGate } from "./core/clock";
import { SpeechCoordinator } from "./tools/speech";
import { ToolHost, playRate, type ToolHostDeps, type UiPort } from "./tools/toolHost";
import { ResumeUnavailable, type AgentFactory, type AgentHooks, type DriverAgent } from "./agent/types";
import { voiceAt, type ServerMessage, type SessionInfo, type Settings, type TranscriptEntry } from "../shared/protocol";
import { AGENT_LABELS } from "../shared/agents";
import { boardListNote, type BoardMeta } from "../shared/boards";

export interface PairSessionDeps {
  info: SessionInfo;
  factory: AgentFactory;
  ui: UiPort;
  gate: PauseGate;
  settings: () => Settings;
  hasListeners: () => boolean;
  clock?: Clock;
  commandTimeoutMs?: number;
  /** A tool call's result was just handed back (taking the wheel waits for it). */
  onStepEnd?: () => void;
  /** The agent's question now waits for the navigator's answer (a pending handover happens there). */
  onQuestionWaiting?: () => void;
  /** This workspace's design boards. */
  boards?: ToolHostDeps["boards"];
  /** A connected page renders what only a browser can (Mermaid, PNG / SVG snapshots). */
  render?: ToolHostDeps["render"];
  /** The workspace's boards as last known (each prompt lists them). */
  boardList?: () => readonly BoardMeta[];
}

export function navigatorPrompt(text: string): string {
  return `The navigator says: "${text}"`;
}

export function taskPrompt(task: string): string {
  return `New pairing session. The navigator wants to build: "${task}". The workspace is your current working directory. Greet them briefly with say, then start driving in small steps.`;
}

const SUMMARY_ROLES: Partial<Record<TranscriptEntry["role"], string>> = { navigator: "Navigator", agent: "You said", note: "You wrote", tool: "Tool", interrupt: "Navigator (interrupting)", warning: "Warning" };

/**
 * What a fresh driver is told when an earlier conversation can't be resumed: the task,
 * the files, and the transcript's gist (most recent last), capped to `maxChars`.
 */
export function transcriptSummary(task: string, transcript: readonly TranscriptEntry[], files: readonly string[] = [], maxChars = 8000): string {
  const head = `[Resumed session] You are continuing an earlier pairing session, but your earlier conversation could not be restored. The task was: "${task}".${files.length ? ` Workspace files: ${files.slice(0, 50).join(", ")}.` : ""} What happened so far (oldest first, earlier parts may be cut):`;
  const lines: string[] = [];
  let used = head.length;
  for (let i = transcript.length - 1; i >= 0; i--) {
    const e = transcript[i]!;
    const who = SUMMARY_ROLES[e.role];
    if (!who) continue;
    const line = `- ${who}: ${e.text.replace(/\s+/g, " ").slice(0, 400)}`;
    if (used + line.length + 1 > maxChars) break;
    lines.unshift(line);
    used += line.length + 1;
  }
  return `${head}\n${lines.join("\n")}\nRead the workspace files if you need the details, then continue with the navigator's message below.`;
}

/** One pairing session: a driver agent + its tools + the interruption router. */
export class PairSession {
  readonly router: InterruptRouter;
  readonly speech: SpeechCoordinator;
  readonly tools: ToolHost;
  private agent: DriverAgent | undefined;
  private disposed = false;
  private turnActive = false;
  private stopTimer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: PairSessionDeps) {
    const clock = deps.clock ?? realClock;
    this.router = new InterruptRouter({ sendPrompt: (text) => this.sendToAgent(navigatorPrompt(text)) });
    this.speech = new SpeechCoordinator({
      clock,
      gate: deps.gate,
      broadcast: (m: ServerMessage) => deps.ui.broadcast(m),
      // Any speed but 1×: subtitles only, paced by reading time.
      textOnly: () => deps.settings().muted || !deps.hasListeners() || !voiceAt(playRate(deps.settings())),
      rate: () => playRate(deps.settings()),
    });
    this.tools = new ToolHost({
      workspace: deps.info.workspace,
      clock,
      gate: deps.gate,
      router: this.router,
      speech: this.speech,
      ui: deps.ui,
      settings: deps.settings,
      commandTimeoutMs: deps.commandTimeoutMs,
      onStepEnd: () => deps.onStepEnd?.(),
      onQuestionWaiting: () => deps.onQuestionWaiting?.(),
      ...(deps.boards ? { boards: deps.boards } : {}),
      ...(deps.render ? { render: deps.render } : {}),
    });
  }

  get info(): SessionInfo {
    return this.deps.info;
  }

  /** Prepended (once) to the next prompt: a fresh driver's summary of the earlier conversation. */
  private preamble: string | undefined;

  /** The backend exists (started or resumed). */
  get live(): boolean {
    return !!this.agent && !this.disposed;
  }

  async start(): Promise<void> {
    this.disposed = false;
    this.agent = await this.deps.factory.create(this.createOptions());
    this.router.turnStarted();
    this.sendToAgent(taskPrompt(this.deps.info.task));
  }

  /**
   * Re-creates the backend for a stored session: it continues the conversation from
   * `handle` ("resumed"), or, when it can't, starts fresh and is told `summary` with the
   * navigator's next words ("fresh"). Nothing is sent until the navigator speaks.
   */
  async resume(handle: unknown, summary: string): Promise<"resumed" | "fresh"> {
    // The session may have ended earlier (its backend disposed): it continues with a new one.
    this.disposed = false;
    if (handle !== undefined && handle !== null) {
      try {
        this.agent = await this.deps.factory.create({ ...this.createOptions(), resume: handle });
        return "resumed";
      } catch (e) {
        if (!(e instanceof ResumeUnavailable)) throw e;
        this.deps.ui.transcript("system", `The driver couldn't continue the earlier ${AGENT_LABELS[this.deps.factory.kind]} conversation (${e.message}). It starts fresh, with a summary of this session.`);
      }
    }
    this.agent = await this.deps.factory.create(this.createOptions());
    this.preamble = summary;
    return "fresh";
  }

  /** What to store to continue the conversation later. */
  resumeHandle(): unknown {
    return this.agent?.resumeHandle?.();
  }

  /** Each backend gets its own generation: a disposed one's late callbacks are ignored. */
  private generation = 0;

  private createOptions(): { workspace: string; model: string; hooks: AgentHooks } {
    const { ui } = this.deps;
    const gen = ++this.generation;
    const current = () => gen === this.generation && !this.disposed;
    return {
      workspace: this.deps.info.workspace,
      model: this.deps.info.model,
      hooks: {
        tools: this.tools,
        onTurnEnd: () => {
          if (!current()) return;
          this.turnActive = false;
          clearTimeout(this.stopTimer);
          this.router.turnEnded();
          // A hand back no tool call took (the turn ended first): it goes as the next prompt.
          if (this.router.state === "idle") {
            const notice = this.tools.takeNotice();
            if (notice) return this.notify(notice);
          }
          if (this.router.state === "idle") ui.setStatus("idle");
        },
        onText: (text) => current() && ui.transcript("note", text),
        onToolNote: (text) => current() && ui.transcript("tool", text),
        onReasoning: (text) => current() && this.tools.reasoning(text),
        onError: (message) => {
          if (!current()) return;
          ui.transcript("system", `Agent error: ${message}`);
          ui.broadcast({ type: "error", message });
        },
      },
    };
  }

  /**
   * A navigator utterance (voice or typed). `message` is what the driver receives (the
   * words plus any context block), `label` what the transcript shows; both default to the words.
   */
  utterance(text: string, message?: string, label?: string): void {
    const t = text.trim();
    if (!t || this.disposed) return;
    this.deps.ui.transcript("navigator", label?.trim() || t);
    const outcome = this.router.onUtterance(message?.trim() || t);
    if (outcome === "queued") this.deps.ui.transcript("system", "Queued — the driver will hear this before its next step.");
  }

  /** A prompt from Kaksin itself (the navigator handed back the wheel): starts a turn. */
  notify(prompt: string): void {
    if (this.disposed || !this.agent) return;
    this.router.turnStarted();
    this.sendToAgent(prompt);
  }

  /** Told to the agent with the navigator's next words (a hand back that couldn't be delivered: Kaksin stopped meanwhile). */
  addNotice(text: string): void {
    this.preamble = this.preamble ? `${this.preamble}\n\n${text}` : text;
  }

  /** The router is idle: no turn is running. */
  get idle(): boolean {
    return this.router.state === "idle";
  }

  async stop(): Promise<void> {
    this.deps.ui.transcript("system", "Stopped by the navigator.");
    this.tools.cancelActive("stop");
    this.router.reset();
    if (this.turnActive) {
      // The turn is still winding down: queue anything said meanwhile until it ends.
      this.router.turnStarted();
      clearTimeout(this.stopTimer);
      this.stopTimer = setTimeout(() => {
        if (!this.turnActive) return;
        this.turnActive = false;
        this.router.turnEnded();
        if (this.router.state === "idle") this.deps.ui.setStatus("idle");
      }, 10_000);
      this.stopTimer.unref?.();
    }
    this.speech.releaseAll();
    this.deps.ui.broadcast({ type: "speech_stop" });
    if (this.deps.gate.paused) this.deps.gate.resume();
    try {
      await this.agent?.abort();
    } catch (e) {
      this.deps.ui.transcript("system", `Abort failed: ${(e as Error).message}`);
    }
    if (!this.turnActive) this.deps.ui.setStatus("idle");
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.stopTimer);
    this.tools.cancelActive("dispose");
    this.router.reset();
    this.speech.releaseAll();
    await this.agent?.dispose();
  }

  /** The command time limit the driver was last told (its tool description says the default). */
  private toldLimit = DEFAULT_COMMAND_TIMEOUT_SEC;

  private sendToAgent(text: string): void {
    const agent = this.agent;
    if (!agent) return;
    // The command time limit, when the driver doesn't know it yet (the tool description says 120 s).
    const limit = commandTimeoutSec(this.deps.settings());
    const note = limit !== this.toldLimit ? `\n\n(The command time limit (run_command) is ${limit} s.)` : "";
    this.toldLimit = limit;
    // The workspace's boards, every prompt (name, type, last change).
    const boards = boardListNote(this.deps.boardList?.() ?? [], Date.now());
    const prompt = `${this.preamble ? `${this.preamble}\n\n${text}` : text}${note}${boards ? `\n\n${boards}` : ""}`;
    this.preamble = undefined;
    this.turnActive = true;
    this.deps.ui.setStatus("thinking");
    agent.send(prompt).catch((e: Error) => {
      this.deps.ui.transcript("system", `Failed to reach the driver: ${e.message}`);
      this.turnActive = false;
      this.router.turnEnded();
      this.deps.ui.setStatus("idle");
    });
  }
}
