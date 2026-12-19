import { EditorState, StateEffect, StateField, Compartment, Prec, type Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, lineNumbers, highlightActiveLineGutter, drawSelection, type DecorationSet } from "@codemirror/view";
import { closeSearchPanel, openSearchPanel, search, searchPanelOpen } from "@codemirror/search";
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import { minimalEdit } from "./minimalEdit";
import { changeMarks, targetLines, setChangeMarks, setFlashLine, setTargetLines, setTypingLine, type ChangeView } from "./changeMarks";
import type { ChangeHunk } from "../shared/changes";
import { clearOfBand, scrollOnShow } from "./view";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";

export function languageFor(path: string): Extension {
  // A Notes board is Markdown.
  if (path.startsWith("board:")) return markdown();
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "js":
    case "mjs":
    case "cjs":
    case "jsx":
      return javascript({ jsx: ext === "jsx" });
    case "ts":
    case "mts":
    case "cts":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ typescript: true, jsx: true });
    case "py":
      return python();
    case "md":
    case "markdown":
      return markdown();
    case "json":
      return json();
    case "html":
    case "htm":
      return html();
    case "css":
      return css();
    default:
      return [];
  }
}

interface AgentMarks {
  caret: number | null;
  highlight: { from: number; to: number } | null;
}

const setCaret = StateEffect.define<number | null>();
const setHighlight = StateEffect.define<{ from: number; to: number } | null>();

class CaretWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "pp-agent-caret";
    el.setAttribute("aria-hidden", "true");
    return el;
  }
}

const agentMarks = StateField.define<AgentMarks>({
  create: () => ({ caret: null, highlight: null }),
  update(value, tr) {
    let { caret, highlight } = value;
    if (tr.docChanged) {
      if (caret !== null) caret = tr.changes.mapPos(caret, 1);
      if (highlight) highlight = { from: tr.changes.mapPos(highlight.from, 1), to: tr.changes.mapPos(highlight.to, -1) };
      if (highlight && highlight.to <= highlight.from) highlight = null;
    }
    for (const e of tr.effects) {
      if (e.is(setCaret)) caret = e.value;
      if (e.is(setHighlight)) highlight = e.value;
    }
    return { caret, highlight };
  },
  provide: (f) =>
    EditorView.decorations.from(f, (marks): DecorationSet => {
      const builder = new RangeSetBuilder<Decoration>();
      const ranges: Array<{ from: number; to: number; deco: Decoration }> = [];
      if (marks.highlight) ranges.push({ ...marks.highlight, deco: Decoration.mark({ class: "pp-replace" }) });
      if (marks.caret !== null) ranges.push({ from: marks.caret, to: marks.caret, deco: Decoration.widget({ widget: new CaretWidget(), side: 1 }) });
      ranges.sort((a, b) => a.from - b.from || a.to - b.to);
      for (const r of ranges) builder.add(r.from, r.to, r.deco);
      return builder.finish();
    }),
});

/** Line decoration for the line the agent is typing on. */
const typingLine = EditorView.decorations.compute([agentMarks], (state) => {
  const caret = state.field(agentMarks).caret;
  if (caret === null || caret > state.doc.length) return Decoration.none;
  const line = state.doc.lineAt(caret);
  return Decoration.set([Decoration.line({ class: "pp-typing-line" }).range(line.from)]);
});

/** A selection the navigator made, in the editor's (LF) offsets. */
export interface EditorSelection {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
}

/**
 * Read-only CodeMirror 6 view the driver types into. Content is applied as minimal
 * edits (so a selection survives the driver's typing); the document is kept in LF and
 * callers pass offsets already translated. The caret is kept clear of the bottom
 * `obscuredBottom` pixels the subtitles cover. Only selections the user makes are reported.
 */
