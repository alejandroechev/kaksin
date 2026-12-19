/**
 * The navigator at the wheel, for one session (a Room). The handover is an agreement:
 * a busy agent finishes its step first ("pending"); then the navigator drives and the
 * agent is held through the session's gate — its next tool call doesn't start, nothing
 * returns to it, nothing is spoken. The driving tab saves files through a confined,
 * conditional, atomic write. Handing back answers the held call NOT RUN with what
 * changed (or prompts an idle agent, or answers its question). A driving tab that
 * disconnects keeps the wheel for a grace period (a reload resumes driving); past it,
 * the wheel is handed back for them.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { conditionalWrite, type WriteOutcome } from "./core/safeWrite";
import { DISCONNECTED_NOTE, Wheel, buildHandback, handbackPrompt, notRunResult, type WheelState } from "../shared/wheel";
import type { PairSession } from "./session";
import type { ServerMessage } from "../shared/protocol";

export const DEFAULT_WHEEL_GRACE_MS = 60_000;

/** The driving socket's principal ("lease:<uuid>", issued by the server per drive) or the HTTP API's ("api"). */
export const API_OWNER = "api";

export interface WheelDeps {
  workspace: string;
  session: PairSession;
  /** The agent's backend exists (a stored session's doesn't until it resumes). */
  live(): boolean;
  /** The wheel's hold changed: re-apply the gate (synchronously). */
  applyHolds(): void;
  /** Resolves once none of the agent's effects is in flight: no effect token in the gate, no approved read running. */
  settled(): Promise<void>;
  /** Tell each tab who drives (`mine`: it holds the lease). */
  announce(): void;
  broadcast(msg: ServerMessage): void;
  reply(owner: string, msg: ServerMessage): void;
  transcript(role: "system" | "navigator", text: string): void;
  /** A file was saved (the file list, a stored record, the session's baseline). */
  saved(rel: string, before: string | null): void;
  /** The owner's socket is connected (the API is always). */
  ownerConnected(owner: string): boolean;
  graceMs: number;
  /** The confined, conditional, atomic write (tests may slow it down). */
  write?: (root: string, rel: string, content: string, expected: string | null, opts?: { boardId?: string }) => Promise<WriteOutcome>;
}

