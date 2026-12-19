import { describe, it, expect } from "vitest";
import { emptyScene, labelOf, live, parseScene, serializeScene, shapeElement, boundText, textElement, upsert, boundsOf, overlaps, type Scene, type SketchElement } from "../src/shared/sketch";
import { applyStep, describeScene, planDraw, planElements, sceneChanges, type DrawPlan } from "../src/shared/sketchDraw";

/** The scene after every step, the labels typed in full. */
function drawAll(scene: Scene, plan: DrawPlan): SketchElement[] {
  let els = scene.elements;
  for (const s of plan.steps) {
    els = applyStep(els, s);
    if (s.label) els = els.map((e) => (e.id === s.label!.id ? { ...e, text: s.label!.text, originalText: s.label!.text } : e));
  }
  return els;
}

const ok = (p: DrawPlan | string): DrawPlan => {
  if (typeof p === "string") throw new Error(p);
  return p;
};

describe("planDraw: primitives", () => {
  it("draws shapes one at a time, each label typed after its shape, with stable ids from the labels", () => {
    const plan = ok(planDraw(emptyScene(), { elements: [{ type: "rectangle", label: "Login" }, { type: "ellipse", id: "home", label: "Home" }] }));
    const loginId = plan.created[0]!.id;
    expect(loginId).toMatch(/^login-[a-z0-9]{6}$/);
    expect(plan.steps.map((s) => [s.put.map((e) => `${e.type}:${e.id}`).join("+"), s.label?.text ?? ""])).toEqual([
      [`rectangle:${loginId}`, ""],
      [`text:${loginId}-label`, "Login"],
      ["ellipse:home", ""],
      ["text:home-label", "Home"],
    ]);
    const els = drawAll(emptyScene(), plan);
    const login = els.find((e) => e.id === loginId)!;
    expect(login.boundElements).toEqual([{ id: `${loginId}-label`, type: "text" }]);
    expect(labelOf(login, els)).toBe("Login");
    // The second shape goes below the first (no overlap).
    expect(els.find((e) => e.id === "home")!.y).toBeGreaterThan(login.y + login.height);
  });

  it("draws an arrow only after both of its ends, bound to them, its label typed after it", () => {
    const plan = ok(planDraw(emptyScene(), { elements: [{ type: "arrow", from: "a", to: "b", label: "next" }, { type: "rectangle", id: "a", label: "A" }, { type: "rectangle", id: "b", label: "B" }] }));
    const arrowAt = plan.steps.findIndex((s) => s.put.some((e) => e.type === "arrow"));
    const lastEnd = Math.max(...["a", "b"].map((id) => plan.steps.findIndex((s) => s.put.some((e) => e.id === id))));
    expect(arrowAt).toBeGreaterThan(lastEnd);
    const els = drawAll(emptyScene(), plan);
    const arrow = els.find((e) => e.type === "arrow")!;
    expect(arrow.startBinding?.elementId).toBe("a");
    expect(arrow.endBinding?.elementId).toBe("b");
    expect(els.find((e) => e.id === "a")!.boundElements).toContainEqual({ id: arrow.id, type: "arrow" });
    expect(plan.steps.at(-1)!.label?.text).toBe("next");
    expect(plan.created.at(-1)!.label).toBe("A → B (next)");
  });

  it("an arrow can name its ends by their labels, or join elements already on the board", () => {
    const scene = { ...emptyScene(), elements: drawAll(emptyScene(), ok(planDraw(emptyScene(), { elements: [{ type: "rectangle", id: "x", label: "Cart" }] }))) };
    const plan = ok(planDraw(scene, { elements: [{ type: "rectangle", label: "Pay" }, { type: "arrow", from: "cart", to: "Pay" }] }));
    expect(plan.created.at(-1)!.label).toBe("Cart → Pay");
  });

  it("refuses an arrow to nothing, a taken id, an unknown type", () => {
    expect(planDraw(emptyScene(), { elements: [{ type: "arrow", from: "nope", to: "x" }] })).toMatch(/^ERROR: the arrow's start "nope" isn't on the board/);
    const scene = { ...emptyScene(), elements: [shapeElement("rectangle", "a", 0, 0, 10, 10)] };
    expect(planDraw(scene, { elements: [{ type: "rectangle", id: "a" }] })).toMatch(/already on the board/);
    expect(planDraw(emptyScene(), { elements: [{ type: "blob" as never }] })).toMatch(/unknown element type/);
    expect(planDraw(emptyScene(), {})).toMatch(/give mermaid, elements or components/);
  });

  it("places new content below what's already there", () => {
    const scene = { ...emptyScene(), elements: [shapeElement("rectangle", "old", 0, 0, 100, 100)] };
    const els = drawAll(scene, ok(planDraw(scene, { elements: [{ type: "rectangle", label: "New" }] })));
    expect(els.find((e) => e.id.startsWith("new-"))!.y).toBeGreaterThanOrEqual(160);
  });
});

