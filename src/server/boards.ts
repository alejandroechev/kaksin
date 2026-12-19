import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { boardNameProblem, emptyBoardContent, MAX_BOARD_BYTES, sameBoardName, type BoardMeta, type BoardType } from "../shared/boards";
import { mergeScenes, sceneClashes } from "../shared/sketch";

/**
 * Design boards, in Kaksin's own storage: `<config>/boards/<workspace-key>/<id>.json`
 * (folders 0700, files 0600, written atomically), one record per board. The key is the
 * workspace folder's: every session there shares its boards; nothing is written in the
 * workspace itself. One store per server; each workspace's boards are cached once read.
 */

interface BoardRecord {
  version: 1;
  id: string;
  name: string;
  type: BoardType;
  createdAt: number;
  updatedAt: number;
  content: string;
}

/** How long a change waits for another process's lock, and when a lock counts as left behind. */
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 15_000;

export type BoardWrite =
  | { ok: true; before: string; content: string }
  | { ok: false; reason: "conflict" | "missing" | "io"; message: string; disk?: string | null };

/** A workspace folder's key: a hash of its absolute path, plus its name (readable). */
export function workspaceKey(workspace: string): string {
  const abs = path.resolve(workspace);
  const hash = crypto.createHash("sha256").update(abs).digest("hex").slice(0, 16);
  const name = path
    .basename(abs)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 40);
  return name ? `${name}-${hash}` : hash;
}

const meta = (r: BoardRecord): BoardMeta => ({ id: r.id, name: r.name, type: r.type, createdAt: r.createdAt, updatedAt: r.updatedAt });

function looksLikeRecord(v: unknown): v is BoardRecord {
  const r = v as BoardRecord;
  return !!r && r.version === 1 && typeof r.id === "string" && typeof r.name === "string" && (r.type === "notes" || r.type === "sketch") && typeof r.content === "string";
}

export class BoardStore {
  private readonly spaces = new Map<string, WorkspaceBoards>();
  private readonly listeners = new Set<(key: string) => void>();

  constructor(readonly root: string) {}

  forWorkspace(workspace: string): WorkspaceBoards {
    const key = workspaceKey(workspace);
    let boards = this.spaces.get(key);
    if (!boards) this.spaces.set(key, (boards = new WorkspaceBoards(path.join(this.root, key), path.resolve(workspace), key, () => this.changed(key))));
    return boards;
  }

  /** `cb(key)` after any change to a workspace's boards (create, write, rename, delete). */
  onChange(cb: (key: string) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private changed(key: string): void {
    for (const cb of this.listeners) cb(key);
  }
}

/** One workspace folder's boards. Operations run one at a time. */
export class WorkspaceBoards {
  private records: Map<string, BoardRecord> | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly watchers = new Set<() => void>();

  constructor(
    readonly dir: string,
    readonly workspace: string,
    readonly key: string,
    private readonly notify: () => void,
  ) {}

  /** `cb()` after any change to these boards (from any session on this folder). */
  watch(cb: () => void): () => void {
    this.watchers.add(cb);
    return () => this.watchers.delete(cb);
  }

  private changed(): void {
    for (const cb of this.watchers) cb();
    this.notify();
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Map<string, BoardRecord>> {
    if (this.records) return this.records;
    const map = new Map<string, BoardRecord>();
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    for (const f of names) {
      if (!f.endsWith(".json") || f === "workspace.json") continue;
      try {
        const r = JSON.parse(await fs.readFile(path.join(this.dir, f), "utf8")) as unknown;
        if (looksLikeRecord(r)) map.set(r.id, r);
      } catch {
        // An unreadable record is skipped (never deleted).
      }
    }
    this.records = map;
    return map;
  }

  private find(map: Map<string, BoardRecord>, name: string): BoardRecord | undefined {
    for (const r of map.values()) if (sameBoardName(r.name, name)) return r;
    return undefined;
  }

  private async save(r: BoardRecord): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const marker = path.join(this.dir, "workspace.json");
    await fs.access(marker).catch(() => fs.writeFile(marker, JSON.stringify({ workspace: this.workspace }, null, 2), { mode: 0o600 }));
    const file = path.join(this.dir, `${r.id}.json`);
    const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(r), { mode: 0o600 });
    await fs.rename(tmp, file);
  }

