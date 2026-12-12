import { EditorState, StateEffect, StateField, Compartment, type Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, lineNumbers, highlightActiveLineGutter, drawSelection, type DecorationSet } from "@codemirror/view";
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import { minimalEdit } from "./minimalEdit";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";

export function languageFor(path: string): Extension {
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
  path: string | null = null;
  obscuredBottom = 0;
  onSelect: ((sel: EditorSelection) => void) | undefined;

  constructor(parent: HTMLElement) {
    this.view = new EditorView({
      parent,
      state: EditorState.create({ doc: "", extensions: this.extensions([]) }),
    });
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
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.lineWrapping,
      this.lang.of(lang),
      agentMarks,
      typingLine,
      EditorView.scrollMargins.of(() => ({ bottom: this.obscuredBottom })),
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

  get text(): string {
    return this.view.state.doc.toString();
  }

  /** Shows `content` (LF) for `path`: a new state for another file, else a minimal edit; then the marks. */
  render(path: string | null, content: string, caret: number | null, highlight: { from: number; to: number } | null): void {
    if (path !== this.path) {
      this.path = path;
      this.view.setState(EditorState.create({ doc: content, extensions: this.extensions(path ? languageFor(path) : []) }));
    } else {
      const edit = minimalEdit(this.text, content);
      if (edit) this.view.dispatch({ changes: { from: edit.start, to: edit.end, insert: edit.text } });
    }
    const len = this.view.state.doc.length;
    const marks = this.view.state.field(agentMarks);
    const c = caret === null ? null : Math.min(caret, len);
    const h = highlight ? { from: Math.min(highlight.from, len), to: Math.min(highlight.to, len) } : null;
    if (marks.caret === c && marks.highlight?.from === h?.from && marks.highlight?.to === h?.to) return;
    const effects: StateEffect<unknown>[] = [setCaret.of(c), setHighlight.of(h)];
    if (h) effects.push(EditorView.scrollIntoView(h.from, { y: "center" }));
    else if (c !== null) effects.push(EditorView.scrollIntoView(c, { y: "nearest", yMargin: 24 }));
    this.view.dispatch({ effects });
  }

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
