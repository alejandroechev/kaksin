import fs from "node:fs/promises";
import path from "node:path";
import { backspaceOut, typeOut, type Rng } from "../core/pacing";
import { LiveEdit, findExactlyOnce } from "../core/edits";
import { PathError, resolveInWorkspace } from "../core/paths";
import type { Clock, EffectKind, PauseGate } from "../core/clock";
import type { InterruptRouter, Interruptible } from "../core/router";
import type { SpeechCoordinator } from "./speech";
import { runShell } from "./commands";
import { fileWritingReason, refusedCommand } from "./commandGuard";
import { diffSnapshots, snapshotWorkspace } from "./snapshot";
import { splitSentences } from "../../shared/sentences";
import type { AgentStatus, ServerMessage, Settings, TranscriptRole } from "../../shared/protocol";

export interface UiPort {
  broadcast(msg: ServerMessage): void;
  setStatus(status: AgentStatus): void;
  transcript(role: TranscriptRole, text: string): void;
  filesChanged(): void;
}

export interface ToolHostDeps {
  workspace: string;
  clock: Clock;
  gate: PauseGate;
  router: InterruptRouter;
  speech: SpeechCoordinator;
  ui: UiPort;
  settings: () => Settings;
  rng?: Rng;
  commandTimeoutMs?: number;
}

export interface TypeCodeArgs {
  path: string;
  code: string;
  explanation: string;
  mode?: "overwrite" | "append";
}
export interface ReplaceCodeArgs {
  path: string;
  find: string;
  replace: string;
  explanation: string;
}
export interface RunCommandArgs {
  command: string;
  explanation: string;
}

type CommitOutcome = "committed" | "conflict" | "cancelled";

/** One in-flight paced tool call. Interrupting or cancelling aborts its signal. */
class ToolRun implements Interruptible {
  readonly ac = new AbortController();
  /** Aborted by a Stop only: an interruption still saves (at live); a Stop never authorises a write. */
  readonly stopAc = new AbortController();
  utterance: string | undefined;
  cancelReason: string | undefined;
  /** What this run wrote to disk, so a late Stop can say so. */
  committed: string | undefined;
  /** Its write, while one is under way. */
  writing: Promise<unknown> | undefined;

  constructor(
    /** The turn it belongs to: once a Stop retires that turn, nothing it does shows. */
    readonly turn: number,
  ) {}

  get signal(): AbortSignal {
    return this.ac.signal;
  }

  interrupt(utterance: string): void {
    if (this.utterance === undefined) this.utterance = utterance;
    else this.utterance += ` ${utterance}`;
    this.ac.abort();
  }

  cancel(reason: string): void {
    this.cancelReason = reason;
    this.stopAc.abort();
    this.ac.abort();
  }
}

/** A built-in read whose result never comes back stops holding rewinds after this long. */
export const READ_HOLD_MS = 20_000;

/** How long a Stop lets a write already under way report its outcome before retiring the turn. */
export const STOP_SETTLE_MS = 2_000;

export const ABORTED_RESULT = "ABORTED: the navigator pressed Stop. Do not continue; wait for further instructions.";

export function interruptedEdit(utterance: string, file: string): string {
  return `INTERRUPTED by the navigator. Their words: "${utterance}". The edit to ${file} was NOT applied. Answer them with say (briefly), then continue — redo the edit if still appropriate.`;
}
/** An interruption that left a partly applied (and saved) edit: `progress` says what was done and how to finish. */
export function interruptedPartialEdit(utterance: string, progress: string): string {
  return `INTERRUPTED by the navigator. Their words: "${utterance}". ${progress} Answer them with say (briefly), then continue — finish the edit as described if it is still appropriate, or adjust it to what they said.`;
}
export function interruptedSay(utterance: string): string {
  return `INTERRUPTED by the navigator while you were speaking. Their words: "${utterance}". Answer them with say (briefly), then continue the task.`;
}
export function skippedAfterInterruption(utterance: string): string {
  return `SKIPPED: the navigator interrupted an earlier step (their words: "${utterance}"), so this call was NOT run. Answer them with say first, then redo it if still appropriate.`;
}
export function interruptedCommand(utterance: string, command: string, started: boolean): string {
  return `INTERRUPTED by the navigator. Their words: "${utterance}". The command \`${command}\` was ${started ? "killed" : "NOT run"}. Answer them with say (briefly), then continue — re-run it if still appropriate.`;
}
/** A file changed under an edit: it is left as it is now. */
export function conflictOnDisk(file: string): string {
  return `${file} changed on disk while you were typing, so your edit was NOT saved and the file was left as it is now. Re-read it with view, then redo the edit.`;
}

