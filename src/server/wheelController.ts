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
import fs from "node:fs/promises";
import path from "node:path";
import { PathError, resolveInWorkspace } from "./core/paths";
import { DISCONNECTED_NOTE, Wheel, buildHandback, handbackPrompt, notRunResult, type WheelState } from "../shared/wheel";
import type { PairSession } from "./session";
import type { ServerMessage } from "../shared/protocol";

export const DEFAULT_WHEEL_GRACE_MS = 60_000;

export interface WheelDeps {
  workspace: string;
  session: PairSession;
  /** The agent's backend exists (a stored session's doesn't until it resumes). */
  live(): boolean;
  /** The wheel's hold changed: re-apply the gate (synchronously). */
  applyHolds(): void;
  /** Tell each tab who drives (`mine`: it's that tab). */
  announce(state: WheelState, owner: string | null): void;
  broadcast(msg: ServerMessage): void;
  reply(owner: string, msg: ServerMessage): void;
  transcript(role: "system" | "navigator", text: string): void;
  /** A file was saved (the file list, a stored record, the session's baseline). */
  saved(rel: string, before: string | null): void;
  /** The owner's tab (or one with its id) is connected. */
  ownerConnected(owner: string): boolean;
  graceMs: number;
}

const normalizeRel = (p: string) => path.posix.normalize(String(p).replace(/\\/g, "/")).replace(/^\.\//, "");

async function readOrNull(abs: string): Promise<string | null> {
  try {
    return await fs.readFile(abs, "utf8");
  } catch {
    return null;
  }
}

/** Written to a temp file next to it, then renamed over it: a reader never sees half a file. */
async function writeAtomic(abs: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.pairpilot-${process.pid}-${Date.now().toString(36)}.tmp`;
  await fs.writeFile(tmp, content, "utf8");
  try {
    await fs.rename(tmp, abs);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

export class WheelController {
  readonly wheel = new Wheel();
  /** Files saved while driving, as they were before the first save (null: created). */
  private readonly driven = new Map<string, string | null>();
  /** Bumped each time the navigator takes the wheel (navigator chapters are per drive). */
  private drive = 0;
  private grace: NodeJS.Timeout | undefined;
  /** Saves run one at a time (a hand back waits for them). */
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: WheelDeps) {}

  get state(): WheelState {
    return this.wheel.state;
  }

  get owner(): string | null {
    return this.wheel.owner;
  }

  /** The navigator holds the agent. */
  get holds(): boolean {
    return this.wheel.holds;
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
    this.deps.announce(this.wheel.state, this.wheel.owner);
    return state;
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
    this.deps.announce(this.wheel.state, this.wheel.owner);
  }

  private started(): void {
    this.drive++;
    this.driven.clear();
    this.deps.applyHolds();
    this.deps.transcript("system", "The navigator took the wheel. The agent waits.");
  }

  /** The driving tab's save: only the owner, only while driving, inside the workspace, and only if the file is still what they last saw. */
  save(owner: string, relPath: string, content: string, expected: string | null): Promise<string | null> {
    const run = async (): Promise<string | null> => {
      const fail = (message: string, disk?: string | null) => {
        this.deps.reply(owner, disk === undefined ? { type: "wheel_error", path: relPath, message } : { type: "wheel_error", path: relPath, message, disk });
        return message;
      };
      if (!this.wheel.holds || this.wheel.owner !== owner) return fail("Only the navigator at the wheel can save.");
      let abs: string;
      try {
        abs = resolveInWorkspace(this.deps.workspace, relPath);
      } catch (e) {
        return fail(e instanceof PathError ? e.message : String(e));
      }
      const rel = normalizeRel(relPath);
      const now = await readOrNull(abs);
      if (now !== expected) return fail(`${rel} changed on disk; reloaded it.`, now);
      if (!this.driven.has(rel)) this.driven.set(rel, now);
      try {
        await writeAtomic(abs, String(content));
      } catch (e) {
        return fail(`Could not save ${rel}: ${(e as Error).message}`);
      }
      const original = this.driven.get(rel)!;
      this.deps.saved(rel, original);
      this.deps.broadcast({ type: "wheel_saved", path: rel, content: String(content), original, created: original === null, drive: this.drive });
      return null;
    };
    const done = this.saving.then(run, run);
    this.saving = done.catch(() => {});
    return done;
  }

  /** What the navigator changed this drive, from disk. */
  private async summary(note: string) {
    const files = [];
    for (const [rel, before] of this.driven) {
      const after = (await readOrNull(resolveInWorkspace(this.deps.workspace, rel))) ?? "";
      files.push({ path: rel, before, after });
    }
    return buildHandback(files, note);
  }

  /**
   * The owner hands back (or cancels a pending handover). The summary is read first,
   * while the agent is still held; then — in one synchronous step — the held call (or
   * question, or next turn) gets it and the hold is released.
   */
  async handBack(owner: string, note = ""): Promise<boolean> {
    if (this.wheel.owner !== owner || this.wheel.state === "agent") return false;
    clearTimeout(this.grace);
    this.grace = undefined;
    if (this.wheel.state === "pending") {
      this.wheel.handBack(owner);
      this.deps.transcript("system", "The navigator let the agent keep the wheel.");
      this.deps.announce(this.wheel.state, null);
      return true;
    }
    await this.saving;
    const h = await this.summary(note);
    if (this.wheel.owner !== owner || this.wheel.state !== "navigator") return false;
    const answering = this.wheel.answering;
    this.wheel.handBack(owner);
    this.driven.clear();
    const { session } = this.deps;
    if (note.trim()) this.deps.transcript("navigator", note.trim());
    this.deps.transcript("system", `The navigator handed back the wheel (${h.files.filter((f) => f.change !== "unchanged").length} file(s) changed).`);
    let prompt: string | undefined;
    if (!this.deps.live()) prompt = handbackPrompt(h);
    else if (answering) {
      this.deps.applyHolds();
      session.router.onUtterance(handbackPrompt(h));
    } else if (session.tools.handBack({ notRun: notRunResult(h), prompt: handbackPrompt(h) }) === "queued" && session.idle) {
      prompt = session.tools.takeNotice();
    }
    this.deps.applyHolds();
    this.deps.announce(this.wheel.state, null);
    if (prompt !== undefined) {
      if (this.deps.live()) session.notify(prompt);
      else this.pendingNotice = prompt;
    }
    return true;
  }

  /** A hand back the agent couldn't receive (its backend wasn't live): told when it resumes. */
  pendingNotice: string | undefined;

  /** PairPilot stops while the navigator drives: treated as handed back (with what was saved); the agent hears it when it resumes. */
  async stopDriving(): Promise<string | undefined> {
    if (this.wheel.state === "agent") return this.pendingNotice;
    if (this.wheel.state === "navigator") {
      await this.saving;
      const h = await this.summary("");
      this.pendingNotice = this.pendingNotice ? `${this.pendingNotice}\n\n${handbackPrompt(h)}` : handbackPrompt(h);
    }
    this.wheel.handBack(this.wheel.owner!);
    this.driven.clear();
    return this.pendingNotice;
  }

  /** A tab left: if it was the driver, the wheel stays theirs for the grace period, then is handed back for them. */
  disconnected(): void {
    const owner = this.wheel.owner;
    if (owner === null || this.deps.ownerConnected(owner) || this.grace) return;
    this.grace = setTimeout(() => {
      this.grace = undefined;
      if (this.wheel.owner === owner && !this.deps.ownerConnected(owner)) void this.handBack(owner, DISCONNECTED_NOTE);
    }, this.deps.graceMs);
    this.grace.unref?.();
  }

  /** The driver's tab is back (a reload): it keeps the wheel. */
  reconnected(owner: string): void {
    if (this.wheel.owner !== owner) return;
    clearTimeout(this.grace);
    this.grace = undefined;
  }

  dispose(): void {
    clearTimeout(this.grace);
  }
}
