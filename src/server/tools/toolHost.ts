import { SKIP_DIRS } from "../workspaceFiles";
import type { WorkspaceBoards } from "../boards";
import { ago, boardNameOf, boardNameProblem, exportFormats, exportPath, isBoardPath, type BoardType } from "../../shared/boards";
import { parseScene, serializeScene, setLabelInScene } from "../../shared/sketch";
import { applyStep, describeScene, planDraw, planElements, planErase, planUpdate, type ComponentSpec, type DrawPlan, type DrawStep, type ElementChange, type PrimitiveSpec } from "../../shared/sketchDraw";
import type { PreviewLine } from "../../shared/editScript";
import fs from "node:fs/promises";
import path from "node:path";
import { backspaceOut, typeOut, type Rng } from "../core/pacing";
import { LiveEdit, findExactlyOnce } from "../core/edits";
import { PathError, resolveInWorkspace, toRelative } from "../core/paths";
import { checkDeletePath, checkWritePath, conditionalWrite } from "../core/safeWrite";
import { gatedSleep, type Clock, type EffectKind, type PauseGate } from "../core/clock";
import type { InterruptRouter, Interruptible } from "../core/router";
import type { SpeechCoordinator } from "./speech";
import { runShell } from "./commands";
import { fileWritingReason, refusedCommand } from "./commandGuard";
import { contentChanges, diffSnapshots, findRenames, snapshotContents, snapshotHashes, SNAPSHOT_LIMITS, type SnapFile } from "./snapshot";
import { splitSentences } from "../../shared/sentences";
import { editScript, hunkStats, lineRange, miniDiff, type Hunk } from "../../shared/editScript";
import { WHEEL_INTERRUPT, WHEEL_SKIPPED } from "../../shared/wheel";
import { APPLIED_RESULT, STEP_RESULT_MAX, capText, commandActivity, externalActivity, stepArgs } from "../../shared/activity";
import { DEFAULT_COMMAND_TIMEOUT_SEC, MAX_EDIT_PAUSE_MS, PLAY_SPEEDS, type AgentStatus, type EditCard, type ServerMessage, type Settings, type TranscriptRole } from "../../shared/protocol";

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
  /** The budgets of run_command's before/after workspace snapshots (tests shrink them). */
  snapshotLimits?: Partial<typeof SNAPSHOT_LIMITS>;
  /**
   * A tool call's result was just handed back (in the same synchronous step). Taking the
   * wheel uses it: a pending handover becomes the navigator's turn — the gate is held
   * before the agent can start its next call.
   */
  onStepEnd?: () => void;
  /**
   * A question now waits for the navigator's answer (in the same synchronous step as it shows).
   * A handover pending on it happens here: the question's answer is the hand back.
   */
  onQuestionWaiting?: () => void;
  /** How long an approved built-in read may hold rewinds without its post-tool hook (default {@link READ_HOLD_MS}). */
  readHoldMs?: number;
  /** This workspace's design boards (the text tools on board:<name>, the board tools). */
  boards?: WorkspaceBoards;
  /** Asks a connected page to render (Mermaid to Excalidraw elements, a scene to PNG or SVG). */
  render?: (req: RenderRequest, timeoutMs: number) => Promise<RenderReply>;
}

/** What only a page can render: Mermaid as Excalidraw elements (JSON), a scene as PNG (base64) or SVG. */
export type RenderRequest = { kind: "mermaid"; source: string } | { kind: "png" | "svg"; scene: string };
export type RenderReply = { ok: true; data: string } | { ok: false; error: string };

/** Where a text tool reads and writes: a workspace file, or a Notes board. */
interface TextTarget {
  rel: string;
  board: boolean;
  read(): Promise<string | null>;
  /** `content` when what was written differs (a Sketch board merged with changes made meanwhile). */
  write(content: string, before: string | null): Promise<{ ok: true; content?: string } | { ok: false; reason: "conflict" | "refused"; message: string }>;
}

export interface TypeCodeArgs {
  path: string;
  code: string;
  explanation: string;
  mode?: "overwrite" | "append";
  /** A short chapter title ("Handle 15 first"); default: the explanation's first sentence. */
  title?: string;
}
export interface ReplaceCodeArgs {
  path: string;
  find: string;
  replace: string;
  explanation: string;
  title?: string;
}
export interface DeleteFileArgs {
  path: string;
  explanation?: string;
  /** A short chapter title; default "Deleted `path`". */
  title?: string;
}

export interface ShowFileArgs {
  path: string;
  start_line?: number;
  end_line?: number;
  explanation?: string;
  title?: string;
}

export interface DrawOnBoardArgs {
  board: string;
  explanation?: string;
  title?: string;
  /** A Mermaid diagram (flowchart, sequence, class, state), converted by a page. */
  mermaid?: string;
  elements?: PrimitiveSpec[];
  components?: ComponentSpec[];
}

export type ExportFormat = "md" | "excalidraw" | "svg" | "png";

export interface ExportBoardArgs {
  board: string;
  format: ExportFormat;
  /** Workspace folder (default design/). */
  folder?: string;
  explanation?: string;
}

/** How long a page may take to render an export (SVG, PNG). */
export const EXPORT_TIMEOUT_MS = 15_000;

export interface ShowBoardArgs {
  board: string;
  ids?: string[];
  region?: { x: number; y: number; width: number; height: number };
  explanation?: string;
}

export interface UpdateBoardArgs {
  board: string;
  explanation?: string;
  title?: string;
  changes: ElementChange[];
}

export interface DeleteBoardElementsArgs {
  board: string;
  explanation?: string;
  title?: string;
  ids: string[];
}

/** How long an element's pop-in lingers before the next (at 1×). */
export const POP_MS = 300;
/** How long a page may take to render read_board's snapshot. */
export const SNAPSHOT_TIMEOUT_MS = 8_000;
/** How long a page may take to convert Mermaid. */
export const MERMAID_TIMEOUT_MS = 15_000;

export interface RunCommandArgs {
  command: string;
  explanation: string;
}

/** "refused": the write was unsafe (a symbolic link on its path) or failed; `ToolRun.refused` says why. */
type CommitOutcome = "committed" | "conflict" | "cancelled" | "refused";

/** How far an edit's hunks got: the last one started, and how much of it was done. */
interface EditProgress {
  complete: boolean;
  done: number;
  typed: number;
  erased: number;
  last: { hunk: Hunk; erased: number; typed: number } | null;
}

/**
 * What is left when an interrupted edit only has text to add at the end of the file
 * (its last hunk's old text is gone and the caret is at the end): that text, else null.
 */
