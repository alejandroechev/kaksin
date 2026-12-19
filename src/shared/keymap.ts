/**
 * The keyboard shortcuts: every action, its default key, matching on the physical key
 * (`KeyboardEvent.code`: Option changes `key` on macOS), rebinding (a combo already in
 * use unbinds the other action) and labels ("⌥F", "Alt+F"). The keymap is global: the
 * settings keep only the overrides ({action: combo | null}). Pure. The same keys as the
 * Workstreams tile (its shortcuts.ts): the player keys are Option+key, the rest
 * Shift+Option+letter (the app's own Option+letter keys keep working there).
 *
 * The defaults avoid Option+E / N / U / I / ` (accent dead keys), Option+1 (¡) and
 * Shift+Option+/ (¿) on a Spanish keyboard.
 */

export interface Combo {
  code: string;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
  ctrl?: boolean;
}

export type ActionGroup = "Player" | "Editor" | "Panes" | "Ask";

export interface ActionSpec {
  id: ActionId;
  label: string;
  group: ActionGroup;
  defaults: (mac: boolean) => Combo;
  /** Held down, it repeats (others are swallowed while held). */
  repeats?: boolean;
  /** A player action: while the navigator drives, the key is the editor's. */
  playback?: boolean;
}

const alt = (code: string) => () => ({ code, alt: true });
/** Shift+Option. */
const salt = (code: string) => () => ({ code, alt: true, shift: true });

export const ACTIONS = [
  { id: "playPause", label: "Play / pause", group: "Player", defaults: alt("Space"), playback: true },
  { id: "slower", label: "Slower", group: "Player", defaults: alt("Minus"), playback: true },
  { id: "faster", label: "Faster", group: "Player", defaults: alt("Equal"), playback: true },
  { id: "restartEdit", label: "Start of this edit (twice: the previous)", group: "Player", defaults: alt("ArrowLeft"), playback: true },
  { id: "nextEdit", label: "Next edit", group: "Player", defaults: alt("ArrowRight"), playback: true },
  { id: "live", label: "Go live", group: "Player", defaults: alt("KeyL"), playback: true },
  { id: "normalSpeed", label: "Back to 1×", group: "Player", defaults: alt("Digit0"), playback: true },
  { id: "mute", label: "Mute / unmute the voice", group: "Player", defaults: salt("KeyV") },
  { id: "wheel", label: "Take the wheel / take it now / hand back", group: "Editor", defaults: alt("KeyH") },
  { id: "openFile", label: "Open the file explorer", group: "Editor", defaults: (mac) => (mac ? { code: "KeyP", meta: true } : { code: "KeyP", ctrl: true }) },
  { id: "find", label: "Find in file", group: "Editor", defaults: (mac) => (mac ? { code: "KeyF", meta: true } : { code: "KeyF", ctrl: true }) },
  { id: "followFile", label: "Follow file", group: "Editor", defaults: salt("KeyF") },
  { id: "followScroll", label: "Follow scroll", group: "Editor", defaults: salt("KeyS") },
  { id: "marks", label: "Change marks: next view", group: "Editor", defaults: salt("KeyM") },
  { id: "baseline", label: "Changes since: next baseline", group: "Editor", defaults: salt("KeyB") },
  { id: "prevChange", label: "Previous change", group: "Editor", defaults: alt("ArrowUp"), repeats: true, playback: true },
  { id: "nextChange", label: "Next change", group: "Editor", defaults: alt("ArrowDown"), repeats: true, playback: true },
  { id: "focusEditor", label: "Focus the editor", group: "Editor", defaults: salt("KeyW") },
  { id: "paneChanges", label: "Changes pane", group: "Panes", defaults: salt("KeyD") },
  { id: "paneChat", label: "Chat pane", group: "Panes", defaults: salt("KeyT") },
  { id: "paneTools", label: "Tools pane", group: "Panes", defaults: salt("KeyR") },
  { id: "paneBoards", label: "Boards pane", group: "Panes", defaults: salt("KeyO") },
  { id: "paneSettings", label: "Settings pane", group: "Panes", defaults: alt("Comma") },
  { id: "paneShortcuts", label: "Shortcuts pane", group: "Panes", defaults: alt("Slash") },
  { id: "focusAsk", label: "Focus the ask box", group: "Ask", defaults: salt("KeyA") },
  { id: "removeChip", label: "Remove the last selection chip", group: "Ask", defaults: salt("KeyK") },
] as const satisfies ReadonlyArray<Omit<ActionSpec, "id"> & { id: string }>;

export type ActionId = (typeof ACTIONS)[number]["id"];
export type Overrides = Partial<Record<ActionId, Combo | null>>;
export type Keymap = Record<ActionId, Combo | null>;

const BY_ID = new Map<string, ActionSpec>(ACTIONS.map((a) => [a.id, a as unknown as ActionSpec]));