describe("planDraw: the wireframe kit", () => {
  it("a login form: each component ordinary shapes in its own group, labelled, none overlapping", () => {
    const plan = ok(
      planDraw(emptyScene(), {
        components: [
          { component: "navbar", label: "Acme", items: ["Docs", "Sign up"] },
          { component: "text_input", id: "email", label: "Email" },
          { component: "text_input", id: "password", label: "Password" },
          { component: "checkbox", label: "Remember me" },
          { component: "button", label: "Sign in" },
        ],
      }),
    );
    const els = drawAll(emptyScene(), plan);
    const texts = els.filter((e) => e.type === "text").map((e) => e.text);
    for (const l of ["Email", "Password", "Remember me", "Sign in"]) expect(texts).toContain(l);
    expect(new Set(els.map((e) => e.type))).toEqual(new Set(["rectangle", "text"]));
    const groups = new Map<string, SketchElement[]>();
    for (const e of els) {
      expect(e.groupIds).toHaveLength(1);
      groups.set(e.groupIds![0]!, [...(groups.get(e.groupIds![0]!) ?? []), e]);
    }
    expect(groups.size).toBe(5);
    const boxes = [...groups.values()].map((g) => boundsOf(g)!);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i]!, boxes[j]!)).toBe(false);
    expect(plan.created.map((c) => c.type)).toEqual(["navbar", "text_input", "text_input", "checkbox", "button"]);
    expect(plan.created[1]!.id).toBe("email");
  });

  it("every kit component expands", () => {
    const all = ["button", "text_input", "checkbox", "toggle", "select", "card", "list", "table", "navbar", "sidebar", "tabs", "modal", "image", "text_block"] as const;
    const plan = ok(planDraw(emptyScene(), { components: all.map((component) => ({ component, label: component, items: ["One", "Two"], rows: [["A", "B"], ["1", "2"]] })) }));
    expect(plan.created.map((c) => c.type)).toEqual([...all]);
    expect(planDraw(emptyScene(), { components: [{ component: "slider" as never }] })).toMatch(/unknown component/);
  });
});

describe("planElements (Mermaid converted by a page)", () => {
  it("draws the shapes first (labels typed), then the arrows, below what's there", () => {
    const a = shapeElement("rectangle", "m-a", 10, 10, 100, 50, { boundElements: [{ id: "m-at", type: "text" }] });
    const at = boundText(a, "m-at", "Start");
    const b = shapeElement("rectangle", "m-b", 10, 200, 100, 50);
    const arrow = { ...shapeElement("rectangle", "m-arrow", 60, 60, 0, 140), type: "arrow", points: [[0, 0], [0, 140]], startBinding: { elementId: "m-a" }, endBinding: { elementId: "m-b" } } as SketchElement;
    const scene = { ...emptyScene(), elements: [shapeElement("rectangle", "old", 0, 0, 50, 50)] };
    const plan = ok(planElements(scene, [arrow, at, a, b]));
    expect(plan.steps.map((s) => s.put[0]!.id)).toEqual(["m-a", "m-at", "m-b", "m-arrow"]);
    expect(plan.steps[1]!.label).toEqual({ id: "m-at", text: "Start" });
    expect(plan.steps[0]!.put[0]!.y).toBeGreaterThanOrEqual(110);
  });
});