/**
 * Host-side implementation of the driver's tools. Shared by the Copilot-backed agent
 * and the scripted FakeAgent so both behave identically in the UI.
 *
 * Every effect — a frame shown, a sentence starting, a file write, a command launch,
 * a result handed back to the driver — happens "at live": it takes a token from the
 * gate in the same synchronous step as it acts (see {@link atLive}). While a navigator
 * is paused or rewound the gate is held, so the driver waits: nothing shows, nothing
 * is written, nothing runs and no result returns until they are back at live.
 */
export class ToolHost {
  private active: ToolRun | undefined;
  private chain: Promise<void> = Promise.resolve();
  /** Bumped by a Stop: the stopped turn's queue is retired, and its late completions show nothing. */
  private turn = 0;
  private endTurn: () => void = () => {};
  private turnEnded: Promise<void> = new Promise((r) => (this.endTurn = r));
  private epoch = 0;
  private lastBreak: { kind: "interrupt" | "abort"; words: string } | undefined;
  private editing: string | null = null;
  private readonly unfinished = new Set<string>();
  private termSeq = 0;
  /** Built-in reads in flight: each holds a "read" token from approval until its result is handed back. */
  private readonly reads = new Map<string, () => void>();

  constructor(private readonly deps: ToolHostDeps) {}

  /** Tell the UI which files are mid-work: the one being typed and the partly edited ones. */
  private setWork(editing: string | null, file?: string, unfinished?: boolean): void {
    this.editing = editing;
    if (file !== undefined) {
      if (unfinished) this.unfinished.add(file);
      else this.unfinished.delete(file);
    }
    this.deps.ui.broadcast({ type: "work_files", editing: this.editing, unfinished: [...this.unfinished].sort() });
  }

  get workspace(): string {
    return this.deps.workspace;
  }

  /**
   * Acts at a live moment: takes an effect token and runs `effect` in the same
   * synchronous step — no await between the check and the act. While the gate is
   * held it waits and tries again. A "step" token is released as soon as `effect`
   * returns; a long one ("write", "command") is held until the promise `effect`
   * returns settles, so a rewind waits for it. Null when `signal` aborted first
   * (nothing was done).
   */
  private async atLive<T>(kind: EffectKind, signal: AbortSignal | undefined, effect: () => T): Promise<{ value: T } | null> {
    for (;;) {
      if (signal?.aborted) return null;
      const release = this.deps.gate.tryEnter(kind);
      if (release) {
        let value: T;
        try {
          value = effect();
        } catch (e) {
          release();
          throw e;
        }
        if (kind !== "step" && value instanceof Promise) value.then(release, release);
        else release();
        return { value };
      }
      await this.deps.gate.wait(signal);
    }
  }

  /**
   * May a built-in read (view, glob, grep) run now? Answered at live, in one step
   * with the check; "denied" if an interruption or a Stop came while it waited.
   */
  async readGate(): Promise<"approved" | "denied"> {
    const epoch = this.epoch;
    const turn = this.turn;
    const answer = await this.atLive("step", undefined, () => (this.epoch === epoch && this.turn === turn ? "approved" : "denied"));
    return answer!.value;
  }

  /**
   * A built-in read (view, glob, grep) asks to start: approved at live, in one step with
   * the check, and denied if an interruption or a Stop overtook it. An approved read
   * holds a "read" token until {@link readEnd}, so a rewind asked for meanwhile waits
   * for it instead of letting it run behind live.
   */
  async readStart(id: string): Promise<"approved" | "denied"> {
    const epoch = this.epoch;
    const turn = this.turn;
    for (;;) {
      const release = this.deps.gate.tryEnter("read");
      if (release) {
        if (this.epoch !== epoch || this.turn !== turn) {
          release();
          return "denied";
        }
        this.reads.get(id)?.();
        const timer = setTimeout(() => this.endRead(id), READ_HOLD_MS);
        timer.unref?.();
        this.reads.set(id, () => {
          clearTimeout(timer);
          release();
        });
        return "approved";
      }
      await this.deps.gate.wait();
    }
  }

