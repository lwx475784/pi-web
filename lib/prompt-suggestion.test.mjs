import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Input Prediction's pure display policy for the suggestion chips (ADR 0010):
// the rule for when the chips show under the transcript. The model's output is
// parsed server-side (parseSuggestionTexts, tested against lib/assist.test.mjs)
// and the hold-to-send gesture lives in components/PredictionChips.tsx.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { shouldShowPredictionChips } = await jiti.import("./prompt-suggestion.ts");

test("the chips show only for an enabled, idle session with real suggestions", () => {
  const base = { texts: ["the first chip", "the second chip", "the third chip"], turnRunning: false, requestEnabled: true };
  assert.equal(shouldShowPredictionChips(base), true);
  // Fewer than three candidates is still a valid prediction.
  assert.equal(shouldShowPredictionChips({ ...base, texts: ["only one"] }), true);
  // A running turn waits for its own finished turn.
  assert.equal(shouldShowPredictionChips({ ...base, turnRunning: true }), false);
  // The switch off, no model or no session identity hides them.
  assert.equal(shouldShowPredictionChips({ ...base, requestEnabled: false }), false);
  // No suggestions at all: nothing to show.
  assert.equal(shouldShowPredictionChips({ ...base, texts: [] }), false);
  // Whitespace the model breached the protocol with is no chip.
  assert.equal(shouldShowPredictionChips({ ...base, texts: ["   "] }), false);
  // Whitespace among real candidates does not hide the real ones.
  assert.equal(shouldShowPredictionChips({ ...base, texts: ["  ", "a real one"] }), true);
});