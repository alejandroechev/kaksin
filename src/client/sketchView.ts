/**
 * The Sketch board view in the page: it loads the Excalidraw island (React and Excalidraw,
 * a separate chunk) only the first time a Sketch board is shown — or a render is asked for.
 */
import type { Island, IslandCallbacks, IslandOptions } from "./sketchIsland";
import type { SketchElement } from "../shared/sketch";

type IslandModule = typeof import("./sketchIsland");

let load: Promise<IslandModule> | undefined;
/** Loads the island's chunk (once). Excalidraw's fonts come from this server, never a CDN. */
export function loadIsland(): Promise<IslandModule> {
  (window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";
  load ??= import("./sketchIsland");
  return load;
}

export class SketchView {
  private island: Island | null = null;
  private mounting: Promise<Island> | null = null;
  private last: Omit<IslandOptions, "path"> | null = null;
  private path: string | null = null;

  constructor(private readonly host: HTMLElement, private readonly cb: IslandCallbacks) {}

  /** The island has loaded (the chunk was fetched). */
  get loaded(): boolean {
    return this.island !== null;
  }

  private mount(): Promise<Island> {
    this.mounting ??= loadIsland().then((m) => (this.island = new m.Island(this.host, this.cb)));
    return this.mounting;
  }

  /** Shows `path`'s scene; a call with the same options does nothing. */
  show(path: string, opts: Omit<IslandOptions, "path">): void {
    this.host.hidden = false;
    const same = this.last && this.path === path && this.last.boardId === opts.boardId && this.last.scene === opts.scene && this.last.editable === opts.editable && JSON.stringify(this.last.follow) === JSON.stringify(opts.follow) && JSON.stringify(this.last.outline) === JSON.stringify(opts.outline) && this.last.fit === opts.fit;
    if (same) return;
    // Another board: my changes to the one shown are handed over first, as that board's.
    if (this.path !== null && (this.path !== path || this.last?.boardId !== opts.boardId)) this.island?.flushNow();
    this.path = path;
    this.last = opts;
    void this.mount().then((island) => {
      if (this.last === opts) void island.update({ ...opts, path });
    });
  }

  hide(): void {
    if (this.host.hidden) return;
    this.island?.flushNow();
    this.host.hidden = true;
    this.last = null;
    this.path = null;
  }

  /** I changed the canvas and it isn't handed over yet. */
  get pending(): boolean {
    return this.island?.pending ?? false;
  }

  /** My pending changes, now (before handing over or leaving). */
  flushNow(): void {
    this.island?.flushNow();
  }

  elements(): SketchElement[] {
    return this.island?.elements() ?? [];
  }

  selected(): SketchElement[] {
    return this.island?.selected() ?? [];
  }

  viewport(): { x: number; y: number; width: number; height: number } | null {
    return this.island?.viewport() ?? null;
  }

  /** The outline drawn (show_board), on screen; null: none. */
  outlineBox(): DOMRect | null {
    const el = this.host.querySelector<HTMLElement>(".sketch-outline");
    return el && !el.hidden ? el.getBoundingClientRect() : null;
  }
}

/** What only a page can render (asked by the server): a scene as PNG / SVG, Mermaid as elements. */
export async function renderInPage(req: { kind: "png" | "svg"; scene: string } | { kind: "mermaid"; source: string }): Promise<string> {
  const m = await loadIsland();
  return req.kind === "mermaid" ? m.mermaidElements(req.source) : m.renderScene(req.scene, req.kind);
}