export class CodeEditor {
  readonly view: EditorView;
  private lang = new Compartment();
  private editability = new Compartment();
  /** The navigator at the wheel may type here. */
  private editableOn = false;
  /** Our own updates (the driver's frames, a file switch): not the navigator's edits. */
  private applying = false;
  /** The navigator typed (at the wheel): the whole text, LF. */
  onUserEdit: ((text: string) => void) | undefined;
  path: string | null = null;
  obscuredBottom = 0;
  /** The card in the middle of the editor (px from the top of the editor's viewport): the typed line is kept clear of it. */
  obscuredBand: { top: number; bottom: number } | null = null;
  onSelect: ((sel: EditorSelection) => void) | undefined;
  /** The find bar closed (Esc, its ×). */
  onFindClosed: (() => void) | undefined;
  /** I scrolled the editor by hand (wheel, touch, the scrollbar, scrolling keys); never a programmatic scroll. */
  onUserScroll: (() => void) | undefined;
  /** Each file's last scroll position, restored when it comes back into view without following. */
  private readonly scrolls = new Map<string, number>();

  constructor(parent: HTMLElement) {
    this.view = new EditorView({
      parent,
      state: EditorState.create({ doc: "", extensions: this.extensions([]) }),
    });
    const scroller = this.view.scrollDOM;
    const user = () => this.onUserScroll?.();
    scroller.addEventListener("wheel", user, { passive: true });
    scroller.addEventListener("touchmove", user, { passive: true });
    // The scrollbar: a press on the scroller itself, not on its content.
    scroller.addEventListener("pointerdown", (e) => e.target === scroller && user());
    this.view.dom.addEventListener("keydown", (e) => ["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(e.key) && user());
    scroller.addEventListener("scroll", () => this.path && this.scrolls.set(this.path, scroller.scrollTop), { passive: true });
  }

  private extensions(lang: Extension): Extension[] {
    return [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      drawSelection(),
      bracketMatching(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      oneDark,
      this.editability.of(this.editabilityExt()),
      EditorView.lineWrapping,
      this.lang.of(lang),
      agentMarks,
      typingLine,
      changeMarks(),
      EditorView.scrollMargins.of(() => ({ bottom: this.obscuredBottom })),
      // Find in file: CodeMirror's search panel (it works read-only too); Esc closes it.
      search({ top: true }),
      Prec.highest(keymap.of([{ key: "Escape", scope: "editor search-panel", run: (v) => searchPanelOpen(v.state) && closeSearchPanel(v) }])),
      EditorView.updateListener.of((u) => {
        if (searchPanelOpen(u.startState) && !searchPanelOpen(u.state)) this.onFindClosed?.();
      }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !this.applying) this.onUserEdit?.(u.state.doc.toString());
      }),
      EditorView.updateListener.of((u) => {
        if (!u.selectionSet || !u.transactions.some((tr) => tr.isUserEvent("select"))) return;
        const r = u.state.selection.main;
        if (r.empty) return;
        const doc = u.state.doc;
        const startLine = doc.lineAt(r.from).number;
        const endAt = doc.lineAt(r.to);
        // A selection that stops at the start of a line doesn't include that line.
        const endLine = r.to === endAt.from && r.to > r.from ? Math.max(startLine, endAt.number - 1) : endAt.number;
        this.onSelect?.({ from: r.from, to: r.to, startLine, endLine });
      }),
    ];
  }

  private editabilityExt(): Extension {
    // Read-only, it can still take the focus (a keyboard shortcut moves there, to select with the keys).
    return [EditorState.readOnly.of(!this.editableOn), EditorView.editable.of(this.editableOn), EditorView.contentAttributes.of({ tabindex: "0" })];
  }

  /** The navigator takes (true) or hands back (false) the wheel: the editor becomes editable, or read-only again. */
  setEditable(on: boolean): void {
    if (on === this.editableOn) return;
    this.editableOn = on;
    this.view.dispatch({ effects: this.editability.reconfigure(this.editabilityExt()) });
    if (on) this.view.contentDOM.setAttribute("data-driving", "true");
    else this.view.contentDOM.removeAttribute("data-driving");
  }

  get editable(): boolean {
    return this.editableOn;
  }

  /** The selection (LF offsets). */
  selection(): { from: number; to: number } {
    const m = this.view.state.selection.main;
    return { from: m.from, to: m.to };
  }

  /** Puts the caret at `pos` (clamped). */
  placeCaret(pos: number): void {
    const at = Math.max(0, Math.min(this.view.state.doc.length, pos));
    this.view.dispatch({ selection: { anchor: at } });
  }

  /** Puts the caret in the editor (at the wheel). */
  focus(): void {
    this.view.focus();
  }

  /** Opens the find bar (or focuses it), with the selection as the query. */
  openFind(): void {
    openSearchPanel(this.view);
  }

  get findOpen(): boolean {
    return searchPanelOpen(this.view.state);
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  private marksKey = "";
  private targetKey = "";
  private flashTimer = 0;

  /** The agent's changes against the chosen baseline, as marks, an inline diff, or nothing; and the line being typed. */
  setChanges(hunks: readonly ChangeHunk[], view: ChangeView, typing: number | null = null): void {
    const line = view === "off" ? null : typing;
    const key = `${this.path}|${view}|${line}|${JSON.stringify(hunks)}`;
    if (key === this.marksKey) return;
    this.marksKey = key;
    this.view.dispatch({ effects: [setChangeMarks.of({ hunks, view }), setTypingLine.of(line)] });
  }

  /**
   * The next edit's target (offsets, LF), outlined; the editor glides to it (the
   * "camera"). Null clears the outline.
   */
  setTarget(range: { from: number; to: number } | null, autoScroll = true): void {
    const doc = this.view.state.doc;
    this.setTargetLines(range ? { from: doc.lineAt(Math.min(range.from, doc.length)).number, to: doc.lineAt(Math.min(Math.max(range.from, range.to - 1), doc.length)).number } : null, autoScroll);
  }

  /** Lines `from`–`to` (1-based, clamped) outlined, the editor gliding there; null clears the outline. */
  setTargetLines(range: { from: number; to: number } | null, autoScroll = true): void {
    const doc = this.view.state.doc;
    const lines = range ? { from: Math.max(1, Math.min(range.from, doc.lines)), to: Math.max(1, Math.min(range.to, doc.lines)) } : null;
    const key = lines ? `${this.path}:${lines.from}-${lines.to}` : "";
    if (key === this.targetKey) return;
    this.targetKey = key;
    this.view.dispatch({ effects: setTargetLines.of(lines) });
    if (lines && autoScroll) this.glideTo(lines.from, lines.to);
  }

  /** Scrolls smoothly so lines `from`–`to` sit in the middle of what the subtitles leave visible. */
  glideTo(from: number, to = from): void {
    const doc = this.view.state.doc;
    const a = this.view.lineBlockAt(doc.line(Math.max(1, Math.min(doc.lines, from))).from);
    const b = this.view.lineBlockAt(doc.line(Math.max(1, Math.min(doc.lines, to))).from);
    const scroller = this.view.scrollDOM;
    const visible = Math.max(40, scroller.clientHeight - this.obscuredBottom);
    const middle = (a.top + b.bottom) / 2;
    const top = Math.max(0, middle - visible / 2);
    if (Math.abs(scroller.scrollTop - top) < 4) return;
    if (typeof scroller.scrollTo === "function") scroller.scrollTo({ top, behavior: "smooth" });
    else scroller.scrollTop = top;
  }

  /** Follow scroll turned on: jump to the driver — its outlined target, else its caret. */
  revealDriver(): void {
    const target = targetLines(this.view.state);
    if (target) return this.glideTo(target.from, target.to);
    const caret = this.view.state.field(agentMarks).caret;
    if (caret !== null) this.view.dispatch({ effects: EditorView.scrollIntoView(Math.min(caret, this.view.state.doc.length), { y: "center" }) });
  }

  /** Jumps (smoothly) to a line and flashes it. */
  jumpToLine(line: number): void {
    this.glideTo(line);
    this.view.dispatch({ effects: setFlashLine.of(line) });
    window.clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => this.view.dispatch({ effects: setFlashLine.of(null) }), 900);
  }

  /** The 1-based line at the middle of the visible area (where next/previous change count from). */
  middleLine(): number {
    const lines = this.visibleLines();
    return Math.floor((lines.start + lines.end) / 2);
  }

  /** How many lines the document has. */
  get lineCount(): number {
    return this.view.state.doc.lines;
  }

  /** Shows `content` (LF) for `path`: a new state for another file, else a minimal edit; then the marks. */
  /**
   * Shows `content` (LF) for `path`: a new state for another file, else a minimal edit;
   * then the marks. Only with `autoScroll` does it scroll (to the caret or highlight); a
   * file coming into view otherwise keeps where I left it (or the top).
   */
  render(path: string | null, content: string, caret: number | null, highlight: { from: number; to: number } | null, autoScroll = true): void {
    if (path !== this.path) {
      this.path = path;
      this.marksKey = "";
      this.targetKey = "";
      this.applying = true;
      try {
        this.view.setState(EditorState.create({ doc: content, extensions: this.extensions(path ? languageFor(path) : []) }));
      } finally {
        this.applying = false;
      }
      const at = path ? scrollOnShow(path, this.scrolls, autoScroll) : 0;
      if (at !== "driver") {
        const scroller = this.view.scrollDOM;
        scroller.scrollTop = at;
        // Once laid out (a new state measures first).
        this.view.requestMeasure({ read: () => null, write: () => (scroller.scrollTop = at) });
      }
    } else {
      const edit = minimalEdit(this.text, content);
      if (edit) {
        this.applying = true;
        try {
          this.view.dispatch({ changes: { from: edit.start, to: edit.end, insert: edit.text } });
        } finally {
          this.applying = false;
        }
      }
    }
    const len = this.view.state.doc.length;
    const marks = this.view.state.field(agentMarks);
    const c = caret === null ? null : Math.min(caret, len);
    const h = highlight ? { from: Math.min(highlight.from, len), to: Math.min(highlight.to, len) } : null;
    const effects: StateEffect<unknown>[] = [];
    // The typed text maps the caret along with it, so "unchanged" marks can still mean a new place to scroll to.
    if (marks.caret !== c || marks.highlight?.from !== h?.from || marks.highlight?.to !== h?.to) effects.push(setCaret.of(c), setHighlight.of(h));
    const scrollTo = autoScroll ? (h ? `h${h.from}` : c !== null ? `c${c}` : null) : null;
    if (scrollTo !== null && scrollTo !== this.scrolledTo) {
      if (h) effects.push(EditorView.scrollIntoView(h.from, { y: "center" }));
      else effects.push(EditorView.scrollIntoView(c!, { y: "nearest", yMargin: 24 }));
    }
    const scrolled = scrollTo !== null && scrollTo !== this.scrolledTo;
    this.scrolledTo = scrollTo;
    if (effects.length) this.view.dispatch({ effects });
    // Following the caret: once scrolled to it, move it out from under the card in the middle.
    if (scrolled && !h && c !== null && this.obscuredBand) requestAnimationFrame(() => this.clearCaret());
  }

  /** Scrolls the driver's caret clear of {@link obscuredBand} (above or below the card, whichever is nearer). */
  private clearCaret(): void {
    const band = this.obscuredBand;
    if (!band) return;
    this.view.requestMeasure({
      key: "clear-caret",
      read: (v) => {
        const caret = v.state.field(agentMarks).caret;
        if (caret === null) return 0;
        const at = v.coordsAtPos(Math.min(caret, v.state.doc.length));
        if (!at) return 0;
        const box = v.scrollDOM.getBoundingClientRect();
        return clearOfBand({ top: at.top - box.top, bottom: at.bottom - box.top }, band, box.height - this.obscuredBottom);
      },
      write: (delta, v) => {
        if (delta) v.scrollDOM.scrollTop += delta;
      },
    });
  }

  /** Where the editor last scrolled to follow the driver (so it scrolls again only when that moves). */
  private scrolledTo: string | null = null;

  /** The 1-based lines visible above the subtitles. */
  visibleLines(): { start: number; end: number } {
    const scroller = this.view.scrollDOM.getBoundingClientRect();
    const top = scroller.top - this.view.documentTop;
    const bottom = Math.max(top, top + scroller.height - this.obscuredBottom - 1);
    const doc = this.view.state.doc;
    const start = doc.lineAt(this.view.lineBlockAtHeight(Math.max(0, top)).from).number;
    const end = doc.lineAt(this.view.lineBlockAtHeight(Math.max(0, bottom)).from).number;
    return { start, end: Math.max(start, end) };
  }
}