const normalizeRel = (p: string) => path.posix.normalize(String(p).replace(/\\/g, "/")).replace(/^\.\//, "");

export class WheelController {
  readonly wheel = new Wheel();
  /** Files saved while driving, as they were before the navigator's first successful save (null: created). */
  private readonly driven = new Map<string, string | null>();
  /** Each driven file's last successfully committed content (what the hand back summarises — never re-read from disk). */
  private readonly committed = new Map<string, string>();
  /** Bumped each time the navigator takes the wheel (navigator chapters, leases and timers are per drive). */
  private drive = 0;
  /** The navigator may edit: the agent's last effects have settled since the hold began. */
  private ready = false;
  /** Saves are accepted (closed, synchronously, when a hand back starts). */
  private admitting = true;
  /** Saves that failed (a hand back refuses if one fails while it drains them). */
  private failures = 0;
  private grace: NodeJS.Timeout | undefined;
  /** Saves run one at a time (a hand back waits for them). */
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: WheelDeps) {}

  get state(): WheelState {
    return this.wheel.state;
  }

  /** What the tabs see: "pending" until the agent's last effects have settled, even once it's held. */
  get shownState(): WheelState {
    return this.wheel.state === "navigator" && !this.ready ? "pending" : this.wheel.state;
  }

  get owner(): string | null {
    return this.wheel.owner;
  }

  /** The navigator holds the agent. */
  get holds(): boolean {
    return this.wheel.holds;
  }

  /** A new socket principal: a per-drive credential. */
  static newLease(): string {
    return randomUUID();
  }

  take(owner: string): WheelState | null {
    const live = this.deps.live();
    const { session } = this.deps;
    const asking = live && session.router.state === "asking";
    const busy = live && (session.tools.busy || session.router.state === "tool");
    const state = this.wheel.take(owner, { busy, asking });
    if (state === null) {
      this.deps.reply(owner, { type: "wheel_error", path: "", message: "The wheel is already taken." });
      return null;
    }
    if (state === "navigator") this.started();
    else this.deps.transcript("system", "The navigator is taking the wheel after this step.");
    this.deps.announce();
    return this.shownState;
  }

  takeNow(owner: string): boolean {
    if (!this.wheel.takeNow(owner)) return false;
    // Nothing under way after all (the step is between its result and the next call): drive now.
    if (!this.deps.session.tools.takeWheelNow()) this.stepEnded();
    return true;
  }

  /** The agent's step ended (in the same synchronous step its result was handed back). */
  stepEnded(): void {
    if (!this.wheel.stepEnded()) return;
    this.started();
    this.deps.announce();
  }

  /** The agent's question now waits for its answer: a pending handover happens; the hand back answers it. */
  questionWaiting(): void {
    if (!this.wheel.questionWaiting()) return;
    this.started();
    this.deps.announce();
  }

  /**
   * The agent is held from now on (the gate, synchronously): nothing new starts. The
   * navigator may edit once every effect already in flight — a save, a command, an
   * approved read — has settled, whether or not the backend is still live.
   */
  private started(): void {
    const drive = ++this.drive;
    this.driven.clear();
    this.committed.clear();
    this.ready = false;
    this.admitting = true;
    this.deps.applyHolds();
    void this.deps.settled().then(() => {
      if (this.drive !== drive || this.wheel.state !== "navigator") return;
      this.ready = true;
      this.deps.transcript("system", "The navigator took the wheel. The agent waits.");
      this.deps.announce();
    });
  }

  /** The driving principal's save: only while driving (and accepting saves), inside the workspace, and only if the file is still what they last saw. */
  save(owner: string, relPath: string, content: string, expected: string | null, rev?: number, boardId?: string): Promise<string | null> {
    const fail = (message: string, extra: { disk?: string | null; conflict?: boolean } = {}) => {
      this.deps.reply(owner, { type: "wheel_error", path: relPath, message, ...(rev !== undefined ? { rev } : {}), ...extra });
      return message;
    };
    // Admission is decided now, in order with the hand back (which closes it synchronously).
    if (!this.wheel.holds || this.wheel.owner !== owner) return Promise.resolve(fail("Only the navigator at the wheel can save."));
    if (!this.ready) return Promise.resolve(fail("Not yet: the agent's last step is still settling."));
    if (!this.admitting) return Promise.resolve(fail("The wheel is being handed back; not saved."));
    const drive = this.drive;
    const run = async (): Promise<string | null> => {
      if (this.drive !== drive || this.wheel.owner !== owner) return fail("Only the navigator at the wheel can save.");
      const out = await (this.deps.write ?? conditionalWrite)(this.deps.workspace, relPath, String(content), expected, ...(boardId ? [{ boardId }] : []));
      if (!out.ok) {
        this.failures++;
        return out.reason === "conflict" ? fail(out.message, { disk: out.disk ?? null, conflict: true }) : fail(out.message);
      }
      const rel = normalizeRel(relPath);
      // What was committed: a board may have merged it with changes made meanwhile.
      const written = out.content ?? String(content);
      if (!this.driven.has(rel)) this.driven.set(rel, out.before);
      this.committed.set(rel, written);
      const original = this.driven.get(rel)!;
      this.deps.saved(rel, original);
      this.deps.broadcast({ type: "wheel_saved", path: rel, content: written, original, created: original === null, drive: this.drive, ...(rev !== undefined ? { rev } : {}) });
      return null;
    };
    const done = this.saving.then(run, run);
    this.saving = done.catch(() => {});
    return done;
  }

  /** What the navigator changed this drive: each file's original and its last committed content. */
  private summary(note: string) {
    return buildHandback(
      [...this.driven].map(([rel, before]) => ({ path: rel, before, after: this.committed.get(rel) ?? "" })),
      note,
    );
  }

  /**
   * The owner hands back (or cancels a pending handover). Saves stop being accepted at once;
   * those already accepted finish. If one of them fails the hand back is refused and the
   * navigator keeps the wheel. Then — in one synchronous step — the held call (or question,
   * or next turn) gets the summary and the hold is released. `auto`: the grace period's hand
   * back for a disconnected driver (called off if they came back meanwhile).
   */
  async handBack(owner: string, note = "", opts: { auto?: boolean } = {}): Promise<boolean> {
    if (this.wheel.owner !== owner || this.wheel.state === "agent") return false;
    if (opts.auto && this.deps.ownerConnected(owner)) return false;
    if (this.wheel.state === "pending" || !this.ready) {
      // Nothing was edited yet: the agent just keeps the wheel.
      this.clearGrace();
      this.drive++;
      this.wheel.handBack(owner);
      this.ready = false;
      this.deps.applyHolds();
      this.deps.transcript("system", "The navigator let the agent keep the wheel.");
      this.deps.announce();
      return true;
    }
    const drive = this.drive;
    this.admitting = false;
    const failures = this.failures;
    await this.saving;
    const reopen = () => {
      if (this.drive === drive && this.wheel.state === "navigator") this.admitting = true;
      return false;
    };
    if (this.drive !== drive || this.wheel.owner !== owner || this.wheel.state !== "navigator") return false;
    // They came back (a reload) while the grace period's hand back drained the saves: they keep driving.
    if (opts.auto && this.deps.ownerConnected(owner)) return reopen();
    if (this.failures !== failures) {
      this.deps.reply(owner, { type: "wheel_error", path: "", message: "A save failed, so the wheel wasn't handed back. Resolve it, then hand back again.", handback: true });
      return reopen();
    }
    this.clearGrace();
    const h = this.summary(note);
    const answering = this.wheel.answering;
    this.wheel.handBack(owner);
    this.drive++;
    this.ready = false;
    this.driven.clear();
    this.committed.clear();
    const { session } = this.deps;
    if (note.trim()) this.deps.transcript("navigator", note.trim());
    this.deps.transcript("system", `The navigator handed back the wheel (${h.files.filter((f) => f.change !== "unchanged").length} file(s) changed).`);
    let prompt: string | undefined;
    const notice = { notRun: notRunResult(h), prompt: handbackPrompt(h) };
    if (!this.deps.live()) prompt = notice.prompt;
    else if (answering) {
      // Everything planned before (calls queued behind the question) is stale; the answer carries the summary.
      session.tools.handBack(notice, true);
      session.router.onUtterance(notice.prompt);
    } else if (session.tools.handBack(notice) === "queued" && session.idle) {
      prompt = session.tools.takeNotice();
    }
    this.deps.applyHolds();
    this.deps.announce();
    if (prompt !== undefined) {
      if (this.deps.live()) session.notify(prompt);
      else this.pendingNotice = prompt;
    }
    return true;
  }

  /** A hand back the agent couldn't receive (its backend wasn't live): told when it resumes. */
  pendingNotice: string | undefined;

  /** Kaksin stops while the navigator drives: treated as handed back (with what was saved); the agent hears it when it resumes. */
  async stopDriving(): Promise<string | undefined> {
    if (this.wheel.state === "agent") return this.pendingNotice;
    this.clearGrace();
    if (this.wheel.state === "navigator") {
      this.admitting = false;
      await this.saving;
      if (this.wheel.state === "navigator" && this.driven.size > 0) {
        const h = this.summary("");
        this.pendingNotice = this.pendingNotice ? `${this.pendingNotice}\n\n${handbackPrompt(h)}` : handbackPrompt(h);
      }
    }
    if (this.wheel.owner !== null) this.wheel.handBack(this.wheel.owner);
    this.drive++;
    this.ready = false;
    this.driven.clear();
    this.committed.clear();
    return this.pendingNotice;
  }

  /** The driver's socket left: the wheel stays theirs for the grace period, then is handed back for them (unless they came back). */
  disconnected(): void {
    const owner = this.wheel.owner;
    if (owner === null || this.deps.ownerConnected(owner) || this.grace) return;
    const drive = this.drive;
    this.grace = setTimeout(() => {
      this.grace = undefined;
      if (this.drive === drive && this.wheel.owner === owner && !this.deps.ownerConnected(owner)) void this.handBack(owner, DISCONNECTED_NOTE, { auto: true });
    }, this.deps.graceMs);
    this.grace.unref?.();
  }

  /** The driver is back (a reload presenting the lease): they keep the wheel. */
  reconnected(owner: string): void {
    if (this.wheel.owner !== owner) return;
    this.clearGrace();
  }

  private clearGrace(): void {
    clearTimeout(this.grace);
    this.grace = undefined;
  }

  dispose(): void {
    this.clearGrace();
  }
}