  /** A built-in read finished: its token is released and its result is handed back at live. */
  async readEnd(id: string): Promise<void> {
    this.endRead(id);
    await this.atLive("step", undefined, () => {});
  }

  /**
   * The runtime asks permission for a read (e.g. outside the workspace). A read the
   * pre-tool-use hook already approved holds its token, and a rewind waits for it, so it
   * must not wait on the gate again; any other read is gated like {@link readGate}.
   */
  readPermission(): Promise<"approved" | "denied"> {
    return this.reads.size > 0 ? Promise.resolve("approved") : this.readGate();
  }

  /** The turn ended (or was stopped): no read still in flight holds rewinds. */
  endReads(): void {
    for (const id of [...this.reads.keys()]) this.endRead(id);
  }

  private endRead(id: string): void {
    const release = this.reads.get(id);
    this.reads.delete(id);
    release?.();
  }

  say(args: { text: string }): Promise<string> {
    return this.serialized("say", () => this.sayImpl(args));
  }
  typeCode(args: TypeCodeArgs): Promise<string> {
    return this.serialized("type_code", () => this.typeCodeImpl(args), args.path);
  }
  replaceCode(args: ReplaceCodeArgs): Promise<string> {
    return this.serialized("replace_code", () => this.replaceCodeImpl(args), args.path);
  }
  runCommand(args: RunCommandArgs): Promise<string> {
    return this.serialized("run_command", () => this.runCommandImpl(args), args.command);
  }
  askNavigator(args: { question: string }): Promise<string> {
    return this.serialized("ask_navigator", () => this.askNavigatorImpl(args));
  }

  /**
   * Models sometimes issue several tool calls in parallel. The navigator experiences the
   * driver sequentially (one voice, one caret), so calls run one at a time in request
   * order. Calls requested before an interruption/Stop are skipped: the plan is stale.
   * A call starts at live and its result is handed back at live.
   */
  private serialized(tool: string, run: () => Promise<string>, target?: string): Promise<string> {
    const epoch = this.epoch;
    const turn = this.turn;
    const turnEnded = this.turnEnded;
    const prev = this.chain;
    let releaseChain!: () => void;
    this.chain = new Promise<void>((r) => (releaseChain = r));
    /** Interrupted or stopped since it was requested: it must not start. */
    const stale = () =>
      this.turn !== turn ? ABORTED_RESULT : this.epoch !== epoch && this.lastBreak ? (this.lastBreak.kind === "abort" ? ABORTED_RESULT : skippedAfterInterruption(this.lastBreak.words)) : null;
    return new Promise<string>((resolve) => {
      void (async () => {
        try {
          // A Stop retires the turn's queue: its calls stop waiting on a step that may never end.
          await Promise.race([prev, turnEnded]);
          // The start re-checks, in the same synchronous step, that no interruption or Stop came while it waited.
          const started = await this.atLive("step", undefined, () => {
            const skip = stale();
            if (skip !== null) return Promise.resolve(skip);
            try {
              return run();
            } catch (e) {
              return Promise.reject(e);
            }
          });
          let result: string;
          try {
            result = await started!.value;
          } catch (e) {
            // A failure goes back like any result: as an ERROR, and at live too.
            result = `ERROR: ${e instanceof Error ? e.message : String(e)}`;
          }
          // Handed back at live, in the same step as the check: the driver never gets ahead of what was seen.
          await this.atLive("step", undefined, () => {
            if (this.turn === turn) this.deps.ui.broadcast({ type: "tool_result", tool, target, result });
            resolve(result);
          });
        } finally {
          releaseChain();
        }
      })();
    });
  }

  private breakEpoch(kind: "interrupt" | "abort", words = ""): void {
    this.epoch++;
    this.lastBreak = { kind, words };
  }

  /** Cancel whatever tool is running (a new session, shutdown). Resolves once its write can no longer happen. */
  cancelActive(reason = "stopped"): Promise<void> {
    this.breakEpoch("abort");
    const run = this.active;
    if (!run) {
      this.retireTurn();
      return Promise.resolve();
    }
    run.cancel(reason);
    const writing = run.writing;
    return (async () => {
      if (writing) await Promise.race([writing.catch(() => {}), this.deps.clock.sleep(STOP_SETTLE_MS)]);
      this.retireTurn();
    })();
  }

