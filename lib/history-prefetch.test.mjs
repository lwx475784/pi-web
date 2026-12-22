import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  HISTORY_BATCH_BASE,
  HISTORY_BATCH_FAST,
  HISTORY_BATCH_SLOW,
  HistoryVelocityTracker,
  historyBatchForVelocity,
  historyVelocityFromSamples,
  isHistorySpeedAtLeastMid,
  prefetchLeadPx,
} = await jiti.import("./history-prefetch.ts");

test("batch grows with upward speed, per surface", () => {
  assert.equal(historyBatchForVelocity("chat", 0), HISTORY_BATCH_SLOW);
  assert.equal(historyBatchForVelocity("chat", 399), HISTORY_BATCH_SLOW);
  assert.equal(historyBatchForVelocity("chat", 400), HISTORY_BATCH_BASE);
  assert.equal(historyBatchForVelocity("chat", 1199), HISTORY_BATCH_BASE);
  assert.equal(historyBatchForVelocity("chat", 1200), HISTORY_BATCH_FAST);
  // The rail's scale is pointer pixels, so its bounds sit lower.
  assert.equal(historyBatchForVelocity("rail", 299), HISTORY_BATCH_SLOW);
  assert.equal(historyBatchForVelocity("rail", 300), HISTORY_BATCH_BASE);
  assert.equal(historyBatchForVelocity("rail", 900), HISTORY_BATCH_FAST);
  assert.equal(historyBatchForVelocity("mobile", 1200), HISTORY_BATCH_FAST);
});

test("mid-pace is the prefetch and chaining bound", () => {
  assert.equal(isHistorySpeedAtLeastMid("chat", 399), false);
  assert.equal(isHistorySpeedAtLeastMid("chat", 400), true);
  assert.equal(isHistorySpeedAtLeastMid("rail", 299), false);
  assert.equal(isHistorySpeedAtLeastMid("rail", 300), true);
  assert.equal(isHistorySpeedAtLeastMid("mobile", 400), true);
});

test("velocity is upward-positive from the oldest sample in the window", () => {
  const samples = [
    { time: 1000, position: 1000 },
    { time: 1060, position: 700 },
  ];
  assert.equal(historyVelocityFromSamples(samples, 1060), 5000);
  // Downward movement is negative.
  assert.equal(historyVelocityFromSamples([
    { time: 1000, position: 700 },
    { time: 1060, position: 1000 },
  ], 1060), -5000);
  // One sample, or a sample older than the window, says nothing.
  assert.equal(historyVelocityFromSamples([samples[0]], 1000), 0);
  assert.equal(historyVelocityFromSamples(samples, 2000), 0);
});

test("the tracker forgets stale movement so a held finger decays", () => {
  const tracker = new HistoryVelocityTracker();
  assert.equal(tracker.push("chat", 1000, 1000), 0);
  assert.equal(tracker.push("chat", 880, 1060), 2000);
  assert.equal(tracker.speed("chat", 2000), 0);
  tracker.reset();
  assert.equal(tracker.speed("chat", 1060), 0);
});

test("prefetch lead is per surface, the rail's from its node gap", () => {
  assert.equal(prefetchLeadPx("chat"), 600);
  assert.equal(prefetchLeadPx("mobile"), 400);
  assert.equal(prefetchLeadPx("rail", 48), 96);
  assert.equal(prefetchLeadPx("rail"), 0);
});
