/** Voice choice and speech rate for the driver's text-to-speech. */
import { MAX_VOICE_SPEED } from "../shared/protocol";

export const MIN_RATE = 0.7;
export const MAX_RATE = 1.6;
export const DEFAULT_RATE = 1;

/** The utterance rate the voice stays intelligible within, whatever the player's speed. */
const MIN_UTTERANCE_RATE = 0.5;
const MAX_UTTERANCE_RATE = 2.2;

type VoiceLike = Pick<SpeechSynthesisVoice, "name" | "lang"> & { voiceURI?: string };

/** macOS ships joke voices (Bad News, Zarvox, …); they make a poor pair. */
const NOVELTY = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Wobble|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Zarvox)$/i;

export function filterEnglishVoices<V extends VoiceLike>(voices: readonly V[]): V[] {
  return voices.filter((v) => /^en/i.test(v.lang ?? "") && !NOVELTY.test(v.name));
}

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_RATE;
  return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
}

export type VoiceQuality = "premium" | "enhanced" | "standard";

/** macOS's downloadable high-quality voices: "Ava (Premium)", or com.apple.voice.premium.… / .enhanced.… */
export function voiceQuality(v: VoiceLike): VoiceQuality {
  const text = `${v.name} ${v.voiceURI ?? ""}`;
  if (/\(premium\)|\.premium\./i.test(text)) return "premium";
  if (/\(enhanced\)|\.enhanced\./i.test(text)) return "enhanced";
  return "standard";
}

const RANK: Record<VoiceQuality, number> = { premium: 0, enhanced: 1, standard: 2 };

/** Premium first, then Enhanced, then the others; by name within each. */
export function sortVoices<V extends VoiceLike>(voices: readonly V[]): V[] {
  return [...voices].sort((a, b) => RANK[voiceQuality(a)] - RANK[voiceQuality(b)] || a.name.localeCompare(b.name));
}

/** "Ava · Premium (en-US)". */
export function voiceLabel(v: VoiceLike): string {
  const q = voiceQuality(v);
  const name = v.name.replace(/\s*\((premium|enhanced)\)\s*/i, " ").trim();
  return `${name}${q === "standard" ? "" : ` · ${q === "premium" ? "Premium" : "Enhanced"}`} (${v.lang})`;
}

/** A remembered voice (its voiceURI, or its name). */
export function findVoice<V extends VoiceLike>(voices: readonly V[], key: string | null | undefined): V | undefined {
  if (!key) return undefined;
  return voices.find((v) => v.voiceURI === key) ?? voices.find((v) => v.name === key);
}

/** Preferred English voices, best first (after any Premium / Enhanced one). */
const PREFERRED = ["Samantha", "Daniel", "Google US English", "Karen", "Alex", "Microsoft Aria", "Microsoft Guy"];

export function pickDefaultVoice<V extends VoiceLike>(voices: readonly V[]): V | undefined {
  const english = voices.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  const best = sortVoices(english)[0];
  if (best && voiceQuality(best) !== "standard") return best;
  for (const name of PREFERRED) {
    const v = voices.find((x) => x.name.includes(name));
    if (v) return v;
  }
  return english[0] ?? voices[0];
}

/** The utterance rate at a player speed: the chosen rate scaled up to 1.5× (and clamped); null above that (subtitles only). */
export function voiceRate(base: number, speed: number): number | null {
  if (speed > MAX_VOICE_SPEED) return null;
  return Math.min(MAX_UTTERANCE_RATE, Math.max(MIN_UTTERANCE_RATE, Math.round(base * speed * 100) / 100));
}