describe("describeScene", () => {
  it("lists elements with ids, labels, positions and sizes, and the connections", () => {
    const plan = ok(planDraw(emptyScene(), { elements: [{ type: "rectangle", id: "a", label: "A", x: 0, y: 0, width: 100, height: 60 }, { type: "rectangle", id: "b", label: "B", x: 300, y: 0, width: 100, height: 60 }, { type: "arrow", id: "a1", from: "a", to: "b", label: "go" }] }));
    const text = describeScene("flow", { ...emptyScene(), elements: drawAll(emptyScene(), plan) });
    expect(text).toContain('- a: rectangle "A" at (0, 0) size 100×60');
    expect(text).toContain('- b: rectangle "B" at (300, 0) size 100×60');
    expect(text).toContain("- a1: A → B (go) — from a to b");
    expect(describeScene("x", emptyScene())).toBe('Sketch board "x" is empty.');
  });
});

describe("sceneChanges", () => {
  it("tells added, moved, removed and relabelled elements apart, by id", () => {
    const header = shapeElement("rectangle", "header", 0, 0, 300, 60, { boundElements: [{ id: "header-label", type: "text" }] });
    const before = { ...emptyScene(), elements: [header, boundText(header, "header-label", "Header"), shapeElement("rectangle", "gone", 0, 100, 50, 50), textElement("note", 0, 300, "Old")] };
    const search = shapeElement("rectangle", "search", 400, 0, 200, 40, { boundElements: [{ id: "search-label", type: "text" }] });
    const after = { ...emptyScene(), elements: [{ ...header, x: 50 }, boundText({ ...header, x: 50 }, "header-label", "Header"), search, boundText(search, "search-label", "Search"), textElement("note", 0, 300, "New")] };
    const c = sceneChanges(before, after);
    expect(c).toMatchObject({ added: 1, removed: 1 });
    expect(c.lines).toContain('added rectangle "Search" (search) at (400, 0) size 200×40');
    expect(c.lines).toContain("removed rectangle gone");
    expect(c.lines.some((l) => l.startsWith('rectangle "Header" (header): moved from (0, 0) to (50, 0)'))).toBe(true);
    expect(c.lines.some((l) => l.includes('text "Old" → "New"'))).toBe(true);
  });
});

describe("scene files", () => {
  it("round-trip as Excalidraw JSON; junk reads as empty", () => {
    const s = { ...emptyScene(), elements: upsert([], [shapeElement("rectangle", "a", 0, 0, 1, 1)]) };
    expect(parseScene(serializeScene(s)).elements[0]!.id).toBe("a");
    expect(JSON.parse(serializeScene(s)).type).toBe("excalidraw");
    expect(parseScene("not json").elements).toEqual([]);
  });
});

