/** Voice choice and speech rate for the driver's text-to-speech. */

export const MIN_RATE = 0.7;
export const MAX_RATE = 1.6;
export const DEFAULT_RATE = 1;

/** macOS ships joke voices (Bad News, Zarvox, …); they make a poor pair. */
const NOVELTY = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Wobble|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Zarvox)$/i;

export function filterEnglishVoices<V extends Pick<SpeechSynthesisVoice, "name" | "lang">>(voices: readonly V[]): V[] {
  return voices.filter((v) => /^en/i.test(v.lang ?? "") && !NOVELTY.test(v.name));
}

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_RATE;
  return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
}

/** Preferred English voices, best first. */
const PREFERRED = ["Samantha", "Daniel", "Google US English", "Karen", "Alex", "Microsoft Aria", "Microsoft Guy"];

export function pickDefaultVoice<V extends Pick<SpeechSynthesisVoice, "name" | "lang">>(voices: readonly V[]): V | undefined {
  for (const name of PREFERRED) {
    const v = voices.find((x) => x.name.includes(name));
    if (v) return v;
  }
  return voices.find((v) => v.lang?.toLowerCase().startsWith("en")) ?? voices[0];
}
