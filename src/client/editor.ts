import { EditorState, StateEffect, StateField, Compartment, type Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, lineNumbers, highlightActiveLineGutter, drawSelection, type DecorationSet } from "@codemirror/view";
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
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

/** Read-only CodeMirror 6 view the agent types into. */
export class CodeEditor {
  readonly view: EditorView;
  private lang = new Compartment();
  path: string | null = null;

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
    ];
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  /** Show `content` for `path`, resetting marks and language. */
  show(path: string, content: string, caret: number | null = null): void {
    this.path = path;
    this.view.setState(EditorState.create({ doc: content, extensions: this.extensions(languageFor(path)) }));
    if (caret !== null) this.view.dispatch({ effects: setCaret.of(Math.min(caret, content.length)) });
  }

  insert(at: number, text: string): void {
    const pos = Math.min(at, this.view.state.doc.length);
    this.view.dispatch({
      changes: { from: pos, insert: text },
      effects: [setCaret.of(pos + text.length), EditorView.scrollIntoView(pos + text.length, { y: "nearest", yMargin: 60 })],
    });
  }

  delete(from: number, to: number): void {
    const len = this.view.state.doc.length;
    const f = Math.min(from, len);
    const t = Math.min(to, len);
    this.view.dispatch({ changes: { from: f, to: t }, effects: [setCaret.of(f), EditorView.scrollIntoView(f, { y: "nearest", yMargin: 60 })] });
  }

  highlight(from: number, to: number): void {
    const len = this.view.state.doc.length;
    this.view.dispatch({
      effects: [setHighlight.of({ from: Math.min(from, len), to: Math.min(to, len) }), setCaret.of(Math.min(to, len)), EditorView.scrollIntoView(Math.min(from, len), { y: "center" })],
    });
  }

  clearMarks(): void {
    this.view.dispatch({ effects: [setHighlight.of(null), setCaret.of(null)] });
  }
}