function appendRemainder(p: EditProgress, hunks: readonly Hunk[], current: string): string | null {
  const last = p.last;
  if (p.complete || !last || last.hunk !== hunks[hunks.length - 1] || last.erased < last.hunk.del) return null;
  return current.length === last.hunk.at + last.typed ? last.hunk.ins.slice(last.typed) : null;
}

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
  /** Interrupted because the navigator took the wheel ("Take it now"). */
  wheel = false;
  /** Why its write was refused (a symbolic link on the path, an I/O error). */
  refused: string | undefined;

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
  private lastBreak: { kind: "interrupt" | "abort" | "wheel"; words: string } | undefined;
  private editing: string | null = null;
  private readonly unfinished = new Set<string>();
  private termSeq = 0;
  /** The last step was an edit: the next edit first lingers on it (half its pause). A say, a command, a question or another tool resets it. */
  private afterEdit = false;
  /** The file of the latest edit (a different one next gets the file-switch interstitial). */
  private lastEditPath: string | null = null;
  /** Calls requested and not yet answered (the agent is mid-step). */
  private inFlight = 0;
  /** Calls waiting to start (held while the navigator drives). */
  private waitingStart = 0;
  /** The navigator handed back: the next call to start is answered with it (NOT RUN), or, if none comes, the turn's end sends the prompt. */
  private notice: { notRun: string; prompt: string } | undefined;
  /** The latest reasoning line not shown yet (it shows at live). */
  private pendingReasoning: string | undefined;
  /** Built-in reads in flight: each holds a "read" token from approval until its result is handed back. */
  private readonly reads = new Map<string, () => void>();
  /**
   * Reads whose rewind hold timed out but which never reported back (no post-tool hook yet):
   * rewinds may go on, but a handover still waits for them (or the turn's end).
   */
  private readonly lingering = new Set<string>();
  /** Each file's text as the timeline last showed it: the "before" of a command's change when the snapshot didn't keep it. */
  private readonly known = new Map<string, string>();
  private settledWaiters: Array<() => void> = [];

  private readonly deps: ToolHostDeps;
  /** Each board path's type, as last seen: an editor_open for a board carries it (the timeline replays a board as what it was). */
  private readonly boardTypes = new Map<string, BoardType>();
  /** Each board path's board (immutable id), as last read: an editor_open carries it (a tab never takes a replaced board's content for the new one's). */
  private readonly boardIds = new Map<string, string>();

  constructor(deps: ToolHostDeps) {
    const ui = deps.ui;
    this.deps = {
      ...deps,
      ui: {
        broadcast: (m) =>
          ui.broadcast(
            m.type === "editor_open" && isBoardPath(m.path)
              ? { ...m, ...(this.boardTypes.has(m.path) ? { boardType: this.boardTypes.get(m.path)! } : {}), ...(this.boardIds.has(m.path) ? { boardId: this.boardIds.get(m.path)! } : {}) }
              : m,
          ),
        setStatus: (st) => ui.setStatus(st),
        transcript: (role, text) => ui.transcript(role, text),
        filesChanged: () => ui.filesChanged(),
      },
    };
  }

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
  async readStart(id: string, activity = "Waiting for a tool…", onApproved?: () => void): Promise<"approved" | "denied"> {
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
        const timer = setTimeout(() => {
          // Rewinds may go on; the read still counts for a handover until it reports back.
          this.lingering.add(id);
          this.endRead(id, false);
        }, this.deps.readHoldMs ?? READ_HOLD_MS);
        timer.unref?.();
        this.reads.set(id, () => {
          clearTimeout(timer);
          release();
        });
        // The thinking card says what it's reading (shown in the same step as the approval, at live).
        this.deps.ui.broadcast({ type: "activity", text: activity });
        onApproved?.();
        return "approved";
      }
      await this.deps.gate.wait();
    }
  }

  /** A built-in read finished: its token is released and its result is handed back at live. */
  async readEnd(id: string, onEnd?: () => void): Promise<void> {
    const was = this.reads.has(id) || this.lingering.has(id);
    this.endRead(id);
    if (was && this.reads.size === 0) this.deps.ui.broadcast({ type: "activity", text: null });
    // A pending handover happens once the agent's step (this read) is over.
    await this.atLive("step", undefined, () => {
      if (was) onEnd?.();
      if (!this.busy) this.deps.onStepEnd?.();
    });
  }

  /**
   * One of the backend's own non-file tools (web fetch / search, an MCP tool, a sub-agent)
   * asks to start: approved only at live, like a read (it holds a token, so a rewind waits),
   * shown as a timeline step with its arguments and the card's label.
   */
  toolStart(id: string, call: { tool: string; args: unknown; label?: string }): Promise<"approved" | "denied"> {
    this.afterEdit = false;
    const label = call.label ?? externalActivity(call.tool, call.args);
    return this.readStart(id, label, () => this.deps.ui.broadcast({ type: "tool_step", id, phase: "start", tool: call.tool, label, args: stepArgs(call.args) }));
  }

  /** That tool finished: its result (capped) joins its step, handed back at live. */
  toolEnd(id: string, result: string): Promise<void> {
    return this.readEnd(id, () => this.deps.ui.broadcast({ type: "tool_step", id, phase: "end", result: capText(String(result ?? ""), STEP_RESULT_MAX) }));
  }

  /** The backend's own shell commands under way: each holds a "command" token (a rewind waits) until it reports back. */
  private readonly shells = new Map<string, { command: string; release: () => void; before: Map<string, SnapFile> | null; streamed: boolean }>();

  /**
   * The backend's own shell (Copilot's bash, Claude's Bash) asks to run `command`: the
   * workspace is snapshotted first (to show what it changes), then it's approved only at
   * live, in one step with showing it in the terminal. Denied if an interruption or a Stop
   * overtook it.
   */
  async shellStart(id: string, command: string): Promise<"approved" | "denied"> {
    this.afterEdit = false;
    const epoch = this.epoch;
    const turn = this.turn;
    const before = await snapshotContents(this.deps.workspace).catch(() => null);
    for (;;) {
      const release = this.deps.gate.tryEnter("command");
      if (release) {
        if (this.epoch !== epoch || this.turn !== turn) {
          release();
          return "denied";
        }
        this.shells.get(id)?.release();
        this.shells.set(id, { command, release, before, streamed: false });
        const { ui } = this.deps;
        ui.transcript("tool", `▶ ${command}`);
        ui.broadcast({ type: "term_start", id, command });
        ui.setStatus("running");
        ui.broadcast({ type: "activity", text: commandActivity(command) });
        return "approved";
      }
      await this.deps.gate.wait();
    }
  }

  /** Its output, as it streams (shown in the terminal and kept on the timeline). */
  shellOutput(id: string, text: string): void {
    const s = this.shells.get(id);
    if (!s || !text) return;
    s.streamed = true;
    this.deps.ui.broadcast({ type: "term_data", id, data: text });
  }

  /**
   * The command reported back: its output (if none streamed), its exit, and every file it
   * changed as a step of its own (a card, the file before and after: marks, rewind). The
   * result is handed back at live.
   */
  async shellEnd(id: string, done: { output?: string; code?: number | null } = {}): Promise<void> {
    const s = this.shells.get(id);
    if (!s) return;
    const after = s.before ? await snapshotContents(this.deps.workspace).catch(() => null) : null;
    const changes = s.before && after ? contentChanges(s.before, after) : [];
    await this.atLive("step", undefined, () => {
      const { ui } = this.deps;
      if (!s.streamed && done.output) ui.broadcast({ type: "term_data", id, data: done.output });
      for (const c of changes) this.showExternalChange(c.path, c.before, c.after, `Changed by \`${capText(s.command, 60)}\``);
      ui.broadcast({ type: "term_exit", id, code: done.code ?? null, timedOut: false, killed: false, changed: changes.map((c) => c.path), shown: true });
      ui.transcript("tool", `■ exit ${done.code ?? "?"}`);
      if (changes.length) ui.filesChanged();
      ui.broadcast({ type: "activity", text: null });
      this.shells.delete(id);
      s.release();
      ui.setStatus("thinking");
      if (!this.busy) this.deps.onStepEnd?.();
    });
  }

  /**
   * What run_command changed, with each file's text before and after: the snapshot's, else
   * (past its budget) read now / as the timeline last showed it. `after` undefined: too big
   * to show (only named); null: deleted.
   */
  private async commandChanges(
    changed: ReadonlyArray<{ path: string; change: "added" | "modified" | "deleted" }>,
    before: Map<string, SnapFile> | null,
    after: Map<string, SnapFile> | null,
    maxBytes: number,
  ): Promise<Array<{ path: string; change: "added" | "modified" | "deleted"; before: string | null | undefined; after: string | null | undefined }>> {
    const out: Array<{ path: string; change: "added" | "modified" | "deleted"; before: string | null | undefined; after: string | null | undefined }> = [];
    for (const c of changed) {
      if (c.change === "deleted") {
        out.push({ ...c, before: before?.get(c.path)?.content ?? this.known.get(c.path), after: null });
        continue;
      }
      const a = after?.get(c.path);
      let text = a?.content;
      if (text === undefined && a && a.size <= maxBytes) {
        const buf = await fs.readFile(path.join(this.deps.workspace, c.path)).catch(() => null);
        if (buf && buf.length <= maxBytes && !buf.includes(0)) text = buf.toString("utf8");
      }
      const prev = c.change === "added" ? null : (before?.get(c.path)?.content ?? this.known.get(c.path));
      out.push({ ...c, before: prev, after: text });
    }
    return out;
  }

  /** A file a backend's command changed, as a step: a card, the file before, the file after. */
  private showExternalChange(rel: string, before: string | null | undefined, after: string | null | undefined, title: string): void {
    const { ui } = this.deps;
    const from = before ?? "";
    const to = after ?? "";
    const hunks = editScript(from, to);
    const op = before === null ? "create" : "overwrite";
    const card = editCard({ path: rel, title, explanation: "" }, op, from, hunks.length ? hunks : [{ at: 0, del: 0, ins: "" }], { from, to }, from.length + to.length);
    ui.broadcast({ type: "editor_open", path: rel, content: from, original: before === undefined ? from : before });
    ui.broadcast({ type: "edit_card", card });
    ui.broadcast({ type: "editor_saved", path: rel, content: to });
    this.known.set(rel, to);
  }

  /**
   * The backend's own file edit (Copilot's edit / create / apply_patch, Claude's Edit /
   * Write / MultiEdit), applied here instead: typed in the shared editor like type_code (the
   * card, the minimal typing, marks, rewind), with the same path safety. The backend's own
   * write is then denied with `message` (it says the edit is done: no retry).
   */
  async applyExternalEdit(e: { path: string; before: string | null | undefined; after: string; explanation: string; title?: string }): Promise<{ ok: boolean; message: string }> {
    const abs = path.isAbsolute(e.path) ? path.resolve(e.path) : path.resolve(this.deps.workspace, e.path);
    const rel = path.relative(path.resolve(this.deps.workspace), abs).split(path.sep).join("/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return { ok: false, message: `NOT applied: ${e.path} is outside the workspace.` };
    try {
      await checkWritePath(this.deps.workspace, rel);
    } catch (err) {
      return { ok: false, message: `NOT applied: ${(err as Error).message}` };
    }
    if (e.before !== undefined) {
      const now = await readOrNull(abs);
      if (now !== e.before) return { ok: false, message: `NOT applied: ${rel} changed since you read it. Re-read it with view, then edit again.` };
    }
    const result = await this.typeCode({ path: rel, code: e.after, explanation: e.explanation, mode: "overwrite", ...(e.title ? { title: e.title } : {}) });
    if (/^typed /.test(result)) return { ok: true, message: APPLIED_RESULT };
    return { ok: false, message: result.startsWith("ERROR") ? `NOT applied: ${result}` : result };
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
    if (this.reads.size > 0 || this.shells.size > 0) this.deps.ui.broadcast({ type: "activity", text: null });
    // A backend's shell that never reported back stops holding rewinds too.
    for (const [id, sh] of [...this.shells]) {
      this.shells.delete(id);
      sh.release();
    }
    for (const id of [...this.reads.keys()]) this.endRead(id);
    this.lingering.clear();
    this.notifySettled();
  }

  /** `done`: the read reported back (or its turn ended), not just its rewind hold timing out. */
  private endRead(id: string, done = true): void {
    const release = this.reads.get(id);
    this.reads.delete(id);
    if (done) this.lingering.delete(id);
    release?.();
    this.notifySettled();
  }

  private notifySettled(): void {
    if (this.reads.size > 0 || this.lingering.size > 0) return;
    for (const w of this.settledWaiters.splice(0)) w();
  }

  /** Resolves once no approved built-in read is still running (each reported back, or its turn ended). */
  readsSettled(): Promise<void> {
    if (this.reads.size === 0 && this.lingering.size === 0) return Promise.resolve();
    return new Promise((r) => this.settledWaiters.push(r));
  }

  /** The model's reasoning summary (backends that stream one): shown in full on the thinking card, at live — never narrated. */
  reasoning(text: string): void {
    const full = reasoningText(text);
    if (!full) return;
    const queued = this.pendingReasoning !== undefined;
    this.pendingReasoning = full;
    if (queued) return;
    void this.atLive("step", undefined, () => {
      const t = this.pendingReasoning;
      this.pendingReasoning = undefined;
      if (t) this.deps.ui.broadcast({ type: "reasoning", text: t });
    });
  }

  /** The agent is mid-step: a call was requested and its result isn't handed back yet, or an approved built-in read is running. */
  get busy(): boolean {
    return this.inFlight > 0 || this.reads.size > 0 || this.lingering.size > 0 || this.shells.size > 0;
  }

  /** Calls waiting to start (held while the navigator drives). */
  get waiting(): number {
    return this.waitingStart;
  }

  /**
   * The navigator hands back. Every call requested before it is stale (planned before the
   * navigator's changes): none of them runs. The first to start is answered with `notRun`,
   * the rest with {@link WHEEL_SKIPPED} ("answered"); with none waiting, the next call gets
   * `notRun`, or the turn's end sends `prompt` ("queued"). `answering`: the agent's question
   * gets the hand back as its answer, so no notice is left for a call.
   */
  handBack(notice: { notRun: string; prompt: string }, answering = false): "answered" | "queued" {
    this.breakEpoch("wheel");
    if (answering) {
      this.notice = undefined;
      return "answered";
    }
    this.notice = notice;
    return this.waitingStart > 0 ? "answered" : "queued";
  }

  /** A hand back no call took (the turn ended): its prompt, once. */
  takeNotice(): string | undefined {
    const n = this.notice;
    this.notice = undefined;
    return n?.prompt;
  }

  /** "Take it now": the step under way ends early, as an interruption. False: none is under way. */
  takeWheelNow(): boolean {
    const run = this.active;
    if (!run) return false;
    run.wheel = true;
    run.interrupt("the navigator took the wheel");
    return true;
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
  deleteFile(args: DeleteFileArgs): Promise<string> {
    return this.serialized("delete_file", () => this.deleteFileImpl(args), args.path);
  }
  showFile(args: ShowFileArgs): Promise<string> {
    return this.serialized("show_file", () => this.showFileImpl(args), args.path);
  }
  runCommand(args: RunCommandArgs): Promise<string> {
    return this.serialized("run_command", () => this.runCommandImpl(args), args.command);
  }
  drawOnBoard(args: DrawOnBoardArgs): Promise<string> {
    return this.serialized("draw_on_board", () => this.drawOnBoardImpl(args), `board:${String(args.board ?? "").replace(/^board:/, "")}`);
  }
  exportBoard(args: ExportBoardArgs): Promise<string> {
    return this.serialized("export_board", () => this.exportBoardImpl(args), `board:${String(args.board ?? "").replace(/^board:/, "")}`);
  }

  /**
   * The navigator's Export (the board's menu): written now (at live), a step like the agent's.
   * A picture comes rendered by their page (`data`: SVG markup, PNG base64).
   */
  async exportForNavigator(args: { board: string; format: ExportFormat; folder?: string; data?: string; boardId?: string; content?: string }): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
    // The board they asked for (not one that replaced it), as the picture shows it (their page rendered `content`).
    const now = await this.deps.boards?.read(String(args.board ?? "").replace(/^board:/, "").trim());
    if (now && args.boardId !== undefined && now.id !== args.boardId) return { ok: false, error: `board:${now.name} was replaced (deleted and made again) meanwhile; nothing was exported.` };
    if (now && args.content !== undefined && now.content !== args.content) return { ok: false, error: `board:${now.name} changed since the picture was made; nothing was exported.` };
    const prepared = await this.exportData({ ...args, render: false });
    if (typeof prepared === "string") return { ok: false, error: prepared.replace(/^ERROR: /, "") };
    const done = await this.atLive("write", undefined, () => this.writeExport(prepared));
    const out = done ? await done.value : "ERROR: not exported.";
    return out.startsWith("ERROR") ? { ok: false, error: out.replace(/^ERROR: /, "") } : { ok: true, path: prepared.rel };
  }

  showBoard(args: ShowBoardArgs): Promise<string> {
    return this.serialized("show_board", () => this.showBoardImpl(args), `board:${String(args.board ?? "").replace(/^board:/, "")}`);
  }
  createBoard(args: { name: string; type: BoardType; explanation?: string }): Promise<string> {
    return this.serialized("create_board", () => this.createBoardImpl(args), `board:${String(args.name ?? "")}`);
  }
  listBoards(): Promise<string> {
    return this.serialized("list_boards", () => this.listBoardsImpl());
  }
  /** read_board, text only (backends without images). */
  readBoard(args: { board: string }): Promise<string> {
    return this.serialized("read_board", () => this.readBoardImpl(args, null), `board:${String(args.board ?? "").replace(/^board:/, "")}`);
  }
  /** read_board with a PNG snapshot of a Sketch board (the Copilot SDK backend), rendered by a page. */
  async readBoardRich(args: { board: string }): Promise<{ text: string; image?: { data: string; mimeType: "image/png" } }> {
    const box: { image?: { data: string; mimeType: "image/png" } } = {};
    const text = await this.serialized("read_board", () => this.readBoardImpl(args, box), `board:${String(args.board ?? "").replace(/^board:/, "")}`);
    return box.image ? { text, image: box.image } : { text };
  }
  updateBoardElements(args: UpdateBoardArgs): Promise<string> {
    return this.serialized("update_board_elements", () => this.changeBoardImpl(args, "change"), `board:${String(args.board ?? "").replace(/^board:/, "")}`);
  }
  deleteBoardElements(args: DeleteBoardElementsArgs): Promise<string> {
    return this.serialized("delete_board_elements", () => this.changeBoardImpl(args, "erase"), `board:${String(args.board ?? "").replace(/^board:/, "")}`);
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
    this.inFlight++;
    let releaseChain!: () => void;
    this.chain = new Promise<void>((r) => (releaseChain = r));
    /** Interrupted or stopped since it was requested: it must not start. */
    const stale = () =>
      this.turn !== turn
        ? ABORTED_RESULT
        : this.epoch !== epoch && this.lastBreak
          ? this.lastBreak.kind === "abort"
            ? ABORTED_RESULT
            : this.lastBreak.kind === "wheel"
              ? WHEEL_SKIPPED
              : skippedAfterInterruption(this.lastBreak.words)
          : null;
    return new Promise<string>((resolve) => {
      void (async () => {
        try {
          // A Stop retires the turn's queue: its calls stop waiting on a step that may never end.
          await Promise.race([prev, turnEnded]);
          // The start re-checks, in the same synchronous step, that no interruption or Stop came while it waited.
          this.waitingStart++;
          const started = await this.atLive("step", undefined, () => {
            this.waitingStart--;
            const skip = stale();
            const notice = this.notice;
            // Planned before the navigator's changes: answered with what they changed (the first) or skipped, never run.
            if (skip === WHEEL_SKIPPED && notice !== undefined) {
              this.notice = undefined;
              return Promise.resolve(notice.notRun);
            }
            if (skip !== null) return Promise.resolve(skip);
            if (notice !== undefined) {
              this.notice = undefined;
              // The calls requested with it (a parallel batch) are stale too.
              this.breakEpoch("wheel");
              return Promise.resolve(notice.notRun);
            }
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
            this.inFlight--;
            resolve(result);
            // In the same step: a pending handover holds the gate before the next call can start.
            this.deps.onStepEnd?.();
          });
        } finally {
          releaseChain();
        }
      })();
    });
  }

  private breakEpoch(kind: "interrupt" | "abort" | "wheel", words = ""): void {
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

  /**
   * show_file: the file opened in the editor at lines A–B (outlined, the camera on them)
   * while the explanation is spoken; a step, never a chapter or a change.
   */
  private async showFileImpl(args: ShowFileArgs): Promise<string> {
    this.afterEdit = false;
    if (isBoardPath(args.path)) {
      const target = await this.textTarget(args.path, false);
      if (typeof target === "string") return target.replace("draw on it with draw_on_board and change it with update_board_elements (type_code and replace_code are for Notes boards)", "point at its elements with show_board");
      return this.showText(target.rel, (await target.read()) ?? "", args);
    }
    let abs: string;
    let rel: string;
    try {
      abs = resolveInWorkspace(this.deps.workspace, args.path);
      rel = toRelative(this.deps.workspace, abs);
      await checkWritePath(this.deps.workspace, rel).catch((e: Error) => {
        // A folder isn't "not a file" for us: it gets its own message below.
        if (!/is not a file/.test(e.message)) throw e;
      });
    } catch (e) {
      return `ERROR: ${(e as Error).message}`;
    }
    const st = await fs.stat(abs).catch(() => null);
    if (!st) return `ERROR: ${rel} does not exist.`;
    if (st.isDirectory()) return `ERROR: ${rel} is a folder, not a file.`;
    return this.showText(rel, (await readOrNull(abs)) ?? "", args);
  }

  /** show_file's step: the file opened at lines A–B, outlined, while the explanation is spoken. */
  private async showText(rel: string, content: string, args: ShowFileArgs): Promise<string> {
    const lines = Math.max(1, content.split("\n").length - (content.endsWith("\n") ? 1 : 0));
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);
    const given = num(args.start_line);
    let from = Math.min(lines, Math.max(1, given ?? 1));
    let to = Math.min(lines, Math.max(1, num(args.end_line) ?? from));
    if (from > to) [from, to] = [to, from];
    const range = given === undefined ? "" : from === to ? ` · line ${from}` : ` · lines ${from}–${to}`;
    const result = given === undefined ? `showing ${rel}` : `showing ${rel} lines ${from}–${to}`;
    const explanation = String(args.explanation ?? "").trim();
    return this.paced(interruptedSay, async (run) => {
      const { ui } = this.deps;
      const shown = await this.atLive("step", run.signal, () => {
        const id = `show-${++this.termSeq}-${Date.now().toString(36)}`;
        // The step first (the outline ends at the next tool step), then the file and its outline.
        ui.broadcast({ type: "tool_step", id, phase: "start", tool: "show_file", label: `Showed \`${rel}\`${range}`, args: JSON.stringify({ path: rel, ...(given === undefined ? {} : { start_line: from, end_line: to }) }) });
        ui.broadcast({ type: "tool_step", id, phase: "end", result });
        ui.broadcast({ type: "editor_open", path: rel, content });
        ui.broadcast({ type: "editor_show", path: rel, fromLine: from, toLine: to });
        this.known.set(rel, content);
      });
      if (!shown) return "aborted";
      if (explanation) {
        ui.transcript("agent", explanation);
        ui.setStatus("speaking");
        await this.speak(explanation, run.signal);
      }
      return result;
    });
  }

  private async sayImpl(args: { text: string }): Promise<string> {
    this.afterEdit = false;
    const text = String(args.text ?? "").trim();
    if (!text) return "ERROR: text is empty.";
    return this.paced(interruptedSay, async (run) => {
      this.deps.ui.transcript("agent", text);
      this.deps.ui.setStatus("speaking");
      await this.speak(text, run.signal);
      return "said";
    });
  }

  /** Typing speed at live: the base speed (1×) times the player's speed; 0 stays instant. */
  private typingSpeed(): number {
    const s = this.deps.settings();
    return s.speed <= 0 ? 0 : s.speed * playRate(s);
  }

  /** The beats around an edit (the pause between edits, the pause between its changes), shrunk by the player's speed. */
  private editPacing(): { pauseMs: number; changeMs: number; narrateFirst: boolean } {
    const s = this.deps.settings();
    const clamp = (v: unknown) => Math.min(MAX_EDIT_PAUSE_MS, Math.max(0, Number(v ?? 0) || 0));
    const scale = (ms: number) => (s.speed <= 0 ? 0 : Math.round(ms / playRate(s)));
    return { pauseMs: scale(clamp(s.editPauseMs)), changeMs: scale(clamp(s.changePauseMs)), narrateFirst: s.narrateFirst === true };
  }

  /**
   * The beats before an edit types, each shown at live (in one step with the check):
   * the file-switch interstitial (when the previous edit was in another file), the
   * chapter card with the editor opened at its target, the narration in full (when it
   * comes first), then the countdown and "go". Pauses are gated: held, they wait.
   * Null when nothing was opened (interrupted first); otherwise the narration still
   * running (when it runs during typing). The run may be aborted on return.
   */
  private async beginEdit(
    run: ToolRun,
    e: { rel: string; base: string; original?: string | null; card: EditCard; explanation: string; note: string },
  ): Promise<{ speaking: Promise<void> } | null> {
    const { ui, clock, gate } = this.deps;
    const { pauseMs: fullPause, narrateFirst } = this.editPacing();
    const prev = this.lastEditPath;
    // Right after another edit: half the pause lingers on it (the interstitial, when it's another
    // file), the other half counts down on the new card. Otherwise the card has the whole pause —
    // but a file switch still gets its interstitial (for half of it).
    const switching = prev !== null && prev !== e.rel;
    const linger = this.afterEdit || switching ? Math.round(fullPause / 2) : 0;
    this.afterEdit = true;
    const pauseMs = fullPause - linger;
    if (switching && linger > 0) {
      const shown = await this.atLive("step", run.signal, () => {
        ui.broadcast({ type: "file_switch", from: prev, to: e.rel, newFile: e.card.op === "create", why: e.card.why });
        ui.setStatus("typing");
      });
      if (!shown) return null;
      await gatedSleep(clock, gate, linger, run.signal);
      if (run.signal.aborted) {
        // The interstitial goes away (at live) without an edit.
        await this.atLive("step", undefined, () => ui.broadcast({ type: "edit_go" }));
        return null;
      }
    } else if (linger > 0) {
      await gatedSleep(clock, gate, linger, run.signal);
      if (run.signal.aborted) return null;
    }
    const opened = await this.atLive("step", run.signal, () => {
      ui.transcript("tool", e.note);
      if (e.explanation.trim()) ui.transcript("agent", e.explanation.trim());
      ui.broadcast(e.original === undefined ? { type: "editor_open", path: e.rel, content: e.base } : { type: "editor_open", path: e.rel, content: e.base, original: e.original });
      this.known.set(e.rel, e.base);
      ui.broadcast({ type: "edit_card", card: e.card });
      this.lastEditPath = e.rel;
      this.setWork(e.rel);
      ui.setStatus(narrateFirst ? "speaking" : "typing");
      return this.speak(e.explanation, run.signal);
    });
    if (!opened) return null;
    let speaking = opened.value;
    if (narrateFirst) {
      await speaking;
      speaking = Promise.resolve();
    }
    if (pauseMs > 0 && !run.signal.aborted) {
      const counting = await this.atLive("step", run.signal, () => {
        ui.broadcast({ type: "edit_countdown", ms: pauseMs });
        ui.setStatus("typing");
      });
      if (counting) await gatedSleep(clock, gate, pauseMs, run.signal);
    }
    if (!run.signal.aborted) {
      await this.atLive("step", run.signal, () => {
        ui.broadcast({ type: "edit_go" });
        ui.setStatus("typing");
      });
    }
    return { speaking };
  }

  /**
   * Types the hunks (bottom-up, so offsets stay valid): each one's old text is erased
   * visibly, then its new text typed. Stops where an interruption lands.
   */
  private async animate(run: ToolRun, live: LiveEdit, rel: string, hunks: readonly Hunk[]): Promise<EditProgress> {
    const { ui } = this.deps;
    const opts = { speed: () => this.typingSpeed(), clock: this.deps.clock, gate: this.deps.gate, signal: run.signal };
    const p: EditProgress = { complete: hunks.length === 0, done: 0, typed: 0, erased: 0, last: null };
    const { changeMs } = this.editPacing();
    for (const [i, h] of hunks.entries()) {
      if (run.signal.aborted) break;
      if (i > 0 && changeMs > 0) {
        // Between changes: linger on the one just made, then move to the next and start it at once.
        await gatedSleep(this.deps.clock, this.deps.gate, changeMs, run.signal);
        if (run.signal.aborted) break;
        const moved = await this.atLive("step", run.signal, () => ui.broadcast({ type: "editor_highlight", path: rel, from: h.at, to: h.at + h.del }));
        if (!moved) break;
      }
      if (h.atomic) {
        // Too big to diff: replaced in one step at live, so an interruption never leaves it half-erased.
        const applied = await this.atLive("step", run.signal, () => {
          live.delete(h.at, h.at + h.del);
          ui.broadcast({ type: "editor_delete", path: rel, from: h.at, to: h.at + h.del });
          live.insert(h.at, h.ins);
          ui.broadcast({ type: "editor_insert", path: rel, at: h.at, text: h.ins });
        });
        if (!applied) break;
        p.erased += h.del;
        p.typed += h.ins.length;
        p.last = { hunk: h, erased: h.del, typed: h.ins.length };
        p.done++;
        continue;
      }
      let end = h.at + h.del;
      const erased = await backspaceOut(h.del, {
        ...opts,
        text: live.current.slice(h.at, h.at + h.del),
        onDelete: (n) => {
          live.delete(end - n, end);
          ui.broadcast({ type: "editor_delete", path: rel, from: end - n, to: end });
          end -= n;
        },
      });
      p.erased += erased;
      p.last = { hunk: h, erased, typed: 0 };
      if (erased < h.del) break;
      const typed = await typeOut(h.ins, {
        ...opts,
        rng: this.deps.rng,
        onChunk: (chunk, offset) => {
          live.insert(h.at + offset, chunk);
          ui.broadcast({ type: "editor_insert", path: rel, at: h.at + offset, text: chunk });
        },
      });
      p.typed += typed;
      p.last.typed = typed;
      if (typed < h.ins.length) break;
      p.done++;
    }
    p.complete = p.done === hunks.length;
    return p;
  }

  /**
   * Runs the rest of an edit whose card is up: a failure (e.g. a write error) still ends
   * it — the editor is rolled back, so neither the card nor the half-typed text stays.
   */
  private async finishing(rel: string, live: LiveEdit, rest: () => Promise<string>): Promise<string> {
    try {
      return await rest();
    } catch (e) {
      await this.atLive("step", undefined, () => {
        this.deps.ui.broadcast({ type: "editor_rollback", path: rel, content: live.rollback() });
        this.setWork(null);
      });
      throw e;
    }
  }

  /**
   * Where type_code / replace_code / show_file read and write: a workspace file (confined:
   * no symbolic links, never outside), or a Notes board for `board:<name>` (type_code
   * creates a missing one). An ERROR string when it can't be used.
   */
  private async textTarget(p: string, createNotes: boolean): Promise<TextTarget | string> {
    if (isBoardPath(p)) {
      const name = boardNameOf(p)!;
      const problem = boardNameProblem(name);
      if (problem) return `ERROR: ${problem}`;
      const boards = this.deps.boards;
      if (!boards) return "ERROR: boards aren't available in this session.";
      const board = await boards.read(name);
      if (board?.type === "sketch") return `ERROR: board:${board.name} is a Sketch board: draw on it with draw_on_board and change it with update_board_elements (type_code and replace_code are for Notes boards).`;
      if (!board && !createNotes) return `ERROR: there's no board named "${name}" (list_boards lists them; type_code creates a Notes board).`;
      const rel = `board:${board?.name ?? name.trim()}`;
      this.boardTypes.set(rel, "notes");
      // The board this edit started on: a write never lands on one that replaced it.
      let id = board?.id;
      return {
        rel,
        board: true,
        read: async () => {
          const now = await boards.read(name);
          if (now) {
            id ??= now.id;
            if (now.type !== "notes" || now.id !== id) return null;
            this.boardIds.set(rel, id);
            return now.content;
          }
          if (!createNotes) return null;
          id = (await boards.create(name, "notes")).id;
          this.boardIds.set(rel, id);
          return null;
        },
        write: async (content, before) => {
          const out = await boards.write(name, content, before ?? "", { type: "notes", ...(id ? { id } : {}) });
          return out.ok ? { ok: true, content: out.content } : out.reason === "conflict" ? { ok: false, reason: "conflict", message: out.message } : { ok: false, reason: "refused", message: out.message };
        },
      };
    }
    let abs: string;
    try {
      abs = resolveInWorkspace(this.deps.workspace, p);
      // No symbolic link on the way, nor as the file: the agent can't write (or read) outside the workspace.
      await checkWritePath(this.deps.workspace, p);
    } catch (e) {
      return `ERROR: ${(e as Error).message}`;
    }
    const rel = normalizeRel(p);
    return {
      rel,
      board: false,
      read: () => readOrNull(abs),
      write: async (content, before) => {
        const out = await conditionalWrite(this.deps.workspace, rel, content, before);
        return out.ok ? { ok: true } : out.reason === "conflict" ? { ok: false, reason: "conflict", message: out.message } : { ok: false, reason: "refused", message: out.message };
      },
    };
  }

  private async typeCodeImpl(args: TypeCodeArgs): Promise<string> {
    const target = await this.textTarget(args.path, true);
    if (typeof target === "string") return target;
    const rel = target.rel;
    const mode = args.mode === "append" ? "append" : "overwrite";
    const code = String(args.code ?? "");
    let progress: string | undefined;
    return this.paced(
      (u) => (progress ? interruptedPartialEdit(u, progress) : interruptedEdit(u, rel)),
      async (run) => {
        const before = await target.read();
        const original = before ?? "";
        // Overwriting a file that has content types only what differs; a new (or empty) file, or an append, types it all.
        const diffing = mode === "overwrite" && original.length > 0;
        const base = mode === "append" || diffing ? original : "";
        const hunks: Hunk[] = diffing ? editScript(original, code) : code.length > 0 ? [{ at: base.length, del: 0, ins: code }] : [];
        const op: EditCard["op"] = mode === "append" ? "append" : before === null ? "create" : "overwrite";
        const card = editCard({ ...args, path: rel }, op, base, hunks, { from: diffing ? original : "", to: code }, (diffing ? original.length : 0) + code.length);
        const live = new LiveEdit(rel, original);
        live.setBase(base);
        const { ui } = this.deps;
        const begun = await this.beginEdit(run, { rel, base, original: before, card, explanation: args.explanation ?? "", note: `✎ typing ${rel}${mode === "append" ? " (append)" : ""}` });
        if (!begun) return "not started";
        return this.finishing(rel, live, async () => {
          const p = await this.animate(run, live, rel, hunks);
          if (!run.signal.aborted) {
            ui.setStatus("speaking");
            await begun.speaking;
          }
          const interrupted = run.signal.aborted || !p.complete;
          // An interruption keeps what was typed so far: it is saved and the driver finishes it.
          // A Stop, and an unfinished edit with nothing done, roll back without writing.
          if (interrupted && (run.cancelReason !== undefined || (!p.complete && !(run.utterance !== undefined && p.typed + p.erased > 0)))) {
            ui.broadcast({ type: "editor_rollback", path: rel, content: live.rollback() });
            this.setWork(null);
            return "rolled back";
          }
          const outcome = await this.commit(run, target, live, before, () => this.setWork(null, rel, !p.complete));
          if (outcome === "refused") {
            if (interrupted) progress = `The edit was NOT saved: ${run.refused}`;
            return interrupted ? "not saved" : `ERROR: ${run.refused}`;
          }
          if (outcome !== "committed") {
            if (outcome === "conflict" && interrupted) progress = `The edit was NOT saved: ${conflictOnDisk(rel)}`;
            return outcome === "conflict" && !interrupted ? `ERROR: ${conflictOnDisk(rel)}` : "not saved";
          }
          const remaining = appendRemainder(p, hunks, live.current);
          progress = p.complete
            ? `The edit to ${rel} was fully typed and saved.`
            : remaining !== null
              ? `The edit to ${rel} was PARTLY applied and saved: ${code.length - remaining.length} of ${code.length} characters were typed. The code NOT yet typed is:\n<<<REMAINING\n${remaining}\nREMAINING>>>\nTo finish it, call type_code on ${rel} with mode "append" and that remaining code.`
              : `The edit to ${rel} was PARTLY applied and saved: ${p.done} of ${hunks.length} changes were made. To finish it, call type_code on ${rel} again (mode "overwrite") with the full code; only the remaining differences will be typed:\n<<<FULL\n${code}\nFULL>>>`;
          run.committed = progress;
          return p.complete ? `typed ${code.length} chars into ${rel}` : "partly applied";
        });
      },
    );
  }

  private async replaceCodeImpl(args: ReplaceCodeArgs): Promise<string> {
    const target = await this.textTarget(args.path, false);
    if (typeof target === "string") return target;
    const rel = target.rel;
    const find = String(args.find ?? "");
    const replace = String(args.replace ?? "");
    let progress: string | undefined;
    return this.paced(
      (u) => (progress ? interruptedPartialEdit(u, progress) : interruptedEdit(u, rel)),
      async (run) => {
        const before = await target.read();
        if (run.signal.aborted) return "not started";
        if (before === null) return `ERROR: ${rel} does not exist. Use type_code to create it.`;
        const original = before;
        const found = findExactlyOnce(original, find);
        if (!found.ok) return `ERROR: ${found.error}`;
        const { ui } = this.deps;
        const live = new LiveEdit(rel, original);
        const from = found.index;
        // Only what differs is erased and typed; the lines the replacement keeps never move.
        const hunks = editScript(find, replace).map((h) => ({ ...h, at: h.at + from }));
        const card = editCard({ ...args, path: rel }, "replace", original, hunks.length ? hunks : [{ at: from, del: find.length, ins: "" }], { from: find, to: replace }, find.length + replace.length);
        const begun = await this.beginEdit(run, { rel, base: original, card, explanation: args.explanation ?? "", note: `✎ editing ${rel}` });
        if (!begun) return "not started";
        return this.finishing(rel, live, async () => {
          const p = await this.animate(run, live, rel, hunks);
          if (!run.signal.aborted) {
            ui.setStatus("speaking");
            await begun.speaking;
          }
          const interrupted = run.signal.aborted || !p.complete;
          // A Stop rolls back even a complete edit; an interruption after it completed (during narration) keeps it.
          if (run.cancelReason !== undefined && interrupted) {
            ui.broadcast({ type: "editor_rollback", path: rel, content: live.rollback() });
            this.setWork(null);
            return "rolled back";
          }
          // The edited spot: what the replacement covers now (the hunks all lie inside it).
          const region = live.current.slice(from, from + find.length + (live.current.length - original.length));
          if (!p.complete) {
            const keep = run.utterance !== undefined && p.typed + p.erased > 0 && region.length > 0;
            if (!keep) {
              ui.broadcast({ type: "editor_rollback", path: rel, content: live.rollback() });
              this.setWork(null);
              return "rolled back";
            }
          }
          const outcome = await this.commit(run, target, live, before, () => this.setWork(null, rel, !p.complete));
          if (outcome === "refused") {
            if (interrupted) progress = `The edit was NOT saved: ${run.refused}`;
            return interrupted ? "not saved" : `ERROR: ${run.refused}`;
          }
          if (outcome !== "committed") {
            if (outcome === "conflict" && interrupted) progress = `The edit was NOT saved: ${conflictOnDisk(rel)}`;
            return outcome === "conflict" && !interrupted ? `ERROR: ${conflictOnDisk(rel)}` : "not saved";
          }
          progress = p.complete
            ? `The edit to ${rel} was fully applied and saved.`
            : `The edit to ${rel} was PARTLY applied and saved: ${p.done} of ${hunks.length} changes were made (${p.erased} characters of the old snippet were erased and ${p.typed} characters of the new code were typed). That spot in the file now reads exactly:\n<<<PARTIAL\n${region}\nPARTIAL>>>\nTo finish it, call replace_code on ${rel} with find set to exactly that text and replace set to the full new code:\n<<<REPLACE\n${replace}\nREPLACE>>>`;
          run.committed = progress;
          return p.complete ? `replaced ${find.length} chars with ${replace.length} chars in ${rel}` : "partly applied";
        });
      },
    );
  }

  /** A Sketch board by name (`board:` optional); a missing one is made when `create`. An ERROR string otherwise. */
  private async sketchBoard(board: string, create: boolean): Promise<{ name: string; rel: string } | string> {
    const name = String(board ?? "").replace(/^board:/, "").trim();
    const problem = boardNameProblem(name);
    if (problem) return `ERROR: ${problem}`;
    const boards = this.deps.boards;
    if (!boards) return "ERROR: boards aren't available in this session.";
    const b = await boards.read(name);
    if (b?.type === "notes") return `ERROR: board:${b.name} is a Notes board: write on it with type_code or replace_code (the drawing tools are for Sketch boards).`;
    if (!b && !create) return `ERROR: there's no board named "${name}" (list_boards lists them).`;
    this.boardTypes.set(`board:${b?.name ?? name}`, "sketch");
    if (b) this.boardIds.set(`board:${b.name}`, b.id);
    return { name: b?.name ?? name, rel: `board:${b?.name ?? name}` };
  }

  /** A Sketch board (the one with `id`) as a write target (a save merges per element with changes made meanwhile). */
  private sceneTarget(name: string, rel: string, id: string): TextTarget {
    const boards = this.deps.boards!;
    return {
      rel,
      board: true,
      read: async () => {
        const b = await boards.read(name);
        return b && b.id === id ? b.content : null;
      },
      write: async (content, before) => {
        const out = await boards.write(name, content, before ?? "", { id, type: "sketch" });
        return out.ok ? { ok: true, content: out.content } : { ok: false, reason: out.reason === "conflict" ? "conflict" : "refused", message: out.message };
      },
    };
  }

  /**
   * Plays drawing steps on a Sketch board, at live: each step's elements pop in (a scene
   * frame), a pause between them (shrunk by the player's speed), its label typed at the
   * typing speed. Stops where an interruption lands; a label being typed is finished first.
   */
  private async animateScene(run: ToolRun, rel: string, live: LiveEdit, steps: readonly DrawStep[], files?: Record<string, unknown>): Promise<number> {
    const { ui, clock, gate } = this.deps;
    const s = () => this.deps.settings();
    let done = 0;
    for (const [i, step] of steps.entries()) {
      if (run.signal.aborted) break;
      const pop = s().speed <= 0 ? 0 : Math.round(POP_MS / playRate(s()));
      if (i > 0 && pop > 0) {
        await gatedSleep(clock, gate, pop, run.signal);
        if (run.signal.aborted) break;
      }
      const shown = await this.atLive("step", run.signal, () => {
        const scene = parseScene(live.current);
        const next = serializeScene({ ...scene, elements: applyStep(scene.elements, step), files: i === 0 && files ? { ...scene.files, ...files } : scene.files });
        live.setBase(next);
        ui.broadcast({ type: "editor_scene", path: rel, content: next, focus: step.focus });
      });
      if (!shown) break;
      done++;
      const label = step.label;
      if (!label) continue;
      let text = "";
      const typed = await typeOut(label.text, {
        speed: () => this.typingSpeed(),
        clock,
        gate,
        signal: run.signal,
        rng: this.deps.rng,
        onChunk: (chunk) => {
          text += chunk;
          live.setBase(setLabelInScene(live.current, label.id, text));
          ui.broadcast({ type: "editor_label", path: rel, id: label.id, text });
        },
      });
      if (typed < label.text.length) {
        // Never a half-typed label: it's finished at once (at live), then the drawing stops.
        await this.atLive("step", undefined, () => {
          live.setBase(setLabelInScene(live.current, label.id, label.text));
          ui.broadcast({ type: "editor_label", path: rel, id: label.id, text: label.text });
        });
        break;
      }
    }
    return done;
  }

  /**
   * Draws on a Sketch board like an edit types: its card (a chapter), the narration first,
   * then each element popping in (labels typed), the view following; saved at the end. An
   * interruption keeps what was drawn; a Stop rolls it back.
   */
  private async sceneEdit(
    run: ToolRun,
    e: { name: string; id: string; rel: string; before: string; created: boolean; card: EditCard; explanation: string; note: string; steps: readonly DrawStep[]; files?: Record<string, unknown> },
    describe: (drawn: string, interrupted: boolean) => { result: string; progress: string },
    progress: (text: string) => void,
  ): Promise<string> {
    const { ui } = this.deps;
    const live = new LiveEdit(e.rel, e.before);
    const begun = await this.beginEdit(run, { rel: e.rel, base: e.before, original: e.created ? null : e.before, card: e.card, explanation: e.explanation, note: e.note });
    if (!begun) return "not started";
    return this.finishing(e.rel, live, async () => {
      const done = await this.animateScene(run, e.rel, live, e.steps, e.files);
      if (!run.signal.aborted) {
        ui.setStatus("speaking");
        await begun.speaking;
      }
      const interrupted = run.signal.aborted || done < e.steps.length;
      if (interrupted && (run.cancelReason !== undefined || done === 0)) {
        ui.broadcast({ type: "editor_rollback", path: e.rel, content: live.rollback() });
        this.setWork(null);
        return "rolled back";
      }
      const outcome = await this.commit(run, this.sceneTarget(e.name, e.rel, e.id), live, e.before, () => this.setWork(null));
      if (outcome === "refused") {
        if (interrupted) progress(`The change to ${e.rel} was NOT saved: ${run.refused}`);
        return interrupted ? "not saved" : `ERROR: ${run.refused}`;
      }
      if (outcome !== "committed") return "not saved";
      const out = describe(live.current, interrupted);
      progress(out.progress);
      run.committed = out.progress;
      return out.result;
    });
  }

  private async drawOnBoardImpl(args: DrawOnBoardArgs): Promise<string> {
    const target = await this.sketchBoard(args.board, true);
    if (typeof target === "string") return target;
    const { name, rel } = target;
    const boards = this.deps.boards!;
    let progress: string | undefined;
    return this.paced(
      (u) => (progress ? interruptedPartialEdit(u, progress) : interruptedEdit(u, rel)),
      async (run) => {
        let board = await boards.read(name);
        const created = !board;
        if (!board) {
          await boards.create(name, "sketch");
          board = await boards.read(name);
        }
        if (board) this.boardIds.set(rel, board.id);
        const before = board!.content;
        const scene = parseScene(before);
        let plan: DrawPlan | string;
        /** Image files the drawing brings (Mermaid's, e.g. a class diagram's). */
        let files: Record<string, unknown> | undefined;
        if (typeof args.mermaid === "string" && args.mermaid.trim()) {
          const render = this.deps.render;
          const out = render ? await render({ kind: "mermaid", source: args.mermaid }, MERMAID_TIMEOUT_MS) : { ok: false as const, error: "no page can render it" };
          if (!out.ok) return `ERROR: couldn't convert the Mermaid diagram: ${out.error}`;
          let elements: unknown;
          try {
            const data = JSON.parse(out.data) as { elements?: unknown; files?: unknown };
            elements = data.elements;
            if (data.files && typeof data.files === "object") files = data.files as Record<string, unknown>;
          } catch {
            return "ERROR: couldn't convert the Mermaid diagram: the page's answer wasn't readable.";
          }
          plan = planElements(scene, Array.isArray(elements) ? elements : []);
        } else plan = planDraw(scene, { elements: args.elements, components: args.components });
        if (typeof plan === "string") return plan;
        if (run.signal.aborted) return "not started";
        const items = plan.created;
        const preview: PreviewLine[] = items.slice(0, 8).map((c) => ({ k: "+", text: `${c.type}${c.label ? ` "${c.label}"` : ""} (${c.id})` }));
        const card = sketchCard(rel, args, "draw", items.length, 0, preview);
        const list = (xs: typeof items) => xs.map((c) => `${c.id} (${c.type}${c.label ? ` "${c.label}"` : ""})`).join(", ");
        return this.sceneEdit(
          run,
          { name, id: board!.id, rel, before, created, card, explanation: String(args.explanation ?? ""), note: `✎ drawing on ${rel}`, steps: plan.steps, ...(files ? { files } : {}) },
          (drawn, interrupted) => {
            const there = new Set(parseScene(drawn).elements.map((x) => x.id));
            const yes = items.filter((c) => there.has(c.id));
            const no = items.filter((c) => !there.has(c.id));
            const n = items.length;
            return interrupted
              ? { result: "partly drawn", progress: `The drawing on ${rel} was PARTLY done and saved: ${yes.length} of ${n} elements were drawn (${list(yes) || "none"}). NOT drawn yet: ${list(no)}. To finish, call draw_on_board again with just the rest.` }
              : { result: `drew ${n} element${n === 1 ? "" : "s"} on ${rel}: ${list(items)}`, progress: `The drawing on ${rel} was fully done and saved.` };
          },
          (text) => (progress = text),
        );
      },
    );
  }

  /** An export's file: where it goes, its bytes, and its text (shown as the step's content; none for a PNG). */
  private async exportData(args: { board: string; format: ExportFormat; folder?: string; data?: string; render: boolean }): Promise<{ rel: string; data: string | Buffer; text: string | undefined; title: string } | string> {
    const name = String(args.board ?? "").replace(/^board:/, "").trim();
    const boards = this.deps.boards;
    if (!boards) return "ERROR: boards aren't available in this session.";
    const board = await boards.read(name);
    if (!board) return `ERROR: there's no board named "${name}" (list_boards lists them).`;
    const format = args.format;
    if (!exportFormats(board.type).includes(format as never)) return board.type === "notes" ? "ERROR: a Notes board exports as md." : "ERROR: a Sketch board exports as excalidraw, svg or png.";
    const rel = exportPath(board.name, format, args.folder ?? "design");
    if (!rel) return "ERROR: that folder isn't allowed (a workspace folder, not .git, nothing outside).";
    const title = `Exported board:${board.name} → ${rel}`;
    if (format === "md") return { rel, data: board.content, text: board.content, title };
    const scene = parseScene(board.content);
    if (format === "excalidraw") {
      const json = JSON.stringify({ type: "excalidraw", version: 2, source: "https://github.com/alejandroechev/kaksin", elements: scene.elements.filter((e) => !e.isDeleted), appState: { viewBackgroundColor: "#ffffff", gridSize: null }, files: scene.files }, null, 2);
      return { rel, data: `${json}\n`, text: `${json}\n`, title };
    }
    let data = args.data;
    if (data === undefined && args.render) {
      const out = this.deps.render ? await this.deps.render({ kind: format, scene: board.content }, EXPORT_TIMEOUT_MS) : { ok: false as const, error: "no page can render it" };
      if (!out.ok) return `ERROR: couldn't render the ${format.toUpperCase()}: ${out.error}`;
      data = out.data;
    }
    if (typeof data !== "string" || !data) return `ERROR: no ${format.toUpperCase()} to write.`;
    if (format === "svg") return /^\s*<svg[\s>]/.test(data) ? { rel, data, text: data, title } : "ERROR: that isn't an SVG.";
    const png = Buffer.from(data, "base64");
    if (png.length < 4 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return "ERROR: that isn't a PNG.";
    return { rel, data: png, text: undefined, title };
  }

  /** Writes an export into the workspace (replacing an earlier one), shown as a step; the result. */
  private async writeExport(e: { rel: string; data: string | Buffer; text: string | undefined; title: string }): Promise<string> {
    try {
      await checkWritePath(this.deps.workspace, e.rel);
    } catch (err) {
      return `ERROR: ${(err as Error).message}`;
    }
    const before = await readOrNull(path.join(this.deps.workspace, e.rel));
    const out = await conditionalWrite(this.deps.workspace, e.rel, e.data, null, { overwrite: true });
    if (!out.ok) return `ERROR: ${out.message}`;
    this.showExternalChange(e.rel, out.before === null ? null : before, e.text, e.title);
    this.deps.ui.transcript("tool", e.title);
    this.deps.ui.filesChanged();
    return `exported ${e.title.replace(/^Exported /, "").replace(" → ", " to ")}`;
  }

  /** export_board: the agent writes a board into the workspace (only when the navigator asks), spoken first; a step. */
  private async exportBoardImpl(args: ExportBoardArgs): Promise<string> {
    this.afterEdit = false;
    const prepared = await this.exportData({ ...args, render: true });
    if (typeof prepared === "string") return prepared;
    return this.paced(
      (u) => `INTERRUPTED by the navigator. Their words: "${u}". The board was NOT exported. Answer them with say (briefly), then continue — export it again if still appropriate.`,
      async (run) => {
        const { ui } = this.deps;
        const explanation = String(args.explanation ?? "").trim();
        if (explanation) {
          ui.transcript("agent", explanation);
          ui.setStatus("speaking");
          await this.speak(explanation, run.signal);
          if (run.signal.aborted) return "aborted";
        }
        const done = await this.atLive("write", run.signal, () => this.writeExport(prepared));
        return done ? await done.value : "aborted";
      },
    );
  }

  /**
   * show_board: the Sketch board opened, the view gliding to elements (or a region) and
   * outlining them while the explanation is spoken; a step, never a chapter or a change.
   */
  private async showBoardImpl(args: ShowBoardArgs): Promise<string> {
    this.afterEdit = false;
    const target = await this.sketchBoard(args.board, false);
    if (typeof target === "string") return target;
    const { name, rel } = target;
    const board = await this.deps.boards!.read(name);
    if (!board) return `ERROR: there's no board named "${name}".`;
    const ids = Array.isArray(args.ids) ? args.ids.map(String).filter(Boolean) : [];
    const r = args.region;
    const region = r && [r.x, r.y, r.width, r.height].every((v) => typeof v === "number" && Number.isFinite(v)) ? { x: r.x, y: r.y, width: Math.max(1, r.width), height: Math.max(1, r.height) } : undefined;
    if (!ids.length && !region) return "ERROR: give ids or a region to show.";
    const there = new Set(parseScene(board.content).elements.filter((e) => !e.isDeleted).map((e) => e.id));
    const missing = ids.find((id) => !there.has(id));
    if (missing !== undefined) return `ERROR: no element with id "${missing}" on the board (read_board lists the ids).`;
    const what = ids.length ? `${ids.length} element${ids.length === 1 ? "" : "s"}` : "a region";
    const result = `showing ${what} on ${rel}`.replace("showing a region on", "showing a region of");
    const explanation = String(args.explanation ?? "").trim();
    return this.paced(interruptedSay, async (run) => {
      const { ui } = this.deps;
      const shown = await this.atLive("step", run.signal, () => {
        const id = `show-board-${++this.termSeq}-${Date.now().toString(36)}`;
        ui.broadcast({ type: "tool_step", id, phase: "start", tool: "show_board", label: `Showed \`${rel}\` · ${what}`, args: JSON.stringify({ board: name, ...(ids.length ? { ids } : {}), ...(region ? { region } : {}) }) });
        ui.broadcast({ type: "tool_step", id, phase: "end", result });
        ui.broadcast({ type: "editor_open", path: rel, content: board.content });
        ui.broadcast({ type: "board_show", path: rel, ...(ids.length ? { ids } : {}), ...(region ? { region } : {}) });
        this.known.set(rel, board.content);
      });
      if (!shown) return "aborted";
      if (explanation) {
        ui.transcript("agent", explanation);
        ui.setStatus("speaking");
        await this.speak(explanation, run.signal);
      }
      return result;
    });
  }

  /** create_board: a new Notes or Sketch board, opened (Follow file shows it); the explanation is spoken first. */
  private async createBoardImpl(args: { name: string; type: BoardType; explanation?: string }): Promise<string> {
    this.afterEdit = false;
    const name = String(args.name ?? "").replace(/^board:/, "").trim();
    const problem = boardNameProblem(name);
    if (problem) return `ERROR: ${problem}`;
    if (args.type !== "notes" && args.type !== "sketch") return "ERROR: type is notes or sketch.";
    const boards = this.deps.boards;
    if (!boards) return "ERROR: boards aren't available in this session.";
    if (await boards.read(name)) return `ERROR: A board named "${name}" already exists (use it: board:${name}).`;
    return this.paced(interruptedSay, async (run) => {
      const { ui } = this.deps;
      const explanation = String(args.explanation ?? "").trim();
      if (explanation) {
        ui.transcript("agent", explanation);
        ui.setStatus("speaking");
        await this.speak(explanation, run.signal);
        if (run.signal.aborted) return "not created";
      }
      const made = await this.atLive("write", run.signal, async () => {
        try {
          return await boards.create(name, args.type);
        } catch (e) {
          return (e as Error).message;
        }
      });
      if (!made) return "not created";
      const meta = await made.value;
      if (typeof meta === "string") return `ERROR: ${meta}`;
      const rel = `board:${meta.name}`;
      this.boardTypes.set(rel, meta.type);
      this.boardIds.set(rel, meta.id);
      const content = (await boards.read(meta.name))?.content ?? "";
      await this.atLive("step", undefined, () => {
        ui.broadcast({ type: "editor_open", path: rel, content, original: null });
        ui.transcript("tool", `Created the ${meta.type === "notes" ? "Notes" : "Sketch"} board ${rel}`);
        this.known.set(rel, content);
      });
      return `created the ${meta.type === "notes" ? "Notes" : "Sketch"} board ${rel} (${meta.type === "notes" ? "write on it with type_code" : "draw on it with draw_on_board"}).`;
    });
  }

  /** list_boards: every board of the workspace, with its type and last change. */
  private async listBoardsImpl(): Promise<string> {
    const boards = this.deps.boards;
    if (!boards) return "ERROR: boards aren't available in this session.";
    const list = await boards.list();
    if (!list.length) return "No boards yet (create_board makes one).";
    const now = Date.now();
    return `${list.length} board${list.length === 1 ? "" : "s"}:\n${list.map((b) => `- ${b.name} (${b.type}, changed ${ago(b.updatedAt, now)}, ${new Date(b.updatedAt).toISOString()})`).join("\n")}`;
  }

  /** Snapshots rendered (by a page) for read_board, by the scene they show. */
  private readonly snapshots = new Map<string, string>();

  /**
   * read_board: a Notes board's Markdown, or a Sketch board as text (and, for `image`, a PNG
   * a page renders; none: a note says why). A step on the timeline; the board comes forward.
   */
  private async readBoardImpl(args: { board: string }, image: { image?: { data: string; mimeType: "image/png" } } | null): Promise<string> {
    const name = String(args.board ?? "").replace(/^board:/, "").trim();
    const problem = boardNameProblem(name);
    if (problem) return `ERROR: ${problem}`;
    const boards = this.deps.boards;
    if (!boards) return "ERROR: boards aren't available in this session.";
    const board = await boards.read(name);
    if (!board) return `ERROR: there's no board named "${name}" (list_boards lists them).`;
    const rel = `board:${board.name}`;
    this.boardTypes.set(rel, board.type);
    this.boardIds.set(rel, board.id);
    const { ui } = this.deps;
    const shown = await this.atLive("step", undefined, () => {
      const id = `read-board-${++this.termSeq}-${Date.now().toString(36)}`;
      ui.broadcast({ type: "tool_step", id, phase: "start", tool: "read_board", label: `Read \`${rel}\``, args: JSON.stringify({ board: board.name }) });
      ui.broadcast({ type: "tool_step", id, phase: "end", result: board.type === "notes" ? `${board.content.length} characters of Markdown` : `${parseScene(board.content).elements.filter((e) => !e.isDeleted).length} elements` });
      ui.broadcast({ type: "editor_open", path: rel, content: board.content });
      this.known.set(rel, board.content);
    });
    if (!shown) return ABORTED_RESULT;
    if (board.type === "notes") return board.content;
    let text = describeScene(board.name, parseScene(board.content));
    if (image) {
      const cached = this.snapshots.get(board.content);
      const out = cached ? { ok: true as const, data: cached } : this.deps.render ? await this.deps.render({ kind: "png", scene: board.content }, SNAPSHOT_TIMEOUT_MS) : { ok: false as const, error: "no page can render it" };
      if (out.ok && out.data) {
        if (this.snapshots.size > 20) this.snapshots.clear();
        this.snapshots.set(board.content, out.data);
        image.image = { data: out.data, mimeType: "image/png" };
        text += "\nA snapshot of the board is attached (PNG).";
      } else text += `\n(Snapshot unavailable: ${(out.ok ? "empty image" : out.error).replace(/[.]+$/, "")}.)`;
    }
    return text;
  }

  /** update_board_elements / delete_board_elements: by id, paced like a drawing (an unknown id changes nothing). */
  private async changeBoardImpl(args: UpdateBoardArgs | DeleteBoardElementsArgs, op: "change" | "erase"): Promise<string> {
    const target = await this.sketchBoard(args.board, false);
    if (typeof target === "string") return target;
    const { name, rel } = target;
    const boards = this.deps.boards!;
    let progress: string | undefined;
    return this.paced(
      (u) => (progress ? interruptedPartialEdit(u, progress) : interruptedEdit(u, rel)),
      async (run) => {
        const board = await boards.read(name);
        if (!board) return `ERROR: there's no board named "${name}".`;
        const before = board.content;
        const scene = parseScene(before);
        const plan = op === "change" ? planUpdate(scene, (args as UpdateBoardArgs).changes) : planErase(scene, (args as DeleteBoardElementsArgs).ids);
        if (typeof plan === "string") return plan;
        if (run.signal.aborted) return "not started";
        const items = plan.created;
        const n = items.length;
        const preview: PreviewLine[] = items.slice(0, 8).map((c) => ({ k: op === "erase" ? "-" : "+", text: `${c.id}${c.label ? ` (${c.label})` : ""}` }));
        const card = sketchCard(rel, args, op, op === "change" ? n : 0, op === "erase" ? n : 0, preview);
        const what = (c: (typeof items)[number]) => (op === "change" ? `${c.id} (${c.label})` : `${c.id} (${c.type}${c.label ? ` "${c.label}"` : ""})`);
        return this.sceneEdit(
          run,
          { name, id: board.id, rel, before, created: false, card, explanation: String(args.explanation ?? ""), note: `✎ ${op === "change" ? "changing" : "erasing"} on ${rel}`, steps: plan.steps },
          (_drawn, interrupted) =>
            interrupted
              ? { result: "partly done", progress: `The ${op === "change" ? "changes" : "erasing"} on ${rel} were PARTLY done and saved. Read the board again (read_board) to see what's there, then finish what's left.` }
              : { result: op === "change" ? `changed ${n} element${n === 1 ? "" : "s"} on ${rel}: ${items.map(what).join(", ")}` : `erased ${n} element${n === 1 ? "" : "s"} from ${rel}: ${items.map(what).join(", ")}`, progress: `The ${op === "change" ? "changes" : "erasing"} on ${rel} were fully done and saved.` },
          (text) => (progress = text),
        );
      },
    );
  }

  /**
   * The conditional write: only if the file is still what the edit started from and
   * the run was not stopped. Disk changes only at live: the write starts in one step
   * with the check and holds a "write" token (a rewind waits) until it and its frames
   * are done. An interruption waits for live; a Stop never authorises the write.
   */
  private async commit(run: ToolRun, target: TextTarget, live: LiveEdit, before: string | null, onCommitted: () => void): Promise<CommitOutcome> {
    const { ui } = this.deps;
    const rel = target.rel;
    const rollback = (content: string) => {
      ui.broadcast({ type: "editor_rollback", path: rel, content });
      this.setWork(null);
    };
    const writing = await this.atLive("write", run.stopAc.signal, () =>
      (async (): Promise<CommitOutcome> => {
        if (run.cancelReason !== undefined) return "cancelled";
        // Confined (no symbolic links), conditional on `before`, atomic; a new file never replaces one.
        const out = await target.write(live.current, before);
        if (out.ok) {
          if (out.content !== undefined && out.content !== live.current) live.setBase(out.content);
          return "committed";
        }
        if (out.reason === "conflict") return "conflict";
        run.refused = out.message;
        return "refused";
      })().then(async (outcome) => {
        // A late completion of a stopped turn shows nothing in the new one.
        if (!this.current(run)) return outcome;
        if (outcome === "committed") {
          ui.broadcast({ type: "editor_saved", path: rel, content: live.current });
          this.known.set(rel, live.current);
          onCommitted();
          ui.filesChanged();
        } else if (outcome === "cancelled" || outcome === "refused") rollback(live.rollback());
        else rollback((await target.read()) ?? "");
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

  /**
   * delete_file: a file, or a folder and everything in it. Paced like an edit (its
   * explanation first), done only at live holding a "write" token; each file it removes
   * is a step of its own (shown, a "Deleted" card, then gone), a folder one entry more.
   */
  private async deleteFileImpl(args: DeleteFileArgs): Promise<string> {
    this.afterEdit = false;
    const ws = this.deps.workspace;
    let abs: string;
    let kind: "file" | "dir" | "missing";
    let rel: string;
    if (isBoardPath(args.path)) return "ERROR: boards aren't files: only the navigator renames or deletes a board (in the Boards pane).";
    try {
      abs = resolveInWorkspace(ws, args.path);
      rel = toRelative(ws, abs);
      if (rel.split("/").includes(".git")) return `ERROR: ${rel} is in .git; it can't be deleted.`;
      kind = await checkDeletePath(ws, rel);
    } catch (e) {
      return `ERROR: ${(e as Error).message}`;
    }
    if (kind === "missing") return `ERROR: ${rel} does not exist.`;
    return this.paced(
      (u) => `INTERRUPTED by the navigator. Their words: "${u}". ${rel} was NOT deleted. Answer them with say (briefly), then continue — delete it again if still appropriate.`,
      async (run) => {
        const { ui } = this.deps;
        if (args.explanation?.trim()) ui.transcript("agent", args.explanation.trim());
        ui.setStatus("speaking");
        await this.speak(args.explanation ?? "", run.signal);
        if (run.signal.aborted) return "aborted";
        const listing = kind === "dir" ? await filesIn(abs, rel) : { listed: [rel], total: 1 };
        // A folder with nothing listed (empty, or only dependency folders) is one step of its own.
        const files = listing.listed.length ? listing.listed : [rel];
        const texts = new Map<string, string>();
        for (const f of files) texts.set(f, this.known.get(f) ?? (await smallText(path.join(ws, f))) ?? "");
        const title = String(args.title ?? "").trim();
        // First each file is shown with its "Deleted" card (a rewind to here shows it), a beat, then it goes.
        const shownFirst = await this.atLive("step", run.signal, () => {
          for (const f of files) {
            const content = texts.get(f) ?? "";
            const card = editCard({ path: f, title: kind === "file" && title ? title : `Deleted \`${f}\``, explanation: args.explanation ?? "" }, "delete", content, content ? [{ at: 0, del: content.length, ins: "" }] : [], { from: content, to: "" }, content.length);
            ui.broadcast({ type: "editor_open", path: f, content });
            ui.broadcast({ type: "edit_card", card });
          }
        });
        if (!shownFirst) return "aborted";
        const s = this.deps.settings();
        const linger = s.speed <= 0 ? 0 : Math.max(this.editPacing().pauseMs, Math.round(300 / playRate(s)));
        if (linger > 0) await gatedSleep(this.deps.clock, this.deps.gate, linger, run.signal);
        if (run.signal.aborted) return "aborted";
        const done = await this.atLive("write", run.signal, () =>
          (async () => {
            // Checked again at the moment of deleting: no link swapped in meanwhile.
            if ((await checkDeletePath(ws, rel)) === "missing") return `ERROR: ${rel} does not exist.`;
            await fs.rm(abs, { recursive: true, force: false });
            if (!this.current(run)) return ABORTED_RESULT;
            for (const f of files) {
              ui.broadcast({ type: "editor_removed", path: f });
              this.known.delete(f);
            }
            ui.transcript("tool", kind === "dir" ? `Deleted \`${rel}/\` (${listing.total} files)` : `Deleted \`${rel}\``);
            ui.filesChanged();
            return kind === "dir" ? `deleted directory ${rel} (${listing.total} files)` : `deleted ${rel}`;
          })(),
        );
        if (!done) return "aborted";
        return done.value;
      },
    );
  }

  private async runCommandImpl(args: RunCommandArgs): Promise<string> {
    this.afterEdit = false;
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
        const limits = this.deps.snapshotLimits;
        const before = await snapshotContents(this.deps.workspace, limits).catch(() => null);
        // The navigator's "Command time limit" (Settings); tests may fix it.
        const timeoutMs = this.deps.commandTimeoutMs ?? commandTimeoutSec(this.deps.settings()) * 1000;
        // It launches (and shows) only at live, in one step with the check, and holds a
        // "command" token until it has exited (or been killed): no rewind while it may write.
        const launched = await this.atLive("command", run.signal, () => {
          started = true;
          const id = `t${++this.termSeq}-${Date.now().toString(36)}`;
          ui.transcript("tool", `▶ ${command}`);
          ui.broadcast({ type: "term_start", id, command });
          ui.setStatus("running");
          ui.broadcast({ type: "activity", text: commandActivity(command) });
          return runShell(command, {
            cwd: this.deps.workspace,
            timeoutMs,
            signal: run.signal,
            onData: (data) => {
              if (this.current(run)) ui.broadcast({ type: "term_data", id, data });
            },
          }).then(async (res) => {
            const after = before ? await snapshotContents(this.deps.workspace, limits).catch(() => before) : null;
            // A `git mv` moved files: each move is a step of its own; every other change is a step too.
            const hashes = before && after ? { b: snapshotHashes(before), a: snapshotHashes(after) } : null;
            const { renames, rest } = hashes ? findRenames(diffSnapshots(hashes.b, hashes.a), hashes.b, hashes.a) : { renames: [], rest: [] };
            const changed = [...rest.filter((c) => c.change !== "deleted"), ...rest.filter((c) => c.change === "deleted")];
            const shown = await this.commandChanges(changed, before, after, limits?.fileBytes ?? SNAPSHOT_LIMITS.fileBytes);
            ui.broadcast({ type: "activity", text: null });
            if (!this.current(run)) return ABORTED_RESULT;
            // One step: "Renamed `a` → `b`", or "Moved by `<command>`" for several files (as the Workstreams tile).
            const moves = renames.map((r) => `Moved: ${r.from} → ${r.to}.`);
            if (renames.length) {
              const title = renames.length === 1 ? `Renamed \`${renames[0]!.from}\` → \`${renames[0]!.to}\`` : `Moved by \`${capText(command, 60)}\``;
              ui.broadcast({ type: "tool_step", id: `${id}-mv`, phase: "start", tool: "git mv", label: title, args: JSON.stringify(renames) });
              ui.broadcast({ type: "tool_step", id: `${id}-mv`, phase: "end", result: renames.length === 1 ? title : moves.join("\n") });
              ui.transcript("tool", title);
            }
            // Each file it added or modified is a step ("Changed by `<cmd>`": marks, rewind); deletions are a note.
            const by = `\`${capText(command, 60)}\``;
            for (const c of shown) if (typeof c.after === "string") this.showExternalChange(c.path, c.before, c.after, `Changed by ${by}`);
            const deleted = changed.filter((c) => c.change === "deleted").map((c) => c.path);
            if (deleted.length) ui.transcript("tool", `Deleted by ${by}: ${deleted.join(", ")}`);
            ui.broadcast({ type: "term_exit", id, code: res.code, timedOut: res.timedOut, killed: res.killed, changed: changed.map((c) => c.path), ...(changed.length ? { shown: true } : {}) });
            ui.transcript("tool", `■ exit ${res.code ?? "?"}${res.timedOut ? " (timed out)" : ""}${res.killed ? " (killed)" : ""}`);
            ui.filesChanged();
            const status = res.timedOut ? `TIMED OUT after ${Math.round(timeoutMs / 1000)} s (the navigator's command time limit) and was killed` : `exit code ${res.code}`;
            const listed = shown.map((c) => `${c.path} (${c.change}${c.after === undefined ? ", too big to show" : ""})`);
            const files = changed.length ? `\nFiles it changed (shown to the navigator as steps): ${listed.join(", ")}.` : "";
            const moved = moves.length ? `\n${moves.join("\n")}` : "";
            return `Command \`${command}\` finished: ${status}.${moved}${files}\nOutput (last ${res.output.length} chars):\n${res.output}`;
          });
        });
        if (!launched) return "aborted";
        return launched.value;
      },
    );
  }

  private async askNavigatorImpl(args: { question: string }): Promise<string> {
    this.afterEdit = false;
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
    // Barging in while the question is being asked counts as the answer — but taking the
    // wheel ("Take it now") isn't an answer: the question waits, and the hand back answers it.
    if (run.utterance !== undefined && !run.wheel) return answered(run.utterance);
    // The question shows (sticky) at live; a handover pending on it happens in the same step.
    await this.atLive("step", undefined, () => {
      this.deps.ui.setStatus("waiting");
      this.deps.ui.broadcast({ type: "waiting_for_navigator", question });
      this.deps.onQuestionWaiting?.();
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
        if (run.wheel) {
          this.deps.ui.transcript("interrupt", "The navigator took the wheel.");
          // Its progress (what was applied, how to finish) without the "their words" preamble.
          return `${WHEEL_INTERRUPT}. ${onInterrupt(run.utterance).replace(/^INTERRUPTED by the navigator\. Their words: "[\s\S]*?"\. /, "")}`;
        }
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

/** run_command's time limit in seconds: the navigator's setting, else the default. */
export function commandTimeoutSec(settings: Settings): number {
  const s = settings.commandTimeoutSec;
  return typeof s === "number" && Number.isFinite(s) && s > 0 ? s : DEFAULT_COMMAND_TIMEOUT_SEC;
}

/** The player's speed as the server paces by it (1 when unset or unknown). */
export function playRate(settings: Settings): number {
  const r = settings.rate;
  if (typeof r !== "number" || !Number.isFinite(r)) return 1;
  return Math.min(PLAY_SPEEDS[PLAY_SPEEDS.length - 1]!, Math.max(PLAY_SPEEDS[0]!, r));
}

const firstSentence = (text: string) => splitSentences(text.trim())[0]?.trim() ?? "";
const cap = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** An edit's chapter card: what it changes, where, and its title. Pure. */
export function editCard(args: { path: string; title?: string; explanation?: string }, op: EditCard["op"], base: string, hunks: readonly Hunk[], diff: { from: string; to: string }, fullChars: number): EditCard {
  const why = cap(firstSentence(String(args.explanation ?? "")), 140);
  const given = String(args.title ?? "").replace(/\s+/g, " ").trim();
  const title = cap(given || why.replace(/[.!?]+$/, "") || `${op === "create" ? "Create" : "Edit"} ${args.path}`, 80);
  const range = op === "create" ? null : lineRange(base, hunks);
  const { added, removed, lines } = miniDiff(diff.from, diff.to);
  const { typed, erased } = hunkStats(hunks);
  return {
    path: args.path,
    title,
    titled: given.length > 0,
    why,
    op,
    fromLine: range?.fromLine ?? 0,
    toLine: range?.toLine ?? 0,
    target: range ? { from: range.from, to: range.to } : null,
    added,
    removed,
    preview: lines,
    typeChars: typed,
    eraseChars: erased,
    fullChars,
  };
}

/** A Sketch board step's chapter card: what it draws, changes or erases (elements, not lines). Pure. */
export function sketchCard(path: string, args: { title?: string; explanation?: string }, op: "draw" | "change" | "erase", added: number, removed: number, preview: PreviewLine[]): EditCard {
  const why = cap(firstSentence(String(args.explanation ?? "")), 140);
  const given = String(args.title ?? "").replace(/\s+/g, " ").trim();
  const verb = op === "draw" ? "Draw on" : op === "change" ? "Change" : "Erase from";
  return { path, title: cap(given || why.replace(/[.!?]+$/, "") || `${verb} ${path}`, 80), titled: given.length > 0, why, op, fromLine: 0, toLine: 0, target: null, added, removed, preview, typeChars: 0, eraseChars: 0, fullChars: 0 };
}

/** A reasoning summary, whole and plain (markdown emphasis and headings dropped, blank lines too). */
export function reasoningText(text: string): string {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, "").replace(/\*\*|__|`/g, "").trim())
    .filter(Boolean)
    .join("\n");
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

/** Deleted with their folder but never listed as steps. */
const UNLISTED_DIRS = SKIP_DIRS;
const MAX_LISTED = 200;

/**
 * The regular files under a folder (links not followed), workspace-relative, sorted:
 * the ones shown as steps (at most 200, none in dependency/build folders) and the total.
 */
async function filesIn(absDir: string, relDir: string): Promise<{ listed: string[]; total: number }> {
  const listed: string[] = [];
  let total = 0;
  async function walk(abs: string, rel: string, unlisted: boolean): Promise<void> {
    const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.isDirectory()) await walk(path.join(abs, e.name), `${rel}/${e.name}`, unlisted || UNLISTED_DIRS.has(e.name));
      else if (e.isFile()) {
        total++;
        if (!unlisted && listed.length < MAX_LISTED) listed.push(`${rel}/${e.name}`);
      }
    }
  }
  await walk(absDir, relDir, false);
  return { listed, total };
}

/** A small text file's content (null: too big, binary or unreadable). */
async function smallText(abs: string): Promise<string | null> {
  const buf = await fs.readFile(abs).catch(() => null);
  return buf && buf.length <= 256 * 1024 && !buf.includes(0) ? buf.toString("utf8") : null;
}

async function readOrNull(abs: string): Promise<string | null> {
  try {
    return await fs.readFile(abs, "utf8");
  } catch {
    return null;
  }
}
