/**
 * A Notes board's live preview: its Markdown rendered (see notesMarkdown.ts), each
 * ```mermaid block drawn as a diagram. Mermaid is loaded only when a block shows up, and
 * a diagram is drawn again only when its source changes (typing elsewhere keeps it).
 */
import { notesHtml } from "./notesMarkdown";

type MermaidApi = { initialize(o: Record<string, unknown>): void; render(id: string, src: string): Promise<{ svg: string }> };

let mermaidLoad: Promise<MermaidApi> | undefined;
function loadMermaid(): Promise<MermaidApi> {
  mermaidLoad ??= import("mermaid").then((m) => {
    const api = (m as unknown as { default: MermaidApi }).default;
    api.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark", fontFamily: "inherit" });
    return api;
  });
  return mermaidLoad;
}

export class NotesPreview {
  private shown: string | null = null;
  private timer = 0;
  private pending: string | null = null;
  private seq = 0;
  /** Each diagram's last good drawing, by its source. */
  private readonly svgs = new Map<string, string>();

  constructor(private readonly el: HTMLElement) {}

  /** Shows `markdown` (at most every 120 ms while it changes). */
  show(markdown: string): void {
    if (markdown === this.shown || markdown === this.pending) return;
    this.pending = markdown;
    if (this.timer) return;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      const md = this.pending;
      this.pending = null;
      if (md !== null) this.render(md);
    }, this.shown === null ? 0 : 120);
  }

  /** Forget what's shown (another board, or none). */
  reset(): void {
    if (this.shown === null && this.pending === null) return;
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.pending = null;
    this.shown = null;
    this.el.replaceChildren();
  }

  private render(markdown: string): void {
    this.shown = markdown;
    this.el.innerHTML = notesHtml(markdown);
    const blocks = [...this.el.querySelectorAll<HTMLElement>(".mermaid-block")];
    if (blocks.length === 0) return;
    const gen = ++this.seq;
    for (const block of blocks) {
      const src = block.querySelector(".mermaid-src")?.textContent ?? "";
      const known = this.svgs.get(src);
      if (known) {
        block.innerHTML = known;
        block.dataset.rendered = "true";
      }
    }
    void loadMermaid().then(async (mermaid) => {
      for (const block of blocks) {
        if (gen !== this.seq || block.dataset.rendered === "true") continue;
        const src = block.querySelector(".mermaid-src")?.textContent ?? "";
        try {
          const { svg } = await mermaid.render(`kaksin-mermaid-${gen}-${block.dataset.index}`, src);
          if (gen !== this.seq) return;
          this.svgs.set(src, svg);
          block.innerHTML = svg;
          block.dataset.rendered = "true";
        } catch {
          // Not a valid diagram (yet: it may still be being typed): its source stays.
          block.dataset.rendered = "error";
          document.getElementById(`dkaksin-mermaid-${gen}-${block.dataset.index}`)?.remove();
        }
      }
    });
  }
}
