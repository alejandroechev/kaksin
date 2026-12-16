/**
 * The model's reasoning summary, narrated: each update yields the complete sentences not
 * said yet (markdown stripped; a heading or an unfinished streaming tail isn't one), at
 * most {@link MAX_PER_UPDATE} of them. Pure.
 */
import { splitSentences } from "./sentences";

export const MAX_PER_UPDATE = 2;

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export class ReasoningNarrator {
  private readonly said = new Set<string>();

  take(text: string): string[] {
    const plain = String(text ?? "")
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, "").replace(/\*\*|__|`/g, "").trim())
      // A heading ("Weighing options"): no sentence ending.
      .filter((l) => /[.!?…]["')\]]*$/.test(l) || /[.!?…]["')\]]*\s/.test(l))
      .join(" ");
    const out: string[] = [];
    for (const s of splitSentences(plain)) {
      if (!/[.!?…]["')\]]*$/.test(s)) continue;
      const key = normalize(s);
      if (this.said.has(key)) continue;
      if (out.length >= MAX_PER_UPDATE) break;
      this.said.add(key);
      out.push(s);
    }
    return out;
  }
}
