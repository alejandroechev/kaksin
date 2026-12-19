// @test-skip: the Excalidraw React island is exercised end to end (e2e/boards.spec.ts); its pure parts live in shared/sketch.ts.
/**
 * The Sketch board's Excalidraw canvas: a React island, loaded (with React and Excalidraw)
 * only when a Sketch board is shown. The scene comes from the server (the board's content,
 * or its version at the playhead); my changes go back through `onLocalChange`. Also renders
 * what only a browser can: a scene as PNG / SVG, Mermaid as Excalidraw elements.
 */
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Excalidraw, convertToExcalidrawElements, exportToBlob, exportToSvg, restoreElements, sceneCoordsToViewportCoords } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { canvasScene, mergeScenes, parseScene, sceneSignature, type SketchElement } from "../shared/sketch";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Api = any;

export interface IslandOptions {
  /** The board shown (my changes are that board's, whatever is shown when they're handed over). */
  path: string;
  /** Its board (immutable id): a board made again under the same name is another one, my changes never go to it. */
  boardId?: string;
  /** The scene to show (a board's content). */
  scene: string;
  /** I may change it (at live, and allowed to). */
  editable: boolean;
  /** Elements (or a region) to bring into view: the one being drawn, or show_board's (fitted in view). */
  follow: string[] | Region | null;
  /** Elements (or a region) to outline (show_board). */
  outline: string[] | Region | null;
  /** Fit what's followed in view (show_board), rather than just scrolling to it. */
  fit?: boolean;
}

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IslandCallbacks {
  /** I changed a board's scene (debounced): the board, its content now, and what it was when I started (`base`). */
  onLocalChange(edit: { path: string; boardId?: string; scene: string; base: string }): void;
  /** The elements I selected (ids). */
  onSelection(ids: string[]): void;
}

const key = (els: readonly SketchElement[]) => sceneSignature(els);

export class Island {
  private api: Api | null = null;
  private readonly root: Root;
  private opts: IslandOptions | null = null;
  /** The scene last applied from outside (what my changes are relative to). */
  private applied = "";
  private appliedKey = "";
  /** My changes not yet handed over: on which board, and what it was when they started. */
  private dirty = false;
  private dirtyPath = "";
  private dirtyBoardId: string | undefined;
  private dirtyBase = "";
  private timer = 0;
  private selTimer = 0;
  private lastSel = "";
  private lastFollow = "";
  private ready: Promise<void>;
  private resolveReady!: () => void;
  private readonly outlineEl: HTMLElement;
  private readonly canvasEl: HTMLElement;
  private pointerDown = false;
  private lastFlush = -Infinity;
  /** When I last used the canvas (a change without that is Excalidraw's own: fonts measured, elements normalised). */
  private lastInput = -Infinity;

  constructor(private readonly host: HTMLElement, private readonly cb: IslandCallbacks) {
    this.ready = new Promise((r) => (this.resolveReady = r));
    this.canvasEl = document.createElement("div");
    this.canvasEl.className = "sketch-canvas";
    this.outlineEl = document.createElement("div");
    this.outlineEl.className = "sketch-outline";
    this.outlineEl.dataset.testid = "pp-board-outline";
    this.outlineEl.hidden = true;
    host.append(this.canvasEl, this.outlineEl);
    for (const ev of ["pointerdown", "pointerup", "keydown", "paste", "drop", "input"]) host.addEventListener(ev, () => (this.lastInput = performance.now()), { capture: true });
    // A drag is one change, handed over once the pointer is up.
    host.addEventListener("pointerdown", () => (this.pointerDown = true), { capture: true });
    window.addEventListener("pointerup", () => (this.pointerDown = false), { capture: true });
    this.root = createRoot(this.canvasEl);
  }

