import { describe, it, expect } from "vitest";
import { notesHtml } from "../src/client/notesMarkdown";

describe("notesHtml: a Notes board's preview", () => {
  it("renders Markdown (lists, headings, code)", () => {
    const html = notesHtml("# Plan\n\n- Login form\n- Validate email\n\n```js\nconst a = 1;\n```\n");
    expect(html).toContain("<h1>Plan</h1>");
    expect(html).toContain("<li>Login form</li>");
    expect(html).toContain("<code");
    expect(html).toContain("const a = 1;");
  });

  it("turns a mermaid block into a diagram placeholder carrying its source", () => {
    const html = notesHtml("Flow:\n\n```mermaid\nflowchart TD\n  A --> B\n```\n");
    expect(html).toMatch(/<div class="mermaid-block" data-index="0"><pre class="mermaid-src">flowchart TD\n {2}A --&gt; B<\/pre><\/div>/);
  });

  it("never lets raw HTML or script links through", () => {
    const html = notesHtml('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1)) [ok](https://example.com)\n\n![x](http://evil.test/x.png)');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain("evil.test/x.png\"");
  });
});
