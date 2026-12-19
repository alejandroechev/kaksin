/**
 * The driving tab's working copies (Take the wheel), and their saves. Pure.
 *
 * - A draft keeps the file's own line endings (the editor works in LF).
 * - A save is conditional on what this tab last confirmed on disk; one save per file is
 *   in flight at a time, so each expects exactly the bytes the previous one wrote.
 * - A refused save never touches the draft: a conflict is resolved by the navigator
 *   (keep mine: save over what's there now; take disk: drop the draft), any other failure
 *   by retrying or discarding it. Until then the file isn't saved again.
 * - Settled: nothing in flight, nothing unsaved, nothing failed (a hand back waits for it).
 */
import { restoreEol } from "../shared/eol";

export interface SaveRequest {
  path: string;
  content: string;
  /** What the file must still be on disk (null: it must not exist). */
  expected: string | null;
  rev: number;
}

export interface SaveFailure {
  message: string;
  conflict: boolean;
  /** Refused only because the agent was working (my own board edits): tried again once it's idle. */
  busy?: boolean;
  /** What's on disk now (a conflict). */
  disk?: string | null;
}

export interface DraftOptions {
  /**
   * A save the server merged (`committed` instead of `sent`) while I edited on (`current`):
   * my newer edit on top of what was committed. Default: my text as it is.
   */
  rebase?: (path: string, sent: string, committed: string, current: string) => string;
  /** An edit tries a failed save again (not a conflict, which I resolve). Default: only retry() does. */
  retryOnEdit?: boolean;
}

export class Drafts {
  constructor(private readonly opts: DraftOptions = {}) {}

  private readonly docs = new Map<string, string>();
  /** What this tab last confirmed on disk (null: doesn't exist). */
  private readonly disk = new Map<string, string | null>();
  private readonly inflight = new Map<number, { path: string; content: string }>();
  private readonly failed = new Map<string, SaveFailure>();
  private rev = 0;

  /** A file opened for editing (null: it doesn't exist). Already open: kept as it is. */
  load(path: string, content: string | null): void {
    if (this.docs.has(path)) return;
    this.disk.set(path, content);
    if (content !== null) this.docs.set(path, content);
  }

  /** A new file (empty; saved as soon as flushed). */
  create(path: string): void {
    this.docs.set(path, "");
    if (!this.disk.has(path)) this.disk.set(path, null);
  }

  has(path: string): boolean {
    return this.docs.has(path);
  }

  doc(path: string): string | undefined {
    return this.docs.get(path);
  }

  paths(): string[] {
    return [...this.docs.keys()];
  }

  /** The editor's text (LF) for `path`, back in the file's own line endings. */
  edit(path: string, lfText: string): void {
    const before = this.docs.get(path);
    if (before === undefined) return;
    const failed = this.failed.get(path);
    if (this.opts.retryOnEdit && failed && !failed.conflict) this.failed.delete(path);
    this.docs.set(path, restoreEol(before, lfText));
  }

  private busy(path: string): boolean {
    for (const s of this.inflight.values()) if (s.path === path) return true;
    return false;
  }

  /** Differs from what's confirmed on disk. */
  dirty(path: string): boolean {
    const doc = this.docs.get(path);
    if (doc === undefined) return false;
    return this.disk.get(path) !== doc;
  }

  /** The saves to send now. */
  flush(): SaveRequest[] {
    const out: SaveRequest[] = [];
    for (const path of this.docs.keys()) {
      if (!this.dirty(path) || this.busy(path) || this.failed.has(path)) continue;
      const content = this.docs.get(path)!;
      const rev = ++this.rev;
      this.inflight.set(rev, { path, content });
      out.push({ path, content, expected: this.disk.has(path) ? this.disk.get(path)! : null, rev });
    }
    return out;
  }

  /**
   * Save `rev` was written — as `committed` when the server merged it (a board): that's on
   * disk now, and the draft too unless it changed since. False: not one of ours.
   */
  ack(rev: number, committed?: string): boolean {
    const s = this.inflight.get(rev);
    if (!s) return false;
    this.inflight.delete(rev);
    const written = committed ?? s.content;
    this.disk.set(s.path, written);
    if (written !== s.content) {
      const doc = this.docs.get(s.path);
      // Untouched since: what was committed. Edited since: my edit rebased onto it (never undoing theirs).
      if (doc === s.content) this.docs.set(s.path, written);
      else if (doc !== undefined && this.opts.rebase) this.docs.set(s.path, this.opts.rebase(s.path, s.content, written, doc));
    }
    return true;
  }

  /** Save `rev` was refused: the draft stays; the navigator resolves it. */
  error(rev: number, f: { message: string; conflict?: boolean; disk?: string | null; busy?: boolean }): string | null {
    const s = this.inflight.get(rev);
    if (!s) return null;
    this.inflight.delete(rev);
    this.failed.set(s.path, { message: f.message, conflict: f.conflict === true, ...(f.disk !== undefined ? { disk: f.disk } : {}), ...(f.busy ? { busy: true } : {}) });
    return s.path;
  }

  /** The saves refused only because the agent was working: cleared to go again; their paths. */
  retryBusy(): string[] {
    const out: string[] = [];
    for (const [path, f] of this.failed) {
      if (!f.busy) continue;
      this.failed.delete(path);
      out.push(path);
    }
    return out;
  }

  failure(path: string): SaveFailure | undefined {
    return this.failed.get(path);
  }

  failures(): Array<[string, SaveFailure]> {
    return [...this.failed];
  }

  /** A conflict: their draft is saved over what's on disk now. */
  keepMine(path: string): void {
    const f = this.failed.get(path);
    if (!f) return;
    this.failed.delete(path);
    if (f.disk !== undefined) this.disk.set(path, f.disk);
  }

  /** A conflict: the draft is dropped for what's on disk now. */
  takeDisk(path: string): void {
    const f = this.failed.get(path);
    if (!f) return;
    this.failed.delete(path);
    const disk = f.disk !== undefined ? f.disk : (this.disk.get(path) ?? null);
    this.disk.set(path, disk);
    if (disk === null) this.docs.delete(path);
    else this.docs.set(path, disk);
  }

  /** Another failure: try that save again. */
  retry(path: string): void {
    this.failed.delete(path);
  }

  /** Another failure: drop the draft (back to what's confirmed on disk). */
  discard(path: string): void {
    this.failed.delete(path);
    const disk = this.disk.get(path) ?? null;
    if (disk === null) {
      this.docs.delete(path);
      this.disk.delete(path);
    } else this.docs.set(path, disk);
  }

  /** The board under this path was replaced: its draft, what was confirmed and any answer still to come are forgotten. */
  forget(path: string): void {
    this.docs.delete(path);
    this.disk.delete(path);
    this.failed.delete(path);
    for (const [rev, s] of this.inflight) if (s.path === path) this.inflight.delete(rev);
  }

  /** A save is in flight. */
  get saving(): boolean {
    return this.inflight.size > 0;
  }

  /** Nothing in flight, unsaved or failed. */
  settled(): boolean {
    return this.inflight.size === 0 && this.failed.size === 0 && ![...this.docs.keys()].some((p) => this.dirty(p));
  }

  clear(): void {
    this.docs.clear();
    this.disk.clear();
    this.inflight.clear();
    this.failed.clear();
  }
}
