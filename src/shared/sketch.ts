/**
 * Sketch boards: an Excalidraw scene (the `.excalidraw` file format), as plain data.
 * Pure: parsing, serialising and merging scenes, building elements (primitives and the
 * wireframe kit), describing a scene as text, and diffing two scenes.
 */

/** An Excalidraw element, loosely typed: the fields Kaksin reads, plus whatever else Excalidraw keeps. */
export interface SketchElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  version?: number;
  groupIds?: string[];
  frameId?: string | null;
  containerId?: string | null;
  text?: string;
  originalText?: string;
  name?: string | null;
  boundElements?: Array<{ id: string; type: string }> | null;
  startBinding?: { elementId: string } | null;
  endBinding?: { elementId: string } | null;
  points?: number[][];
  strokeColor?: string;
  backgroundColor?: string;
  [key: string]: unknown;
}

export interface Scene {
  type: "excalidraw";
  version: number;
  source: string;
  elements: SketchElement[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

export function emptyScene(): Scene {
  return { type: "excalidraw", version: 2, source: "kaksin", elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} };
}

/** A board's content as a scene (an unreadable one is empty). */
export function parseScene(json: string | null | undefined): Scene {
  if (!json) return emptyScene();
  try {
    const v = JSON.parse(json) as Partial<Scene> & { elements?: unknown };
    if (!v || typeof v !== "object") return emptyScene();
    const elements = Array.isArray(v.elements) ? (v.elements.filter((e) => !!e && typeof e === "object" && typeof (e as SketchElement).id === "string") as SketchElement[]) : [];
    return {
      type: "excalidraw",
      version: typeof v.version === "number" ? v.version : 2,
      source: typeof v.source === "string" ? v.source : "kaksin",
      elements,
      appState: v.appState && typeof v.appState === "object" ? (v.appState as Record<string, unknown>) : { viewBackgroundColor: "#ffffff" },
      files: v.files && typeof v.files === "object" ? (v.files as Record<string, unknown>) : {},
    };
  } catch {
    return emptyScene();
  }
}

export function serializeScene(scene: Scene): string {
  return JSON.stringify({ type: "excalidraw", version: scene.version, source: scene.source, elements: scene.elements, appState: scene.appState, files: scene.files }, null, 2);
}

/** Only the elements that are there (Excalidraw keeps deleted ones, flagged). */
export function live(elements: readonly SketchElement[]): SketchElement[] {
  return elements.filter((e) => !e.isDeleted);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A save made from `base` onto a scene that changed meanwhile (`disk`): per element, the last
 * write wins — what this save changed (added, edited, removed since `base`) is applied over
 * `disk`; everything else stays as on disk.
 */
export function mergeScenes(base: string, disk: string, mine: string): string {
  const b = parseScene(base);
  const d = parseScene(disk);
  const m = parseScene(mine);
  const baseById = new Map(b.elements.map((e) => [e.id, e]));
  const mineIds = new Set(m.elements.map((e) => e.id));
  const out = d.elements.filter((e) => !(baseById.has(e.id) && !mineIds.has(e.id)));
  const index = new Map(out.map((e, i) => [e.id, i]));
  for (const e of m.elements) {
    const before = baseById.get(e.id);
    if (before && same(before, e)) continue;
    const at = index.get(e.id);
    if (at === undefined) {
      index.set(e.id, out.length);
      out.push(e);
    } else out[at] = e;
  }
  return serializeScene({ ...d, appState: m.appState, files: { ...d.files, ...m.files }, elements: out });
}
