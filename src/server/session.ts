import { InterruptRouter } from "./core/router";
import { realClock, type Clock, type PauseGate } from "./core/clock";
import { SpeechCoordinator } from "./tools/speech";
import { ToolHost, type UiPort } from "./tools/toolHost";
import type { AgentFactory, DriverAgent } from "./agent/types";
import type { ServerMessage, SessionInfo, Settings } from "../shared/protocol";

export interface PairSessionDeps {
  info: SessionInfo;
  factory: AgentFactory;
  ui: UiPort;
  gate: PauseGate;
  settings: () => Settings;
  hasListeners: () => boolean;
  clock?: Clock;
  commandTimeoutMs?: number;
}

export function navigatorPrompt(text: string): string {
  return `The navigator says: "${text}"`;
}

export function taskPrompt(task: string): string {
  return `New pairing session. The navigator wants to build: "${task}". The workspace is your current working directory. Greet them briefly with say, then start driving in small steps.`;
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
      textOnly: () => deps.settings().muted || !deps.hasListeners(),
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
    });
  }

  get info(): SessionInfo {
    return this.deps.info;
  }

  async start(): Promise<void> {
    const { ui } = this.deps;
    this.agent = await this.deps.factory.create({
      workspace: this.deps.info.workspace,
      model: this.deps.info.model,
      hooks: {
        tools: this.tools,
        onTurnEnd: () => {
          if (this.disposed) return;
          this.turnActive = false;
          clearTimeout(this.stopTimer);
          this.router.turnEnded();
          if (this.router.state === "idle") ui.setStatus("idle");
        },
        onText: (text) => ui.transcript("note", text),
        onToolNote: (text) => ui.transcript("tool", text),
        onError: (message) => {
          ui.transcript("system", `Agent error: ${message}`);
          ui.broadcast({ type: "error", message });
        },
      },
    });
    this.router.turnStarted();
    this.sendToAgent(taskPrompt(this.deps.info.task));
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

  private sendToAgent(prompt: string): void {
    const agent = this.agent;
    if (!agent) return;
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
