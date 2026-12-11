/**
 * Input Prediction's pure display policy for the suggestion chips (ADR 0010):
 * the rule for when the chips show under the transcript. The model's output is
 * parsed server-side (parseSuggestionTexts() in lib/assist.ts) into at most
 * three clean sentences, so no per-chip cleaning lives here; the hold-to-send
 * gesture and its timing live in components/PredictionChips.tsx. React-free so
 * the rule has a regression seam.
 */

export interface PredictionChipsViewInput {
  /** The parsed suggestions; fewer than three (or none) show fewer (or no) chips. */
  texts: readonly string[];
  /** A turn is running: the chips wait for the next finished turn. */
  turnRunning: boolean;
  /** The switch, the target model and the session identity all resolve: anything missing hides them. */
  requestEnabled: boolean;
}

/**
 * Whether the chips show. Trim, not length: a suggestion that is whitespace
 * only (a protocol breach the server's parse let through) draws an empty chip.
 * The draft is not a condition: the chips sit under the transcript, away from
 * the composer, and typing must not make them flicker.
 */
export function shouldShowPredictionChips(input: PredictionChipsViewInput): boolean {
  return input.requestEnabled
    && !input.turnRunning
    && input.texts.some((text) => text.trim().length > 0);
}