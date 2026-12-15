/**
 * The agent's changes in the editor (CodeMirror 6): green / amber gutter bars on added
 * and modified lines, a faint tint on them, a red marker where lines were removed (its
 * tooltip shows the removed text), and — as a toggle — an inline diff: the removed lines
 * as read-only blocks, struck through, between the current ones. Also the outlined
 * target of the next edit, and a brief flash on a line jumped to.
 */
import { RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, type DecorationSet } from "@codemirror/view";
import type { ChangeHunk } from "../shared/changes";

export type ChangeView = "marks" | "diff" | "off";

interface MarksState {
  hunks: readonly ChangeHunk[];
  view: ChangeView;
  /** 1-based lines outlined as the next edit's target. */
  target: { from: number; to: number } | null;
  flash: number | null;
  /** The line the driver is typing on (its gutter bar pulses until the edit saves). */
  typing: number | null;
}

export const setChangeMarks = StateEffect.define<{ hunks: readonly ChangeHunk[]; view: ChangeView }>();
export const setTargetLines = StateEffect.define<{ from: number; to: number } | null>();
export const setFlashLine = StateEffect.define<number | null>();
export const setTypingLine = StateEffect.define<number | null>();

class RemovedLines extends WidgetType {
  constructor(readonly lines: readonly string[]) {
    super();
  }
  override eq(other: RemovedLines): boolean {
    return other.lines.length === this.lines.length && other.lines.every((l, i) => l === this.lines[i]);
  }
  toDOM(): HTMLElement {
    const el = document.createElement("div");
    el.className = "pp-diff-del";
    el.setAttribute("aria-label", "Removed by the agent");
    for (const line of this.lines) {
      const row = document.createElement("div");
      row.className = "pp-diff-del-line";
      row.textContent = line || " ";
      el.append(row);
    }
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

class ChangeMarker extends GutterMarker {
  constructor(
    readonly kind: "add" | "mod" | "del" | "del-top" | "typing" | "nav",
    readonly removed: readonly string[],
  ) {
    super();
  }
  override eq(other: ChangeMarker): boolean {
    return other.kind === this.kind && other.removed.join("\n") === this.removed.join("\n");
  }
  override toDOM(): Node {
    const el = document.createElement("span");
    el.className = `pp-gutter-mark pp-gutter-${this.kind}`;
    if (this.kind === "nav") el.title = "Changed by you";
    else if (this.kind === "add" || this.kind === "mod") el.title = "Changed by the agent";
    if (this.kind === "del" || this.kind === "del-top") {
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `Show the ${this.removed.length} removed line${this.removed.length === 1 ? "" : "s"}`);
      const tip = document.createElement("span");
      tip.className = "pp-del-tip";
      tip.textContent = `Removed by the agent:\n${this.removed.join("\n")}`;
      el.append(tip);
    }
    return el;
  }
}

const lineStart = (state: EditorState, line: number) => state.doc.line(Math.max(1, Math.min(state.doc.lines, line))).from;

const marksField = StateField.define<MarksState>({
  create: () => ({ hunks: [], view: "marks", target: null, flash: null, typing: null }),
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) {
      if (e.is(setChangeMarks)) next = { ...next, hunks: e.value.hunks, view: e.value.view };
      if (e.is(setTargetLines)) next = { ...next, target: e.value };
      if (e.is(setFlashLine)) next = { ...next, flash: e.value };
      if (e.is(setTypingLine)) next = { ...next, typing: e.value };
    }
    return next;
  },
});

/** Decorations need the document: built in a separate field that reads the marks. */
const decoField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(_, tr) {
    return decorate(tr.state);
  },
  provide: (f) => EditorView.decorations.from(f),
});

function decorate(state: EditorState): DecorationSet {
  const m = state.field(marksField);
  const ranges: Array<Range<Decoration>> = [];
  const lines = state.doc.lines;
  if (m.view !== "off") {
    for (const h of m.hunks) {
      if (h.kind === "add" || h.kind === "mod") {
        for (let l = h.start; l <= Math.min(h.end, lines); l++) ranges.push(Decoration.line({ class: h.author === "navigator" ? "pp-chg-nav" : `pp-chg-${h.kind}` }).range(lineStart(state, l)));
      }
      if (m.view === "diff" && h.kind === "mod" && h.start <= lines) {
        ranges.push(Decoration.widget({ widget: new RemovedLines(h.removed), block: true, side: -1 }).range(lineStart(state, h.start)));
      }
      if (m.view === "diff" && h.kind === "del") {
        if (h.start <= 0) ranges.push(Decoration.widget({ widget: new RemovedLines(h.removed), block: true, side: -1 }).range(0));
        else ranges.push(Decoration.widget({ widget: new RemovedLines(h.removed), block: true, side: 1 }).range(state.doc.line(Math.min(h.start, lines)).to));
      }
    }
  }
  if (m.target) {
    const from = Math.max(1, Math.min(lines, m.target.from));
    const to = Math.max(from, Math.min(lines, m.target.to));
    for (let l = from; l <= to; l++) {
      const cls = ["pp-target", l === from ? "pp-target-first" : "", l === to ? "pp-target-last" : ""].filter(Boolean).join(" ");
      ranges.push(Decoration.line({ class: cls }).range(lineStart(state, l)));
    }
  }
  if (m.flash !== null && m.flash >= 1 && m.flash <= lines) ranges.push(Decoration.line({ class: "pp-flash" }).range(lineStart(state, m.flash)));
  return Decoration.set(ranges, true);
}

const changeGutter = gutter({
  class: "pp-change-gutter",
  markers: (view) => {
    const m = view.state.field(marksField);
    const builder = new RangeSetBuilder<GutterMarker>();
    if (m.view === "off") return builder.finish();
    const lines = view.state.doc.lines;
    const at = new Map<number, ChangeMarker>();
    for (const h of m.hunks) {
      if (h.kind === "del") {
        const line = h.start <= 0 ? 1 : Math.min(h.start, lines);
        // In the inline diff the removed lines show themselves; the marker stays for hovering.
        if (!at.has(line) || at.get(line)!.kind !== "del") at.set(line, new ChangeMarker(h.start <= 0 ? "del-top" : "del", h.removed));
      } else {
        for (let l = h.start; l <= Math.min(h.end, lines); l++) if (!at.has(l)) at.set(l, new ChangeMarker(h.author === "navigator" ? "nav" : h.kind, h.removed));
      }
    }
    // The line being typed: a stronger, pulsing bar (a deletion marker there stays).
    if (m.typing !== null && m.typing >= 1 && m.typing <= lines && at.get(m.typing)?.kind !== "del") at.set(m.typing, new ChangeMarker("typing", []));
    for (const line of [...at.keys()].sort((a, b) => a - b)) builder.add(lineStart(view.state, line), lineStart(view.state, line), at.get(line)!);
    return builder.finish();
  },
});

export function changeMarks(): Extension {
  return [marksField, decoField, changeGutter];
}

/** The outlined target lines (for jumping back to the driver). */
export function targetLines(state: EditorState): { from: number; to: number } | null {
  return state.field(marksField, false)?.target ?? null;
}
