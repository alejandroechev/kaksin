/**
 * The navigator's saves (Take the wheel): confined to the workspace even against
 * symbolic links, conditional on what the navigator last saw, and atomic.
 *
 * - The workspace root is trusted (it may itself be reached through a link): it is
 *   resolved once with realpath. Below it, every folder on the way and the file itself
 *   must be real (no symbolic links); missing folders are created one at a time.
 * - The new content goes to a temp file in the same verified folder. Just before the
 *   commit the folder is checked again (still the real one) and the file re-read:
 *   still what the navigator last saw. An update is then renamed over it; a create is
 *   linked into place, which fails if a file appeared meanwhile (no replace).
 * - What can't be closed in Node: an update's last re-read and its rename are two
 *   system calls, so an external write landing between them (microseconds) is lost.
 */
import { constants as fsc } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { PathError, resolveInWorkspace } from "./paths";

export type WriteOutcome =
  | { ok: true; before: string | null; /** What was committed, when it isn't the content given (a merged board). */ content?: string }
  | { ok: false; reason: "path" | "conflict" | "io"; message: string; disk?: string | null };

export interface WriteHooks {
  /** Tests: runs after the temp file is written, right before the final checks and the commit. */
  beforeCommit?: () => Promise<unknown> | unknown;
  /** Replace whatever is there (an export): no check against `expected`. */
  overwrite?: boolean;
}

const NOFOLLOW = fsc.O_NOFOLLOW ?? 0;

async function lstatOrNull(p: string) {
  try {
    return await fs.lstat(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** The file's bytes (null: it doesn't exist), never through a symbolic link. */
async function readNoFollow(abs: string): Promise<Buffer | null> {
  const st = await lstatOrNull(abs);
  if (!st) return null;
  if (st.isSymbolicLink()) throw new PathError(`${path.basename(abs)} is a symbolic link; not saved.`);
  if (!st.isFile()) throw new PathError(`${path.basename(abs)} is not a file; not saved.`);
  const h = await fs.open(abs, fsc.O_RDONLY | NOFOLLOW);
  try {
    return await h.readFile();
  } finally {
    await h.close();
  }
}

/** The real folder for `rel`'s file under the real root, creating missing folders (unless `create` is false); no symbolic links on the way. */
async function verifiedDir(realRoot: string, rel: string, create = true): Promise<{ dir: string; abs: string }> {
  const target = resolveInWorkspace(realRoot, rel);
  const parts = path.relative(realRoot, target).split(path.sep);
  let dir = realRoot;
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    let st = await lstatOrNull(dir);
    if (!st && !create) break;
    if (!st) {
      try {
        await fs.mkdir(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      st = await fs.lstat(dir);
    }
    if (st.isSymbolicLink()) throw new PathError(`"${rel}" goes through a symbolic link (${path.relative(realRoot, dir).split(path.sep).join("/")}); not saved.`);
    if (!st.isDirectory()) throw new PathError(`"${rel}": ${path.relative(realRoot, dir).split(path.sep).join("/")} is not a folder; not saved.`);
  }
  return { dir, abs: path.join(dir, parts[parts.length - 1]!) };
}

/**
 * May `rel` be written? Inside the workspace, with no symbolic link among its existing
 * folders and not a link itself (nothing is created). Throws a PathError.
 */
export async function checkWritePath(root: string, rel: string): Promise<void> {
  const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
  const { abs } = await verifiedDir(realRoot, rel, false);
  const st = await lstatOrNull(abs);
  if (st?.isSymbolicLink()) throw new PathError(`"${String(rel).replace(/\\/g, "/")}" is a symbolic link; not written.`);
  if (st && !st.isFile()) throw new PathError(`"${String(rel).replace(/\\/g, "/")}" is not a file; not written.`);
}

/**
 * May `rel` be deleted? Inside the workspace (never the root itself), with no symbolic
 * link among its folders and not a link itself. Throws a PathError; says what it is.
 */
export async function checkDeletePath(root: string, rel: string): Promise<"file" | "dir" | "missing"> {
  const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
  const { abs } = await verifiedDir(realRoot, rel, false);
  const st = await lstatOrNull(abs);
  if (!st) return "missing";
  const shown = String(rel).replace(/\\/g, "/");
  if (st.isSymbolicLink()) throw new PathError(`"${shown}" is a symbolic link; not deleted.`);
  if (st.isDirectory()) return "dir";
  if (st.isFile()) return "file";
  throw new PathError(`"${shown}" is not a file or a folder; not deleted.`);
}

const same = (disk: Buffer | null, expected: string | null) => (disk === null ? expected === null : expected !== null && disk.equals(Buffer.from(expected, "utf8")));
const text = (b: Buffer | null) => (b === null ? null : b.toString("utf8"));

/** Writes `content` to `rel` if it is still `expected` (null: it must not exist). */
export async function conditionalWrite(root: string, rel: string, content: string | Buffer, expected: string | null, hooks: WriteHooks = {}): Promise<WriteOutcome> {
  const display = String(rel).replace(/\\/g, "/");
  const conflict = (disk: Buffer | null): WriteOutcome => ({ ok: false, reason: "conflict", disk: text(disk), message: `${display} changed on disk since you last saved it.` });
  let tmp: string | undefined;
  try {
    const realRoot = await fs.realpath(root);
    const { dir, abs } = await verifiedDir(realRoot, rel);
    const current = await readNoFollow(abs);
    if (hooks.overwrite) expected = text(current);
    if (!hooks.overwrite && !same(current, expected)) return conflict(current);
    const mode = current === null ? undefined : (await fs.lstat(abs)).mode & 0o7777;
    tmp = path.join(dir, `.${path.basename(abs)}.kaksin-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.tmp`);
    await fs.writeFile(tmp, content, { encoding: "utf8", flag: "wx", mode: mode ?? 0o666 });
    if (mode !== undefined) await fs.chmod(tmp, mode);
    await hooks.beforeCommit?.();
    // The folder is still the real one (not swapped for a link), and the file still what they saw.
    if ((await fs.realpath(dir)) !== dir) throw new PathError(`"${display}": a folder on its path changed; not saved.`);
    const now = await readNoFollow(abs);
    if (!(hooks.overwrite ? (now === null) === (current === null) && (now === null || now.equals(current!)) : same(now, expected))) return conflict(now);
    if (current === null) {
      try {
        await fs.link(tmp, abs);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") return conflict(await readNoFollow(abs).catch(() => null));
        throw e;
      }
    } else {
      await fs.rename(tmp, abs);
      tmp = undefined;
    }
    return { ok: true, before: text(current) };
  } catch (e) {
    if (e instanceof PathError) return { ok: false, reason: "path", message: e.message };
    return { ok: false, reason: "io", message: `Could not save ${display}: ${(e as Error).message}` };
  } finally {
    if (tmp) await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}