  /**
   * A change, one at a time here and across processes (another Kaksin on the same config
   * folder): under the folder's lock file, from the records as they are on disk now.
   */
  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    return this.serial(async () => {
      const release = await this.lock();
      try {
        this.records = undefined;
        return await fn();
      } finally {
        await release();
      }
    });
  }

  /** The folder's lock: an exclusively created file; one left by a process that died goes after a while. */
  private async lock(): Promise<() => Promise<void>> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, ".lock");
    const until = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        const h = await fs.open(file, "wx", 0o600);
        await h.writeFile(String(process.pid));
        await h.close();
        return () => fs.rm(file, { force: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      const st = await fs.stat(file).catch(() => null);
      if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        await fs.rm(file, { force: true });
        continue;
      }
      if (Date.now() > until) throw new Error("The boards are busy (another Kaksin is saving); try again.");
      await new Promise((r) => setTimeout(r, 15 + Math.random() * 20));
    }
  }

  /** Every board, by name. */
  list(): Promise<BoardMeta[]> {
    return this.serial(async () => [...(await this.load()).values()].map(meta).sort((a, b) => a.name.localeCompare(b.name)));
  }

  /** A board (null: none by that name). */
  read(name: string): Promise<(BoardMeta & { content: string }) | null> {
    return this.serial(async () => {
      const r = this.find(await this.load(), name);
      return r ? { ...meta(r), content: r.content } : null;
    });
  }

  create(name: string, type: BoardType): Promise<BoardMeta> {
    return this.mutate(async () => {
      const problem = boardNameProblem(name);
      if (problem) throw new Error(problem);
      if (type !== "notes" && type !== "sketch") throw new Error("A board is either notes or sketch.");
      const map = await this.load();
      const clean = name.trim();
      if (this.find(map, clean)) throw new Error(`A board named "${clean}" already exists.`);
      const now = Date.now();
      const r: BoardRecord = { version: 1, id: crypto.randomUUID(), name: clean, type, createdAt: now, updatedAt: now, content: emptyBoardContent(type) };
      await this.save(r);
      map.set(r.id, r);
      this.changed();
      return meta(r);
    });
  }

  rename(name: string, to: string): Promise<BoardMeta> {
    return this.mutate(async () => {
      const problem = boardNameProblem(to);
      if (problem) throw new Error(problem);
      const map = await this.load();
      const r = this.find(map, name);
      if (!r) throw new Error(`There's no board named "${name}".`);
      const other = this.find(map, to);
      if (other && other !== r) throw new Error(`A board named "${to.trim()}" already exists.`);
      const next = { ...r, name: to.trim(), updatedAt: Date.now() };
      await this.save(next);
      map.set(r.id, next);
      this.changed();
      return meta(next);
    });
  }

  delete(name: string): Promise<void> {
    return this.mutate(async () => {
      const map = await this.load();
      const r = this.find(map, name);
      if (!r) throw new Error(`There's no board named "${name}".`);
      await fs.rm(path.join(this.dir, `${r.id}.json`), { force: true });
      map.delete(r.id);
      this.changed();
    });
  }

  /**
   * Writes a board's content if it is still `expected` (what the writer last saw). A sketch
   * that changed meanwhile is merged per element (the last write wins); notes conflict.
   */
  write(name: string, content: string, expected: string | null, opts: { id?: string; type?: BoardType } = {}): Promise<BoardWrite> {
    return this.mutate(async () => {
      const map = await this.load();
      const r = this.find(map, name);
      if (!r) return { ok: false, reason: "missing", message: `There's no board named "${name}".`, disk: null };
      // Meant for another board (this one replaced it under the same name), or of another type: never written.
      if ((opts.id !== undefined && r.id !== opts.id) || (opts.type !== undefined && r.type !== opts.type)) {
        return { ok: false, reason: "missing", message: `board:${r.name} was replaced (deleted and made again) since it was read; nothing was written.`, disk: null };
      }
      let next = content;
      if (expected !== null && r.content !== expected) {
        if (r.type !== "sketch") return { ok: false, reason: "conflict", message: `board:${r.name} changed since it was read.`, disk: r.content };
        const clashes = sceneClashes(expected, r.content, content);
        if (clashes.length) return { ok: false, reason: "conflict", message: `board:${r.name}: element ids ${clashes.join(", ")} were added by someone else meanwhile.`, disk: r.content };
        next = mergeScenes(expected, r.content, content);
      }
      // On what would be committed (a merge carries their elements and files too; unused files are pruned).
      if (Buffer.byteLength(next) > MAX_BOARD_BYTES) return { ok: false, reason: "io", message: `board:${r.name} is too big to save (over ${MAX_BOARD_BYTES / 1024 / 1024} MB).` };
      const before = r.content;
      const rec = { ...r, content: next, updatedAt: Date.now() };
      try {
        await this.save(rec);
      } catch (e) {
        return { ok: false, reason: "io", message: `board:${r.name} could not be saved: ${(e as Error).message}` };
      }
      map.set(r.id, rec);
      this.changed();
      return { ok: true, before, content: next };
    });
  }
}
