/**
 * The settings, global for now: one record for every session and every tab — typing and
 * player speed, mute, pause between edits, narrate-first, and the page's preferences
 * (voice, speech rate, follow toggles, change marks, open pane, model). Kept in
 * `~/.pairspective/settings.json` (0600, written atomically). With no file yet, it starts
 * from the most recently used stored session's settings.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { applySettings, defaultSettings, type Settings } from "../shared/protocol";

/** Each session's own, not global: the player's speed. */
const NOT_GLOBAL = ["rate"] as const;
const globalOnly = (msg: Partial<Record<keyof Settings, unknown>>) => {
  const out = { ...msg };
  for (const k of NOT_GLOBAL) delete out[k];
  return out;
};

/** The defaults, without what's each session's own. */
function globalDefaults(): Settings {
  return globalOnly(defaultSettings() as Partial<Record<keyof Settings, unknown>>) as unknown as Settings;
}

export class GlobalSettings {
  /** The one settings object (rooms and the tool host read it live). */
  readonly settings: Settings = globalDefaults();
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();

  private constructor(
    private readonly file: string | undefined,
    private readonly debounceMs: number,
  ) {}

  /** In memory only (tests; no file). */
  static memory(): GlobalSettings {
    return new GlobalSettings(undefined, 0);
  }

  static async open(file: string, opts: { debounceMs?: number; seed?: () => Promise<Partial<Settings> | undefined> } = {}): Promise<GlobalSettings> {
    const g = new GlobalSettings(file, opts.debounceMs ?? 200);
    let saved: unknown;
    try {
      saved = JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
      saved = undefined;
    }
    if (saved && typeof saved === "object") applySettings(g.settings, globalOnly(saved as Record<string, unknown>));
    else {
      const seed = await opts.seed?.().catch(() => undefined);
      if (seed) {
        applySettings(g.settings, globalOnly(seed as Record<string, unknown>));
        g.schedule();
      }
    }
    return g;
  }

  /** Back to the defaults (the page's preferences forgotten). */
  reset(): void {
    for (const k of Object.keys(this.settings)) delete (this.settings as unknown as Record<string, unknown>)[k];
    Object.assign(this.settings, globalDefaults());
    this.schedule();
  }

  apply(msg: Partial<Record<keyof Settings, unknown>>): void {
    applySettings(this.settings, globalOnly(msg));
    this.schedule();
  }

  private schedule(): void {
    if (!this.file) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.debounceMs);
    this.timer.unref?.();
  }

  /** Writes now (atomically, 0600). */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const file = this.file;
    if (!file) return;
    const text = `${JSON.stringify(globalOnly(this.settings), null, 2)}\n`;
    this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, text, { mode: 0o600 });
      await fs.chmod(tmp, 0o600);
      await fs.rename(tmp, file);
    }).catch(() => undefined);
    await this.writing;
  }
}
