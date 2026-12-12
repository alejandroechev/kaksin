import { describe, expect, it } from "vitest";
import { clampRate, filterEnglishVoices, pickDefaultVoice, MAX_RATE, MIN_RATE } from "../src/client/voices";

const v = (name: string, lang = "en-US") => ({ name, lang }) as SpeechSynthesisVoice;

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

  it("picks a pleasant default voice", () => {
    expect(pickDefaultVoice([v("Fred"), v("Daniel", "en-GB"), v("Samantha")])?.name).toBe("Samantha");
    expect(pickDefaultVoice([v("Fred")])?.name).toBe("Fred");
    expect(pickDefaultVoice([])).toBeUndefined();
  });
});