  /** Ends the current turn: its queue is dropped (its waiting calls end ABORTED) and its late completions show nothing. */
  private retireTurn(): void {
    this.endReads();
    this.turn++;
    this.endTurn();
    this.turnEnded = new Promise((r) => (this.endTurn = r));
    this.chain = Promise.resolve();
  }

  private current(run: ToolRun): boolean {
    return run.turn === this.turn;
  }

  /** Speaks sentence by sentence; each sentence's subtitle and voice start together, at live. */
  private async speak(text: string, signal: AbortSignal): Promise<void> {
    const end = () => this.deps.ui.broadcast({ type: "sentence_end" });
    for (const sentence of splitSentences(text)) {
      const started = await this.atLive("step", signal, () => {
        this.deps.ui.broadcast({ type: "sentence_start", text: sentence });
        return this.deps.speech.speak(sentence, signal);
      });
      if (!started) return;
      try {
        await started.value;
      } finally {
        // Its end shows at live too; cut short (an interruption), at once.
        if (!(await this.atLive("step", signal, end))) end();
      }
    }
  }

  private async sayImpl(args: { text: string }): Promise<string> {
    const text = String(args.text ?? "").trim();
    if (!text) return "ERROR: text is empty.";
    return this.paced(interruptedSay, async (run) => {
      this.deps.ui.transcript("agent", text);
      this.deps.ui.setStatus("speaking");
      await this.speak(text, run.signal);
      return "said";
    });
  }

  private async typeCodeImpl(args: TypeCodeArgs): Promise<string> {
    let abs: string;
    try {
      abs = resolveInWorkspace(this.deps.workspace, args.path);
    } catch (e) {
      return `ERROR: ${(e as Error).message}`;
    }
    const rel = normalizeRel(args.path);
    const mode = args.mode === "append" ? "append" : "overwrite";
    const code = String(args.code ?? "");
    let progress: string | undefined;
    return this.paced(
      (u) => (progress ? interruptedPartialEdit(u, progress) : interruptedEdit(u, rel)),
      async (run) => {
        const before = await readOrNull(abs);
        const original = before ?? "";
        const base = mode === "append" ? original : "";
        const live = new LiveEdit(rel, original);
        live.setBase(base);
        const { ui } = this.deps;
        // Nothing shows (or starts) while held: the edit begins at live, in one step with the check.
        const opened = await this.atLive("step", run.signal, () => {
          ui.transcript("tool", `✎ typing ${rel}${mode === "append" ? " (append)" : ""}`);
          if (args.explanation?.trim()) ui.transcript("agent", args.explanation.trim());
          ui.broadcast({ type: "editor_open", path: rel, content: base, original: before });
          this.setWork(rel);
          ui.setStatus("typing");
          return this.speak(args.explanation ?? "", run.signal);
        });
        if (!opened) return "not started";
        const speaking = opened.value;
        const start = base.length;
        const typed = await typeOut(code, {
          speed: () => this.deps.settings().speed,
          clock: this.deps.clock,
          gate: this.deps.gate,
          signal: run.signal,
          rng: this.deps.rng,
          onChunk: (chunk, offset) => {
            live.insert(start + offset, chunk);
            ui.broadcast({ type: "editor_insert", path: rel, at: start + offset, text: chunk });
          },
        });
        if (!run.signal.aborted) {
          ui.setStatus("speaking");
          await speaking;
        }
        const interrupted = run.signal.aborted || typed < code.length;
        // An interruption keeps what was typed so far: it is saved and the driver finishes it.
        // A Stop and an unfinished edit with nothing typed roll back without writing.
        if (interrupted && (run.cancelReason !== undefined || (typed < code.length && !(run.utterance !== undefined && typed > 0)))) {
          ui.broadcast({ type: "editor_rollback", path: rel, content: live.rollback() });
          this.setWork(null);
          return "rolled back";
        }
        const outcome = await this.commit(run, abs, rel, live, before, () => this.setWork(null, rel, typed < code.length));
        if (outcome !== "committed") {
          if (outcome === "conflict" && interrupted) progress = `The edit was NOT saved: ${conflictOnDisk(rel)}`;
          return outcome === "conflict" && !interrupted ? `ERROR: ${conflictOnDisk(rel)}` : "not saved";
        }
        progress =
          typed >= code.length
            ? `The edit to ${rel} was fully typed and saved.`
            : `The edit to ${rel} was PARTLY applied and saved: ${typed} of ${code.length} characters were typed. The code NOT yet typed is:\n<<<REMAINING\n${code.slice(typed)}\nREMAINING>>>\nTo finish it, call type_code on ${rel} with mode "append" and that remaining code.`;
        run.committed = progress;
        return typed >= code.length ? `typed ${code.length} chars into ${rel}` : "partly applied";
      },
    );
  }