describe("planUpdate / planErase (by id)", () => {
  const seeded = () => {
    const plan = planDraw(emptyScene(), { elements: [{ type: "rectangle", id: "sidebar", label: "Sidebar", x: 0, y: 0, width: 300, height: 400 }, { type: "rectangle", id: "btn", label: "Old", x: 400, y: 0, width: 120, height: 40 }, { type: "rectangle", id: "third", x: 400, y: 100, width: 50, height: 50 }, { type: "arrow", id: "a1", from: "sidebar", to: "btn" }] });
    return { ...emptyScene(), elements: drawAll(emptyScene(), ok(plan)) };
  };

  it("resizes in a few frames (its label stays centred, its arrows follow), relabels by typing, restyles", async () => {
    const { planUpdate } = await import("../src/shared/sketchDraw");
    const scene = seeded();
    const plan = ok(planUpdate(scene, [{ id: "sidebar", width: 200 }, { id: "btn", label: "Save" }, { id: "third", background_color: "#ffc9c9" }]));
    expect(plan.steps.filter((s) => s.put.some((e) => e.id === "sidebar")).length).toBeGreaterThanOrEqual(3);
    const els = drawAll(scene, plan);
    const sidebar = els.find((e) => e.id === "sidebar")!;
    expect(sidebar.width).toBe(200);
    const label = els.find((e) => e.id === "sidebar-label")!;
    expect(label.x + label.width / 2).toBeCloseTo(100, -1);
    const arrow = els.find((e) => e.id === "a1")!;
    expect(arrow.x).toBeLessThanOrEqual(210);
    expect(labelOf(els.find((e) => e.id === "btn")!, els)).toBe("Save");
    expect(plan.steps.some((s) => s.label?.text === "Save")).toBe(true);
    expect(els.find((e) => e.id === "third")!.backgroundColor).toBe("#ffc9c9");
    expect(plan.created.map((c) => c.id)).toEqual(["sidebar", "btn", "third"]);
  });

  it("an unknown id changes nothing", async () => {
    const { planUpdate, planErase } = await import("../src/shared/sketchDraw");
    expect(planUpdate(seeded(), [{ id: "nope", width: 1 }, { id: "btn", label: "x" }])).toBe('ERROR: no element with id "nope" on the board (read_board lists the ids). Nothing was changed.');
    expect(planErase(seeded(), ["third", "ghost"])).toBe('ERROR: no element with id "ghost" on the board (read_board lists the ids). Nothing was changed.');
  });

  it("erases elements one at a time (with their labels; arrows to them come loose)", async () => {
    const { planErase } = await import("../src/shared/sketchDraw");
    const scene = seeded();
    const plan = ok(planErase(scene, ["btn"]));
    const els = drawAll(scene, plan);
    expect(live(els).map((e) => e.id).sort()).toEqual(["a1", "sidebar", "sidebar-label", "third"]);
    expect(els.find((e) => e.id === "a1")!.endBinding).toBeNull();
  });
});

describe("review r1 f2: ids never collide across sessions", () => {
  it("generated ids are globally unique: two sessions drawing the same thing on the same scene both keep their elements", async () => {
    const { mergeScenes } = await import("../src/shared/sketch");
    const a = drawAll(emptyScene(), ok(planDraw(emptyScene(), { elements: [{ type: "rectangle", label: "Login" }], components: [{ component: "button", label: "Go" }] })));
    const b = drawAll(emptyScene(), ok(planDraw(emptyScene(), { elements: [{ type: "rectangle", label: "Login" }], components: [{ component: "button", label: "Go" }] })));
    const ids = (els: SketchElement[]) => els.map((e) => e.id);
    expect(ids(a).filter((id) => ids(b).includes(id))).toEqual([]);
    expect(ids(a)[0]).toMatch(/^login-[a-z0-9]{6}$/);
    const base = serializeScene(emptyScene());
    const merged = parseScene(mergeScenes(base, serializeScene({ ...emptyScene(), elements: a }), serializeScene({ ...emptyScene(), elements: b })));
    expect(merged.elements.length).toBe(a.length + b.length);
  });

  it("an explicit id added by two sessions at once is a clash (no silent drop)", async () => {
    const { sceneClashes } = await import("../src/shared/sketch");
    const base = serializeScene(emptyScene());
    const disk = serializeScene({ ...emptyScene(), elements: [shapeElement("rectangle", "email", 0, 0, 10, 10)] });
    const mine = serializeScene({ ...emptyScene(), elements: [shapeElement("rectangle", "email", 50, 50, 20, 20)] });
    expect(sceneClashes(base, disk, mine)).toEqual(["email"]);
    expect(sceneClashes(base, disk, disk)).toEqual([]);
  });
});