export function actionSpec(id: ActionId): ActionSpec {
  return BY_ID.get(id)!;
}

/** The keys in effect: the defaults, with the overrides on top. */
export function keymap(overrides: Overrides, mac: boolean): Keymap {
  const out = {} as Keymap;
  for (const a of ACTIONS) out[a.id] = a.id in overrides ? (overrides[a.id] ?? null) : a.defaults(mac);
  return out;
}

const sameCombo = (a: Combo | null | undefined, b: Combo | null | undefined) =>
  !!a && !!b && a.code === b.code && !!a.alt === !!b.alt && !!a.shift === !!b.shift && !!a.meta === !!b.meta && !!a.ctrl === !!b.ctrl;

const NUMPAD: Record<string, string> = { NumpadSubtract: "Minus", NumpadAdd: "Equal" };

export interface KeyLike {
  code: string;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  repeat: boolean;
}

/** The action a key press is bound to; "swallow": a held key that doesn't repeat; null: none. */
export function matchKey(e: KeyLike, map: Keymap): ActionId | "swallow" | null {
  const pressed: Combo = { code: NUMPAD[e.code] ?? e.code, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, ctrl: e.ctrlKey };
  for (const a of ACTIONS) {
    if (!sameCombo(map[a.id], pressed)) continue;
    if (e.repeat && !(a as unknown as ActionSpec).repeats) return "swallow";
    return a.id;
  }
  return null;
}

/** `id` gets `combo`; an action already using it is unbound. An override equal to the default is dropped. */
export function rebind(overrides: Overrides, id: ActionId, combo: Combo | null, mac: boolean): Overrides {
  const current = keymap(overrides, mac);
  const out: Overrides = { ...overrides };
  if (combo) {
    for (const a of ACTIONS) if (a.id !== id && sameCombo(current[a.id], combo)) out[a.id] = null;
  }
  const clean = combo ? cleanCombo(combo) : null;
  if (clean && sameCombo(clean, actionSpec(id).defaults(mac))) delete out[id];
  else out[id] = clean;
  // An unbound action whose default is free again (and not in use) keeps being unbound: the navigator chose that.
  return out;
}

function cleanCombo(c: Combo): Combo {
  const out: Combo = { code: c.code };
  if (c.alt) out.alt = true;
  if (c.shift) out.shift = true;
  if (c.meta) out.meta = true;
  if (c.ctrl) out.ctrl = true;
  return out;
}

/** A pressed combo, from a key event (null: only a modifier, or no modifier at all — a bare key would steal typing). */
export function comboFromEvent(e: KeyLike): Combo | null {
  if (/^(Alt|Shift|Meta|Control|OS|CapsLock|Fn)(Left|Right)?$/.test(e.code) || !e.code) return null;
  if (!e.altKey && !e.metaKey && !e.ctrlKey) return null;
  return cleanCombo({ code: NUMPAD[e.code] ?? e.code, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey, ctrl: e.ctrlKey });
}

const KEY_NAMES: Record<string, string> = {
  Space: "Space",
  Minus: "-",
  Equal: "=",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
  Enter: "Enter",
  Escape: "Esc",
  Backspace: "⌫",
  Tab: "Tab",
};

function keyName(code: string): string {
  if (KEY_NAMES[code]) return KEY_NAMES[code]!;
  const m = /^(?:Key|Digit|Numpad)(.+)$/.exec(code);
  return m ? m[1]! : code;
}

/** "⌥F", "⇧⌥F", "⌘P" on a Mac; "Alt+F", "Alt+Shift+F", "Ctrl+P" elsewhere; "—" for an unbound action (as the Workstreams tile). */
export function comboLabel(c: Combo | null | undefined, mac: boolean): string {
  if (!c) return "—";
  const k = keyName(c.code);
  if (mac) return `${c.ctrl ? "⌃" : ""}${c.shift ? "⇧" : ""}${c.alt ? "⌥" : ""}${c.meta ? "⌘" : ""}${k}`;
  return [c.ctrl && "Ctrl", c.meta && "Win", c.alt && "Alt", c.shift && "Shift", k].filter(Boolean).join("+");
}

/** Stored overrides, validated: known actions only, with a string `code` and boolean modifiers, or null (unbound). */
export function sanitizeOverrides(raw: unknown): Overrides {
  const out: Overrides = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!BY_ID.has(id)) continue;
    if (v === null) {
      out[id as ActionId] = null;
      continue;
    }
    if (!v || typeof v !== "object") continue;
    const c = v as Record<string, unknown>;
    if (typeof c.code !== "string" || !c.code || c.code.length > 40) continue;
    out[id as ActionId] = cleanCombo({ code: c.code, alt: c.alt === true, shift: c.shift === true, meta: c.meta === true, ctrl: c.ctrl === true });
  }
  return out;
}
