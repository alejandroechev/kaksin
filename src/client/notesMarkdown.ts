/**
 * A Notes board's Markdown as HTML for its preview. Raw HTML is shown as text (never
 * run), links only go to http(s), mailto or an anchor, images only from data: URLs (no
 * request leaves the page); a ```mermaid block becomes a placeholder the preview renders
 * as a diagram. Pure (no DOM).
 */
import { Marked, type Tokens } from "marked";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeHref = (href: string) => /^(https?:|mailto:|#)/i.test(href.trim());

export function notesHtml(markdown: string): string {
  let mermaid = 0;
  const md = new Marked({
    gfm: true,
    breaks: false,
    renderer: {
      html({ text }: Tokens.HTML | Tokens.Tag) {
        return escapeHtml(text);
      },
      code({ text, lang }: Tokens.Code) {
        if ((lang ?? "").trim().toLowerCase() === "mermaid") return `<div class="mermaid-block" data-index="${mermaid++}"><pre class="mermaid-src">${escapeHtml(text)}</pre></div>\n`;
        return `<pre><code${lang ? ` class="language-${escapeHtml(lang.split(/\s/)[0]!)}"` : ""}>${escapeHtml(text)}</code></pre>\n`;
      },
      link(this: { parser: { parseInline(t: Tokens.Link["tokens"]): string } }, { href, title, tokens }: Tokens.Link) {
        const text = this.parser.parseInline(tokens);
        if (!safeHref(href)) return text;
        return `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ""} target="_blank" rel="noopener noreferrer">${text}</a>`;
      },
      image({ href, text }: Tokens.Image) {
        if (!/^data:image\//i.test(href.trim())) return `<span class="img-alt">[${escapeHtml(text || "image")}]</span>`;
        return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}">`;
      },
    },
  });
  return md.parse(markdown, { async: false }) as string;
}