describe("review r1 f4/f5: the canvas's changes and its files", () => {
  it("f4: every persistent property and the order count as a change; Excalidraw's bookkeeping doesn't", async () => {
    const { sceneSignature } = await import("../src/shared/sketch");
    const a = shapeElement("rectangle", "a", 0, 0, 10, 10);
    const b = shapeElement("rectangle", "b", 20, 0, 10, 10);
    const sig = sceneSignature([a, b]);
    for (const change of [{ angle: 0.5 }, { groupIds: ["g"] }, { frameId: "f" }, { opacity: 50 }, { strokeWidth: 4 }, { fontSize: 30 }, { startBinding: { elementId: "b" } }, { roughness: 2 }, { strokeStyle: "dashed" }, { link: "https://x" }])
      expect(sceneSignature([{ ...a, ...change }, b])).not.toBe(sig);
    expect(sceneSignature([b, a])).not.toBe(sig);
    expect(sceneSignature([{ ...a, version: 9, versionNonce: 3, updated: 123, seed: 7, index: "a0" }, b])).toBe(sig);
    const t = { ...textElement("t", 0, 0, "Hi"), containerId: "a" };
    expect(sceneSignature([a, t])).toBe(sceneSignature([a, { ...t, width: 99, height: 40, x: 3 }]));
    expect(sceneSignature([a, t])).not.toBe(sceneSignature([a, { ...t, text: "Ho" }]));
  });

  it("f5: the canvas's image files are kept in the scene", async () => {
    const { canvasScene } = await import("../src/shared/sketch");
    const img = { ...shapeElement("rectangle", "i", 0, 0, 10, 10), type: "image", fileId: "f1" };
    const files = { f1: { id: "f1", mimeType: "image/png", dataURL: "data:image/png;base64,AAAA", created: 1 } };
    const out = parseScene(canvasScene(serializeScene(emptyScene()), [img], files));
    expect(out.files).toEqual(files);
    expect(out.elements[0]!.id).toBe("i");
  });
});

describe("review r2: the merge", () => {
  const sc = (els: SketchElement[]) => serializeScene({ ...emptyScene(), elements: els });
  const ids = (json: string) => parseScene(json).elements.map((e) => e.id);
  const r = (id: string, extra: Partial<SketchElement> = {}) => shapeElement("rectangle", id, 0, 0, 10, 10, extra);

  it("f2: Excalidraw's normalising of an element I didn't touch never overwrites someone else's edit", async () => {
    const { mergeScenes } = await import("../src/shared/sketch");
    const box = r("box", { boundElements: null });
    const label = { ...textElement("box-label", 0, 0, "Old"), containerId: "box" };
    const base = sc([box, label]);
    // The agent relabels and moves it meanwhile.
    const disk = sc([{ ...box, x: 300, version: 2 }, { ...label, text: "New", originalText: "New", version: 2 }]);
    // My canvas has them as Excalidraw normalised them (untouched by me), plus my own new element.
    const mine = sc([{ ...box, boundElements: [], index: "a0", version: 1, versionNonce: 99, updated: 5, frameId: null, link: null, customData: undefined } as SketchElement, { ...label, width: 77, height: 30, x: 4, y: 9, index: "a1", baseline: 18 } as SketchElement, r("mine", { y: 100 })]);
    const out = parseScene(mergeScenes(base, disk, mine)).elements;
    expect(out.find((e) => e.id === "box")!.x).toBe(300);
    expect(out.find((e) => e.id === "box-label")!.text).toBe("New");
    expect(out.some((e) => e.id === "mine")).toBe(true);
  });

  it("f7: my reordering survives a concurrent save, and their additions stay", async () => {
    const { mergeScenes } = await import("../src/shared/sketch");
    const A = r("A");
    const B = r("B");
    const C = r("C");
    expect(ids(mergeScenes(sc([A, B]), sc([A, B, C]), sc([B, A])))).toEqual(["B", "A", "C"]);
    // Not reordered by me: their order wins (they moved C to the back).
    expect(ids(mergeScenes(sc([A, B, C]), sc([C, A, B]), sc([A, B, C, r("D")])))).toEqual(["C", "A", "B", "D"]);
    // Their addition stays above what it was above on disk (A and B).
    expect(ids(mergeScenes(sc([A, B, C]), sc([A, B, r("X"), C]), sc([C, B, A])))).toEqual(["C", "B", "A", "X"]);
  });

  it("f3: only the image files the scene's images use are kept", async () => {
    const { canvasScene } = await import("../src/shared/sketch");
    const img = { ...r("i"), type: "image", fileId: "f1" };
    const files = { f1: { id: "f1", dataURL: "data:a" }, f2: { id: "f2", dataURL: "data:b" } };
    expect(Object.keys(parseScene(canvasScene(serializeScene(emptyScene()), [img], files)).files)).toEqual(["f1"]);
    expect(parseScene(canvasScene(serializeScene(emptyScene()), [r("x")], files)).files).toEqual({});
  });
});

