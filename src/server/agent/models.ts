import type { ModelInfo } from "../../shared/protocol";

/** The model a new pairing uses unless the navigator picks another. */
export const PREFERRED_MODEL = "claude-opus-5.5";

/** The preferred model if the account has it, else the account's first model (else `fallback`). */
export function pickDefaultModel(models: readonly ModelInfo[], fallback = PREFERRED_MODEL): string {
  if (models.some((m) => m.id === PREFERRED_MODEL)) return PREFERRED_MODEL;
  return models[0]?.id ?? fallback;
}
