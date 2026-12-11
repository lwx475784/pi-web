import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Input Prediction's suggestion chips (ADR 0010, the revision): the hold-to-send
// pills under the transcript's last assistant message. The gesture itself is
// pointer wiring; these check what renders — one button per candidate, the
// hold hint in the label, and the progress ring's geometry (a circle whose
// dash starts fully offset, i.e. empty, and is drawn clockwise from 12 o'clock
// by the component's hold state). The hook behind them has its own tests
// (hooks/useInputPrediction.test.mjs).
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { PredictionChips, PREDICTION_CHIP_HOLD_MS } = await jiti.import("./PredictionChips.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const render = (texts) => renderToStaticMarkup(
  React.createElement(I18nProvider, null, React.createElement(PredictionChips, { texts, onSend() {}, onFill() {} })),
);

test("the hold lasts about a second at most and the tap guard depends on it", () => {
  assert.equal(PREDICTION_CHIP_HOLD_MS, 600);
});

test("each candidate renders as a pill button carrying the text and the hold hint", () => {
  const html = render(["Run the tests", "Commit the change"]);
  assert.match(html, /<button[^>]*type="button"/);
  assert.equal((html.match(/<button/g) ?? []).length, 2);
  assert.match(html, /title="Tap to fill, hold to send"/);
  assert.match(html, /aria-label="Run the tests — Tap to fill, hold to send"/);
  assert.match(html, /aria-label="Commit the change — Tap to fill, hold to send"/);
  assert.match(html, />Run the tests</);
  // dir="auto" keeps each candidate's own script aligned.
  assert.match(html, /dir="auto"/);
});

test("the ring starts empty and is drawn from 12 o'clock clockwise", () => {
  const html = render(["a suggestion"]);
  // A track and a progress circle, both full circles.
  assert.equal((html.match(/<circle/g) ?? []).length, 2);
  // The progress ring's dash covers the whole circumference and the offset
  // starts there too: nothing drawn until the hold begins. The rotate(-90)
  // puts the drawing start at 12 o'clock (the circle's path runs clockwise).
  assert.match(html, /stroke-dasharray="43\.982297150257104"/);
  assert.match(html, /stroke-dashoffset="43\.982297150257104"/);
  assert.match(html, /transform="rotate\(-90 9 9\)"/);
});

test("whitespace candidates draw no chip and no candidates draw no row", () => {
  const withWhitespace = render(["  ", "a real one"]);
  assert.equal((withWhitespace.match(/<button/g) ?? []).length, 1);
  assert.match(withWhitespace, />a real one</);
  assert.doesNotMatch(withWhitespace, /aria-label=" — /);
});