  private async replaceCodeImpl(args: ReplaceCodeArgs): Promise<string> {
    let abs: string;
    try {
      abs = resolveInWorkspace(this.deps.workspace, args.path);
    } catch (e) {
      return `ERROR: ${(e as Error).message}`;
    }
    const rel = normalizeRel(args.path);
    const find = String(args.find ?? "");
    const replace = String(args.replace ?? "");
    let progress: string | undefined;
    return this.paced(
      (u) => (progress ? interruptedPartialEdit(u, progress) : interruptedEdit(u, rel)),
      async (run) => {
        const before = await readOrNull(abs);
        if (run.signal.aborted) return "not started";
        if (before === null) return `ERROR: ${rel} does not exist. Use type_code to create it.`;
        const original = before;
        const found = findExactlyOnce(original, find);
        if (!found.ok) return `ERROR: ${found.error}`;
        const { ui } = this.deps;
        const live = new LiveEdit(rel, original);
        const from = found.index;
        const opened = await this.atLive("step", run.signal, () => {
          ui.transcript("tool", `✎ editing ${rel}`);
          if (args.explanation?.trim()) ui.transcript("agent", args.explanation.trim());
          ui.broadcast({ type: "editor_open", path: rel, content: original });
          ui.broadcast({ type: "editor_highlight", path: rel, from, to: from + find.length });
          this.setWork(rel);
          ui.setStatus("typing");
          return this.speak(args.explanation ?? "", run.signal);
        });
        if (!opened) return "not started";
        const speaking = opened.value;
        // Let the navigator see the highlighted lines before they disappear.
        const speed = this.deps.settings().speed;
        const highlightMs = speed > 0 ? Math.min(900, 18_000 / speed) : 0;
        await this.deps.clock.sleep(highlightMs, run.signal);
        let end = from + find.length;
        const opts = { speed: () => this.deps.settings().speed, clock: this.deps.clock, gate: this.deps.gate, signal: run.signal };
        await backspaceOut(find.length, {
          ...opts,
          onDelete: (n) => {
            live.delete(end - n, end);
            ui.broadcast({ type: "editor_delete", path: rel, from: end - n, to: end });
            end -= n;
          },
        });
        let typed = 0;
        if (!run.signal.aborted) {
          typed = await typeOut(replace, {
            ...opts,
            rng: this.deps.rng,
            onChunk: (chunk, offset) => {
              live.insert(from + offset, chunk);
              ui.broadcast({ type: "editor_insert", path: rel, at: from + offset, text: chunk });
            },
          });
        }
        if (!run.signal.aborted) {
          ui.setStatus("speaking");
          await speaking;
        }
        const deleted = find.length - (end - from);
        const complete = deleted >= find.length && typed >= replace.length;
        const interrupted = run.signal.aborted || !complete;
        // A Stop rolls back even a complete edit; an interruption after it completed (during narration) keeps it.
        if (complete && run.cancelReason) {
          ui.broadcast({ type: "editor_rollback", path: rel, content: live.rollback() });
          this.setWork(null);
          return "rolled back";
        }
        let region = "";
        if (!complete) {
          // The edited spot now holds the typed part of `replace` followed by what is left of `find`.
          region = live.current.slice(from, end + typed);
          const keep = run.utterance !== undefined && !run.cancelReason && (deleted > 0 || typed > 0) && region.length > 0;
          if (!keep) {
            ui.broadcast({ type: "editor_rollback", path: rel, content: live.rollback() });
            this.setWork(null);
            return "rolled back";
          }
        }
        const outcome = await this.commit(run, abs, rel, live, before, () => this.setWork(null, rel, !complete));
        if (outcome !== "committed") {
          if (outcome === "conflict" && interrupted) progress = `The edit was NOT saved: ${conflictOnDisk(rel)}`;
          return outcome === "conflict" && !interrupted ? `ERROR: ${conflictOnDisk(rel)}` : "not saved";
        }
        progress = complete
          ? `The edit to ${rel} was fully applied and saved.`
          : `The edit to ${rel} was PARTLY applied and saved: ${deleted} of ${find.length} characters of the old snippet were removed and ${typed} of ${replace.length} characters of the new code were typed. That spot in the file now reads exactly:\n<<<PARTIAL\n${region}\nPARTIAL>>>\nTo finish it, call replace_code on ${rel} with find set to exactly that text and replace set to the full new code:\n<<<REPLACE\n${replace}\nREPLACE>>>`;
        run.committed = progress;
        return complete ? `replaced ${find.length} chars with ${replace.length} chars in ${rel}` : "partly applied";
      },
    );
  }