  private renderReact(editable: boolean, initial: string): void {
    const scene = parseScene(initial);
    this.root.render(
      createElement(Excalidraw as any, {
        excalidrawAPI: (api: Api) => {
          if (this.api) return;
          this.api = api;
          this.resolveReady();
        },
        initialData: { elements: restoreElements(scene.elements as any, null, { refreshDimensions: false, repairBindings: true }), files: scene.files, appState: { viewBackgroundColor: "#ffffff", theme: "dark" }, scrollToContent: true },
        viewModeEnabled: !editable,
        theme: "dark",
        UIOptions: { canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, toggleTheme: false } },
        onChange: (elements: readonly SketchElement[], appState: any) => this.changed(elements, appState),
      }),
    );
  }

  /** Shows the scene (a new one, or the same one moved on). */
  async update(opts: IslandOptions): Promise<void> {
    // Another board: my changes to this one are handed over first (as this one's).
    const other = this.opts !== null && (this.opts.path !== opts.path || this.opts.boardId !== opts.boardId);
    if (other && this.dirty) this.flushNow();
    const switched = other;
    const first = this.opts === null;
    const editableChanged = this.opts?.editable !== opts.editable;
    this.opts = opts;
    if (first || editableChanged) this.renderReact(opts.editable, first ? opts.scene : this.applied);
    if (first) this.applied = opts.scene;
    await this.ready;
    if (first && this.api) this.appliedKey = key(this.api.getSceneElements());
    if (this.opts !== opts) return;
    if (opts.scene !== this.applied || switched) this.apply(opts.scene, switched);
    this.camera(opts);
    this.drawOutline();
  }

  private apply(scene: string, switched = false): void {
    const api = this.api;
    if (!api) return;
    let next = scene;
    // My changes not handed over yet stay over the incoming scene of the same board (per element).
    const merging = this.dirty && !switched;
    if (merging) next = mergeScenes(this.applied, scene, this.current());
    this.applied = scene;
    const parsed = parseScene(next);
    // Image files first, so their elements show.
    const files = Object.values(parsed.files ?? {});
    if (files.length) api.addFiles(files);
    api.updateScene({ elements: restoreElements(parsed.elements as any, null, { refreshDimensions: false, repairBindings: true }), captureUpdate: "NEVER" });
    // What's shown now, as Excalidraw has it (its normalising isn't a change of mine).
    this.appliedKey = merging ? key(parseScene(scene).elements) : key(api.getSceneElements());
  }

  /** The canvas now: its elements (in order) and its image files. */
  private current(): string {
    const api = this.api;
    if (!api) return this.applied;
    return canvasScene(this.applied, (api.getSceneElementsIncludingDeleted() as SketchElement[]).filter((e) => !e.isDeleted), (api.getFiles() ?? {}) as Record<string, unknown>);
  }

  private changed(elements: readonly SketchElement[], appState: any): void {
    this.drawOutline();
    const ids = Object.keys(appState?.selectedElementIds ?? {}).filter((id) => appState.selectedElementIds[id]);
    const sel = ids.sort().join(",");
    if (sel !== this.lastSel) {
      this.lastSel = sel;
      window.clearTimeout(this.selTimer);
      // Selecting to point (a chip), not the selection drawing leaves behind.
      this.selTimer = window.setTimeout(() => {
        if (this.dirty || performance.now() - this.lastFlush < 600) return;
        this.cb.onSelection(ids);
      }, 250);
    }
    if (!this.opts?.editable) return;
    if (key(elements) === this.appliedKey) return;
    // Not mine (no input lately): Excalidraw adjusting what it was given.
    if (performance.now() - this.lastInput > 3000) return;

    // Not mine while a pointer is still down (a shape being dragged out): the change ends with it.
    if (!this.dirty) {
      this.dirtyPath = this.opts.path;
      this.dirtyBoardId = this.opts.boardId;
      this.dirtyBase = this.applied;
    }
    this.dirty = true;
    // At most every 400 ms (Excalidraw reports changes all the time while I drag).
    if (!this.timer) this.timer = window.setTimeout(() => this.flush(), 400);
  }

  private flush(): void {
    this.timer = 0;
    if (!this.dirty || !this.api) return;
    const state = this.api.getAppState();
    if (state.newElement || state.editingTextElement || state.resizingElement || state.selectedLinearElement?.isDragging || this.pointerDown) {
      this.timer = window.setTimeout(() => this.flush(), 300);
      return;
    }
    const scene = this.current();
    this.dirty = false;
    this.lastFlush = performance.now();
    this.applied = scene;
    this.appliedKey = key(this.api.getSceneElements());
    this.cb.onLocalChange({ path: this.dirtyPath, ...(this.dirtyBoardId !== undefined ? { boardId: this.dirtyBoardId } : {}), scene, base: this.dirtyBase });
  }

  get pending(): boolean {
    return this.dirty;
  }

  /** My changes not handed over yet, now (a save before something else happens). */
  flushNow(): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    const down = this.pointerDown;
    this.pointerDown = false;
    this.flush();
    this.pointerDown = down;
  }

  private camera(opts: IslandOptions): void {
    const target = opts.follow;
    const k = JSON.stringify(target ?? null) + String(opts.fit);
    if (!target || (Array.isArray(target) && !target.length) || k === this.lastFollow || !this.api) {
      if (!target) this.lastFollow = "";
      return;
    }
    this.lastFollow = k;
    if (!Array.isArray(target)) {
      // A region: centred (and zoomed out to fit when it's bigger than the view).
      const s = this.api.getAppState();
      const zoom = Math.min(s.zoom.value, (s.width * 0.85) / target.width, (s.height * 0.85) / target.height);
      const z = Math.max(0.1, Math.min(zoom, 2));
      this.api.updateScene({ appState: { zoom: { value: z }, scrollX: s.width / (2 * z) - (target.x + target.width / 2), scrollY: s.height / (2 * z) - (target.y + target.height / 2) }, captureUpdate: "NEVER" });
      return;
    }
    const els = (this.api.getSceneElements() as SketchElement[]).filter((e) => target.includes(e.id));
    if (els.length) this.api.scrollToContent(els, opts.fit ? { fitToViewport: true, viewportZoomFactor: 0.7, animate: true, duration: 400 } : { fitToViewport: false, animate: true, duration: 300 });
  }

  private drawOutline(): void {
    const target = this.opts?.outline ?? null;
    const api = this.api;
    if (!target || (Array.isArray(target) && !target.length) || !api) {
      this.outlineEl.hidden = true;
      return;
    }
    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    if (Array.isArray(target)) {
      const els = (api.getSceneElements() as SketchElement[]).filter((e) => target.includes(e.id));
      if (!els.length) {
        this.outlineEl.hidden = true;
        return;
      }
      x1 = Math.min(...els.map((e) => Math.min(e.x, e.x + e.width)));
      y1 = Math.min(...els.map((e) => Math.min(e.y, e.y + e.height)));
      x2 = Math.max(...els.map((e) => Math.max(e.x, e.x + e.width)));
      y2 = Math.max(...els.map((e) => Math.max(e.y, e.y + e.height)));
    } else {
      x1 = target.x;
      y1 = target.y;
      x2 = target.x + target.width;
      y2 = target.y + target.height;
    }
    const state = api.getAppState();
    const a = sceneCoordsToViewportCoords({ sceneX: x1, sceneY: y1 }, state);
    const b = sceneCoordsToViewportCoords({ sceneX: x2, sceneY: y2 }, state);
    const box = this.host.getBoundingClientRect();
    const pad = 8;
    Object.assign(this.outlineEl.style, { left: `${a.x - box.left - pad}px`, top: `${a.y - box.top - pad}px`, width: `${b.x - a.x + pad * 2}px`, height: `${b.y - a.y + pad * 2}px` });
    this.outlineEl.hidden = false;
  }

  /** The elements on the canvas now (tests, chips). */
  elements(): SketchElement[] {
    return this.api ? (this.api.getSceneElements() as SketchElement[]).map((e) => ({ ...e })) : [];
  }

  /** The elements I selected. */
  selected(): SketchElement[] {
    if (!this.api) return [];
    const ids = this.api.getAppState().selectedElementIds ?? {};
    return (this.api.getSceneElements() as SketchElement[]).filter((e) => ids[e.id]);
  }

  /** Visible on screen: the viewport in scene coordinates. */
  viewport(): { x: number; y: number; width: number; height: number } | null {
    if (!this.api) return null;
    const s = this.api.getAppState();
    return { x: -s.scrollX, y: -s.scrollY, width: s.width / s.zoom.value, height: s.height / s.zoom.value };
  }

  unmount(): void {
    window.clearTimeout(this.timer);
    window.clearTimeout(this.selTimer);
    this.root.unmount();
    this.host.replaceChildren();
  }
}

/** A scene as a PNG (base64) or SVG markup. */
export async function renderScene(scene: string, kind: "png" | "svg"): Promise<string> {
  const s = parseScene(scene);
  const elements = restoreElements(s.elements as any, null, { refreshDimensions: false, repairBindings: true }).filter((e: any) => !e.isDeleted);
  const appState = { exportBackground: true, viewBackgroundColor: "#ffffff", exportWithDarkMode: false };
  if (kind === "svg") {
    const svg = await exportToSvg({ elements, appState, files: (s.files ?? {}) as any });
    return svg.outerHTML;
  }
  const blob = await exportToBlob({ elements, appState, files: (s.files ?? {}) as any, mimeType: "image/png" });
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Mermaid as Excalidraw elements (JSON), converted the way Excalidraw's own dialog does. */
export async function mermaidElements(source: string): Promise<string> {
  const { parseMermaidToExcalidraw } = await import("@excalidraw/mermaid-to-excalidraw");
  const { elements, files } = await parseMermaidToExcalidraw(source, { themeVariables: { fontSize: "16px" } } as any);
  const out = convertToExcalidrawElements(elements as any, { regenerateIds: true });
  return JSON.stringify({ elements: out, files: files ?? {} });
}
