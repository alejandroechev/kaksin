import { describe, expect, it } from "vitest";
import { clampRate, filterEnglishVoices, pickDefaultVoice, MAX_RATE, MIN_RATE, voiceQuality, sortVoices, voiceLabel, voiceRate, findVoice } from "../src/client/voices";

const v = (name: string, lang = "en-US", voiceURI = name) => ({ name, lang, voiceURI, localService: true }) as SpeechSynthesisVoice;

describe("voices", () => {
  it("lists English voices without the novelty ones", () => {
    const list = [v("Samantha"), v("Bad News"), v("Zarvox"), v("Whisper"), v("Thomas", "fr-FR"), v("Daniel", "en-GB"), v("Good News")];
    expect(filterEnglishVoices(list).map((x) => x.name)).toEqual(["Samantha", "Daniel"]);
  });

  it("clamps the speech rate to 0.7–1.6", () => {
    expect([MIN_RATE, MAX_RATE]).toEqual([0.7, 1.6]);
    expect(clampRate(0.2)).toBe(0.7);
    expect(clampRate(3)).toBe(1.6);
    expect(clampRate(1.2)).toBe(1.2);
    expect(clampRate(Number.NaN)).toBe(1);
  });

  it("picks a pleasant default voice, a Premium or Enhanced one first", () => {
    expect(pickDefaultVoice([v("Fred"), v("Daniel", "en-GB"), v("Samantha")])?.name).toBe("Samantha");
    expect(pickDefaultVoice([v("Fred")])?.name).toBe("Fred");
    expect(pickDefaultVoice([])).toBeUndefined();
    expect(pickDefaultVoice([v("Samantha"), v("Zoe (Enhanced)"), v("Ava (Premium)")])?.name).toBe("Ava (Premium)");
  });
});

describe("voice quality", () => {
  it("recognises Premium and Enhanced voices by name or voiceURI", () => {
    expect(voiceQuality(v("Ava (Premium)"))).toBe("premium");
    expect(voiceQuality(v("Zoe (Enhanced)"))).toBe("enhanced");
    expect(voiceQuality(v("Evan", "en-US", "com.apple.voice.premium.en-US.Evan"))).toBe("premium");
    expect(voiceQuality(v("Nathan", "en-US", "com.apple.voice.enhanced.en-US.Nathan"))).toBe("enhanced");
    expect(voiceQuality(v("Samantha", "en-US", "com.apple.voice.compact.en-US.Samantha"))).toBe("standard");
  });

  it("sorts Premium → Enhanced → the others, by name within each", () => {
    const sorted = sortVoices([v("Samantha"), v("Zoe (Enhanced)"), v("Jamie (Premium)"), v("Daniel", "en-GB"), v("Ava (Premium)")]);
    expect(sorted.map((x) => x.name)).toEqual(["Ava (Premium)", "Jamie (Premium)", "Zoe (Enhanced)", "Daniel", "Samantha"]);
  });

  it("labels a voice with its quality and language, without repeating the quality", () => {
    expect(voiceLabel(v("Ava (Premium)"))).toBe("Ava · Premium (en-US)");
    expect(voiceLabel(v("Nathan", "en-US", "com.apple.voice.enhanced.en-US.Nathan"))).toBe("Nathan · Enhanced (en-US)");
    expect(voiceLabel(v("Samantha"))).toBe("Samantha (en-US)");
  });

  it("finds a remembered voice by voiceURI, then by name", () => {
    const list = [v("Ava (Premium)", "en-US", "uri-ava"), v("Samantha")];
    expect(findVoice(list, "uri-ava")?.name).toBe("Ava (Premium)");
    expect(findVoice(list, "Samantha")?.name).toBe("Samantha");
    expect(findVoice(list, "gone")).toBeUndefined();
    expect(findVoice(list, null)).toBeUndefined();
  });
});

describe("voice rate and the player's speed", () => {
  it("the voice speaks only at 1× (at the chosen rate, clamped); every other speed is subtitles only", () => {
    expect(voiceRate(1, 1)).toBe(1);
    expect(voiceRate(1.2, 1)).toBe(1.2);
    expect(voiceRate(9, 1)).toBe(2.2);
    for (const speed of [0.5, 0.75, 1.25, 1.5, 2, 16]) expect(voiceRate(1, speed)).toBeNull();
  });
});
