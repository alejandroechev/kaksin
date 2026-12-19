/**
 * Which board each board path's live content belongs to (its immutable id). A board deleted
 * and made again under the same name is another board: content cached for the old one
 * (shown, drafted, being drawn on) is stale and never becomes the new one's. Pure.
 */
import { boardNameOf, sameBoardName, type BoardMeta } from "../shared/boards";

export class BoardLive {
  private readonly ids = new Map<string, string>();

  /** Content for `path` arrived from board `id`. */
  bind(path: string, id: string | undefined): void {
    if (id) this.ids.set(path, id);
  }

  idOf(path: string): string | undefined {
    return this.ids.get(path);
  }

  /** The board listed under `path`'s name now (its id). */
  static listedId(path: string, boards: readonly BoardMeta[]): string | undefined {
    const name = boardNameOf(path);
    return name === null ? undefined : boards.find((b) => sameBoardName(b.name, name))?.id;
  }

  /** The live content of `path` is the listed board's. */
  current(path: string, boards: readonly BoardMeta[]): boolean {
    const id = this.ids.get(path);
    return id !== undefined && id === BoardLive.listedId(path, boards);
  }

  /** The boards changed: the paths whose content is of a board gone or replaced (unbound now). */
  invalidate(boards: readonly BoardMeta[]): string[] {
    const out: string[] = [];
    for (const [path, id] of this.ids) {
      if (BoardLive.listedId(path, boards) === id) continue;
      this.ids.delete(path);
      out.push(path);
    }
    return out;
  }
}
