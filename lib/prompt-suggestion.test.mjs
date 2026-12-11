import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Input Prediction's pure policy (ADR 0010, ticket #4): the model's completion
// cleaned into ghost text, and the rule for when the ghost shows. The accept
// and dismiss keys are arbitration against the composer's menus and are tested
// against composerKeyAction() in components/ChatInput.test.mjs.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { PROMPT_SUGGESTION_MAX_CHARS, normalizePromptSuggestion, shouldShowPromptSuggestion } = await jiti.import("./prompt-suggestion.ts");

test("normalize keeps the first line and drops numbering, list markers and wrapping quotes", () => {
  assert.equal(normalizePromptSuggestion("Run the tests and fix the failures"), "Run the tests and fix the failures");
  assert.equal(normalizePromptSuggestion('"Run the tests"'), "Run the tests");
  assert.equal(normalizePromptSuggestion("「跑一下测试」"), "跑一下测试");
  assert.equal(normalizePromptSuggestion("1. Run the tests"), "Run the tests");
  assert.equal(normalizePromptSuggestion("- 跑一下测试"), "跑一下测试");
  assert.equal(normalizePromptSuggestion("  \n First line\nsecond paragraph  "), "First line");
  assert.equal(normalizePromptSuggestion("First sentence! Second sentence here."), "First sentence!");
  assert.equal(normalizePromptSuggestion("第一句。第二句。"), "第一句。");
  // An ASCII period is not a sentence end here (PiDeck cuts at 。！？!? only):
  // "v1.2"-style text survives intact.
  assert.equal(normalizePromptSuggestion("Run v1.2 of the tests."), "Run v1.2 of the tests.");
  assert.equal(normalizePromptSuggestion("collapses   internal\nwhitespace"), "collapses internal");
});

test("normalize clips at the cap without cutting a surrogate pair", () => {
  const long = "x".repeat(PROMPT_SUGGESTION_MAX_CHARS + 50);
  assert.equal(normalizePromptSuggestion(long).length, PROMPT_SUGGESTION_MAX_CHARS);

  // The cap lands inside an emoji: the clip steps back so no lone surrogate renders.
  const emoji = "🙂"; // U+1F642, two UTF-16 units.
  const padded = "a".repeat(PROMPT_SUGGESTION_MAX_CHARS - 1) + emoji + "tail";
  const clipped = normalizePromptSuggestion(padded);
  assert.equal(clipped.length, PROMPT_SUGGESTION_MAX_CHARS - 1);
  assert.ok(!/[\uD800-\uDBFF]$/.test(clipped));

  // A whitespace-only completion is no suggestion at all.
  assert.equal(normalizePromptSuggestion("   \n  "), "");
  assert.equal(normalizePromptSuggestion(""), "");
});

test("the ghost shows only over an empty draft of a still session with a real suggestion", () => {
  const base = { text: "the next sentence", draftEmpty: true, turnRunning: false, requestEnabled: true };
  assert.equal(shouldShowPromptSuggestion(base), true);
  // Typing hides it (the text survives, so emptying the draft brings it back).
  assert.equal(shouldShowPromptSuggestion({ ...base, draftEmpty: false }), false);
  // A running turn waits for its own finished turn.
  assert.equal(shouldShowPromptSuggestion({ ...base, turnRunning: true }), false);
  // The switch off, no model or no session identity hides it.
  assert.equal(shouldShowPromptSuggestion({ ...base, requestEnabled: false }), false);
  // No text, or whitespace the model breached the protocol with: nothing to show.
  assert.equal(shouldShowPromptSuggestion({ ...base, text: "" }), false);
  assert.equal(shouldShowPromptSuggestion({ ...base, text: "   " }), false);
});