  /**
   * The conditional write: only if the file is still what the edit started from and
   * the run was not stopped. Disk changes only at live: the write starts in one step
   * with the check and holds a "write" token (a rewind waits) until it and its frames
   * are done. An interruption waits for live; a Stop never authorises the write.
   */
  private async commit(run: ToolRun, abs: string, rel: string, live: LiveEdit, before: string | null, onCommitted: () => void): Promise<CommitOutcome> {
    const { ui } = this.deps;
    const rollback = (content: string) => {
      ui.broadcast({ type: "editor_rollback", path: rel, content });
      this.setWork(null);
    };
    const writing = await this.atLive("write", run.stopAc.signal, () =>
      (async (): Promise<CommitOutcome> => {
        const now = await readOrNull(abs);
        if (run.cancelReason !== undefined) return "cancelled";
        if (now !== before) return "conflict";
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, live.current, "utf8");
        return "committed";
      })().then(async (outcome) => {
        // A late completion of a stopped turn shows nothing in the new one.
        if (!this.current(run)) return outcome;
        if (outcome === "committed") {
          ui.broadcast({ type: "editor_saved", path: rel, content: live.current });
          onCommitted();
          ui.filesChanged();
        } else if (outcome === "cancelled") rollback(live.rollback());
        else rollback((await readOrNull(abs)) ?? "");
        return outcome;
      }),
    );
    if (!writing) {
      rollback(live.rollback());
      return "cancelled";
    }
    run.writing = writing.value;
    return writing.value;
  }

  private async runCommandImpl(args: RunCommandArgs): Promise<string> {
    const command = String(args.command ?? "").trim();
    if (!command) return "ERROR: command is empty.";
    // Files change only by being typed: commands that plainly write them are refused unrun.
    const writes = fileWritingReason(command);
    if (writes) {
      this.deps.ui.transcript("warning", `Refused: ${command} — ${writes}`);
      return refusedCommand(command, writes);
    }
    let started = false;
    return this.paced(
      (u) => interruptedCommand(u, command, started),
      async (run) => {
        const { ui } = this.deps;
        if (args.explanation?.trim()) ui.transcript("agent", args.explanation.trim());
        ui.setStatus("speaking");
        await this.speak(args.explanation ?? "", run.signal);
        if (run.signal.aborted) return "aborted";
        const before = await snapshotWorkspace(this.deps.workspace).catch(() => null);
        const timeoutMs = this.deps.commandTimeoutMs ?? 120_000;
        // It launches (and shows) only at live, in one step with the check, and holds a
        // "command" token until it has exited (or been killed): no rewind while it may write.
        const launched = await this.atLive("command", run.signal, () => {
          started = true;
          const id = `t${++this.termSeq}-${Date.now().toString(36)}`;
          ui.transcript("tool", `▶ ${command}`);
          ui.broadcast({ type: "term_start", id, command });
          ui.setStatus("running");
          return runShell(command, {
            cwd: this.deps.workspace,
            timeoutMs,
            signal: run.signal,
            onData: (data) => {
              if (this.current(run)) ui.broadcast({ type: "term_data", id, data });
            },
          }).then(async (res) => {
            const after = before ? await snapshotWorkspace(this.deps.workspace).catch(() => before) : null;
            const changed = before && after ? diffSnapshots(before, after) : [];
            if (!this.current(run)) return ABORTED_RESULT;
            ui.broadcast({ type: "term_exit", id, code: res.code, timedOut: res.timedOut, killed: res.killed, changed: changed.map((c) => c.path) });
            ui.transcript("tool", `■ exit ${res.code ?? "?"}${res.timedOut ? " (timed out)" : ""}${res.killed ? " (killed)" : ""}`);
            if (changed.length > 0) ui.transcript("warning", `The command changed files: ${changed.map((c) => c.path).join(", ")}`);
            ui.filesChanged();
            const status = res.timedOut ? `TIMED OUT after ${Math.round(timeoutMs / 1000)} s and was killed` : `exit code ${res.code}`;
            const warning =
              changed.length > 0
                ? `\nWARNING: this command changed files in the workspace: ${changed.map((c) => `${c.path} (${c.change})`).join(", ")}. Files must only change through type_code or replace_code; never use commands to write them.`
                : "";
            return `Command \`${command}\` finished: ${status}.${warning}\nOutput (last ${res.output.length} chars):\n${res.output}`;
          });
        });
        if (!launched) return "aborted";
        return launched.value;
      },
    );
  }

  private async askNavigatorImpl(args: { question: string }): Promise<string> {
    const question = String(args.question ?? "").trim();
    if (!question) return "ERROR: question is empty.";
    const run = new ToolRun(this.turn);
    const queued = this.deps.router.beginTool(run);
    if (queued !== undefined) return answered(queued);
    this.active = run;
    try {
      this.deps.ui.transcript("agent", question);
      this.deps.ui.setStatus("speaking");
      await this.speak(question, run.signal);
    } finally {
      this.deps.router.endTool(run);
      this.active = undefined;
    }
    if (run.cancelReason) return ABORTED_RESULT;
    // Barging in while the question is being asked counts as the answer.
    if (run.utterance !== undefined) return answered(run.utterance);
    // The question shows (sticky) at live.
    await this.atLive("step", undefined, () => {
      this.deps.ui.setStatus("waiting");
      this.deps.ui.broadcast({ type: "waiting_for_navigator", question });
    });
    const answer = await this.deps.router.waitForAnswer();
    if (this.current(run)) this.deps.ui.setStatus("thinking");
    if (!answer) return ABORTED_RESULT;
    return answered(answer);
  }

  private async paced(onInterrupt: (utterance: string) => string, body: (run: ToolRun) => Promise<string>): Promise<string> {
    const run = new ToolRun(this.turn);
    const queued = this.deps.router.beginTool(run);
    if (queued !== undefined) {
      this.breakEpoch("interrupt", queued);
      this.deps.ui.transcript("interrupt", `Navigator cut in before the next step: “${firstLine(queued)}”`);
      return onInterrupt(queued);
    }
    this.active = run;
    try {
      const result = await body(run);
      if (run.cancelReason) return run.committed ? `${ABORTED_RESULT} Before the Stop landed: ${run.committed}` : ABORTED_RESULT;
      if (run.utterance !== undefined) {
        this.breakEpoch("interrupt", run.utterance);
        this.deps.ui.broadcast({ type: "speech_stop" });
        this.deps.ui.transcript("interrupt", `Interrupted by navigator: “${firstLine(run.utterance)}”`);
        return onInterrupt(run.utterance);
      }
      return result;
    } catch (e) {
      if (e instanceof PathError) return `ERROR: ${e.message}`;
      return `ERROR: ${(e as Error).message ?? String(e)}`;
    } finally {
      this.deps.router.endTool(run);
      if (this.active === run) this.active = undefined;
      if (this.current(run)) this.deps.ui.setStatus("thinking");
    }
  }
}

function answered(text: string): string {
  return `The navigator answered: "${text}"`;
}

/** The navigator's words without the context block that may follow them. */
function firstLine(text: string): string {
  const at = text.indexOf("\n\n[Navigator context]");
  return at < 0 ? text : text.slice(0, at);
}

function normalizeRel(p: string): string {
  return path.posix.normalize(String(p).replace(/\\/g, "/")).replace(/^\.\//, "");
}

async function readOrNull(abs: string): Promise<string | null> {
  try {
    return await fs.readFile(abs, "utf8");
  } catch {
    return null;
  }
}
