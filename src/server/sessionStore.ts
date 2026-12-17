import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { AgentKind, ProviderId } from "../shared/agents";
import type { Settings, TranscriptEntry, WorkFiles } from "../shared/protocol";
import { isSessionId, type ListStatus } from "../shared/sessions";

/**
 * One stored pairing session, ~/.pairspective/sessions/<id>.json. Never holds an API key:
 * keys stay in the agent settings (~/.pairspective/config.json, and only when remembered).
 */
export interface StoredSession {
  version: 1;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  workspace: string;
  /** The git worktree's branch, when the session runs in one it made. */
  branch?: string;
  agent: { kind: AgentKind; provider: ProviderId; model: string; label: string };
  task: string;
  transcript: TranscriptEntry[];
  work: WorkFiles;
  files: string[];
  status: ListStatus;
  settings: Settings;
  /** What the backend needs to continue the conversation (a session id, or the history). */
  resume?: { kind: AgentKind; handle: unknown };
  /** Files opened by the navigator or worked on by the agent, newest first (the quick switcher's Recent). */
  recentFiles?: string[];
  /** The navigator was driving when Pairspective stopped: what they changed, told to the agent when it resumes. */
  wheelNotice?: string;
}

export const MAX_TRANSCRIPT = 1000;
export const MAX_TEXT_CHARS = 20_000;
/** A larger resume handle isn't stored: resuming then starts fresh from a summary. */
export const MAX_HANDLE_BYTES = 4 * 1024 * 1024;

/** A sortable, url-safe id: 20261212-203000-1a2b3c4d. */
export function newSessionId(d = new Date()): string {
  const p = (x: number) => String(x).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${stamp}-${crypto.randomBytes(4).toString("hex")}`;
}

function looksStored(v: unknown): v is StoredSession {
  const s = v as StoredSession;
  return !!s && typeof s === "object" && s.version === 1 && isSessionId(s.id) && typeof s.title === "string" && typeof s.workspace === "string" && Array.isArray(s.transcript) && !!s.agent;
}

/** The session directory (0700) with one 0600 JSON file per session, written atomically. */
export class SessionStore {
  private pending = new Map<string, { timer: NodeJS.Timeout; get: () => StoredSession }>();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly debounceMs: number;
  private readonly warn: (message: string) => void;

  constructor(
    readonly dir: string,
    opts: { debounceMs?: number; warn?: (message: string) => void } = {},
  ) {
    this.debounceMs = opts.debounceMs ?? 500;
    this.warn = opts.warn ?? ((m) => console.warn(`[sessions] ${m}`));
  }

  private file(id: string): string {
    if (!isSessionId(id)) throw new Error(`Invalid session id: ${id}`);
    return path.join(this.dir, `${id}.json`);
  }

  async list(): Promise<StoredSession[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const out: StoredSession[] = [];
    for (const name of names) {
      if (!name.endsWith(".json") || !isSessionId(name.slice(0, -5))) continue;
      const s = await this.read(path.join(this.dir, name));
      if (s) out.push(s);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async load(id: string): Promise<StoredSession | undefined> {
    if (!isSessionId(id)) return undefined;
    return this.read(this.file(id), true);
  }

  private async read(file: string, quietIfMissing = false): Promise<StoredSession | undefined> {
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch (e) {
      if (!quietIfMissing || (e as NodeJS.ErrnoException).code !== "ENOENT") this.warn(`could not read ${path.basename(file)}: ${(e as Error).message}`);
      return undefined;
    }
    try {
      const v = JSON.parse(text) as unknown;
      if (looksStored(v)) return v;
      this.warn(`skipped ${path.basename(file)}: not a Pairspective session`);
    } catch (e) {
      this.warn(`skipped ${path.basename(file)}: ${(e as Error).message}`);
    }
    return undefined;
  }

  /** Writes now (temp file + rename), after any write already queued. */
  async save(rec: StoredSession): Promise<void> {
    const file = this.file(rec.id);
    const run = this.chain.then(() => this.write(file, this.capped(rec)));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async write(file: string, rec: StoredSession): Promise<void> {
    const text = `${JSON.stringify(rec)}\n`;
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.dir, 0o700);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    try {
      await fs.writeFile(tmp, text, { mode: 0o600 });
      await fs.chmod(tmp, 0o600);
      await fs.rename(tmp, file);
    } catch (e) {
      await fs.rm(tmp, { force: true });
      throw e;
    }
  }

  private capped(rec: StoredSession): StoredSession {
    const transcript = rec.transcript.slice(-MAX_TRANSCRIPT).map((e) => (e.text.length > MAX_TEXT_CHARS ? { ...e, text: `${e.text.slice(0, MAX_TEXT_CHARS)}…` } : e));
    const out: StoredSession = { ...rec, transcript };
    if (rec.resume) {
      let size = Infinity;
      try {
        size = Buffer.byteLength(JSON.stringify(rec.resume.handle) ?? "");
      } catch {
        /* unserialisable */
      }
      if (size > MAX_HANDLE_BYTES) {
        this.warn(`session ${rec.id}: the resume history is too large to store (${Math.round(size / 1024)} KB); resuming will start fresh from a summary.`);
        delete out.resume;
      }
    }
    return out;
  }

  /** Debounced save: `get` is called when the write happens, so the latest state is stored. */
  schedule(id: string, get: () => StoredSession): void {
    const prev = this.pending.get(id);
    if (prev) {
      prev.get = get;
      return;
    }
    const timer = setTimeout(() => {
      const p = this.pending.get(id);
      this.pending.delete(id);
      if (p) this.save(p.get()).catch((e: Error) => this.warn(`could not save session ${id}: ${e.message}`));
    }, this.debounceMs);
    timer.unref?.();
    this.pending.set(id, { timer, get });
  }

  /** Writes every scheduled save now (shutdown). */
  async flush(): Promise<void> {
    const all = [...this.pending.entries()];
    this.pending.clear();
    for (const [, p] of all) clearTimeout(p.timer);
    await Promise.all(all.map(([id, p]) => this.save(p.get()).catch((e: Error) => this.warn(`could not save session ${id}: ${e.message}`))));
    await this.chain;
  }

  /** Removes the session's file (its workspace is never touched). */
  async delete(id: string): Promise<void> {
    const p = this.pending.get(id);
    if (p) clearTimeout(p.timer);
    this.pending.delete(id);
    if (!isSessionId(id)) return;
    await this.chain;
    await fs.rm(this.file(id), { force: true });
  }
}