describe("review r3: the merge", () => {
  const sc = (els: SketchElement[], files: Record<string, unknown> = {}) => serializeScene({ ...emptyScene(), elements: els, files });
  const ids = (json: string) => parseScene(json).elements.map((e) => e.id);
  const r = (id: string, extra: Partial<SketchElement> = {}) => shapeElement("rectangle", id, 0, 0, 10, 10, extra);

  it("f7: a new element keeps its stacking position relative to the elements around it", async () => {
    const { mergeScenes } = await import("../src/shared/sketch");
    const A = r("A");
    const B = r("B");
    // I drew X and sent it to the back while they moved A.
    expect(ids(mergeScenes(sc([A, B]), sc([{ ...A, x: 50 }, B]), sc([r("X"), A, B])))).toEqual(["X", "A", "B"]);
    // Between A and B.
    expect(ids(mergeScenes(sc([A, B]), sc([{ ...A, x: 50 }, B]), sc([A, r("X"), B])))).toEqual(["A", "X", "B"]);
    // Two new ones at the back, in my order.
    expect(ids(mergeScenes(sc([A, B]), sc([A, B, r("C")]), sc([r("X"), r("Y"), A, B])))).toEqual(["X", "Y", "A", "B", "C"]);
    // On top: still on top (their concurrent addition below it as before).
    expect(ids(mergeScenes(sc([A, B]), sc([A, B, r("C")]), sc([A, B, r("X")])))).toEqual(["A", "B", "C", "X"]);
  });

  it("f8: resizing fixed-width text is a change; an auto-sized text's measured width is not", async () => {
    const { sameElement } = await import("../src/shared/sketch");
    const fixed = { ...textElement("t", 0, 0, "Hello"), autoResize: false };
    expect(sameElement(fixed, { ...fixed, width: fixed.width + 80 })).toBe(false);
    const auto = textElement("u", 0, 0, "Hello");
    expect(sameElement(auto, { ...auto, width: auto.width + 3 })).toBe(true);
  });

  it("f9: a merge keeps only the image files the merged scene uses", async () => {
    const { mergeScenes } = await import("../src/shared/sketch");
    const img = (id: string, fileId: string) => ({ ...r(id), type: "image", fileId }) as SketchElement;
    const base = sc([img("i1", "f1")], { f1: { id: "f1" } });
    // They replaced the image with another; I removed mine meanwhile... and added a new one.
    const disk = sc([img("i2", "f2")], { f2: { id: "f2" }, stale: { id: "stale" } });
    const mine = sc([img("i3", "f3")], { f1: { id: "f1" }, f3: { id: "f3" } });
    expect(Object.keys(parseScene(mergeScenes(base, disk, mine)).files).sort()).toEqual(["f2", "f3"]);
  });
});
