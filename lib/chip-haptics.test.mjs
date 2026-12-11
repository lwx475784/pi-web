import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Haptic Charge-and-Release's pure half (lib/chip-haptics.ts): the charge
// train's intensity mapping, the confirm patterns, and the silent degradation
// when the platform has no vibration. The gesture's timing and branches are
// hooks/useChipHoldGesture.test.mjs.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  CHIP_CHARGE_THRESHOLD_TICK_MS,
  CHIP_FILL_CONFIRM_PATTERN,
  CHIP_RELEASE_CONFIRM_PATTERN,
  chipChargePattern,
  chipHapticsSupported,
  stopChipHaptics,
  vibrateChipHaptics,
} = await jiti.import("./chip-haptics.ts");

test("the charge train ramps smoothly: gaps shrink, ticks grow, no step backwards", () => {
  const pattern = chipChargePattern(600);
  // Pairs of (tick, gap) up to the final threshold tick.
  const train = pattern.slice(0, -1);
  assert.ok(train.length >= 8, "the hold carries several ticks, not one step");
  const ticks = [];
  const gaps = [];
  for (let index = 0; index < train.length; index += 2) {
    ticks.push(train[index]);
    gaps.push(train[index + 1]);
  }
  for (let index = 1; index < ticks.length; index++) {
    assert.ok(ticks[index] >= ticks[index - 1], "tick length never drops mid-ramp");
    assert.ok(gaps[index] <= gaps[index - 1], "gap never grows mid-ramp");
  }
  // Perceived intensity climbs: the last gap is well under the first.
  assert.ok(gaps.at(-1) < gaps[0] / 2, "the ramp ends denser than it starts");
  assert.ok(ticks.at(-1) > ticks[0], "the ramp ends in longer ticks");
});

test("the threshold jump is the last tick and lands at the hold's completion", () => {
  const holdMs = 600;
  const pattern = chipChargePattern(holdMs);
  const last = pattern.at(-1);
  assert.equal(last, CHIP_CHARGE_THRESHOLD_TICK_MS);
  // The threshold tick is longer than any ramp tick: the perceptible jump.
  const rampTicks = pattern.slice(0, -1).filter((_, index) => index % 2 === 0);
  assert.ok(last > Math.max(...rampTicks), "the jump tick over-lengths the ramp");
  // The train plus the jump fills the hold: the send and the jump share an instant.
  const total = pattern.reduce((sum, ms) => sum + ms, 0);
  assert.ok(total <= holdMs + 96, `the pattern ends at the threshold (${total}ms vs ${holdMs}ms)`);
  assert.ok(total >= holdMs - 40, "the train does not stop far short of the threshold");
});

test("an empty or tiny hold produces no train beyond the jump", () => {
  assert.deepEqual(chipChargePattern(0), []);
  const tiny = chipChargePattern(CHIP_CHARGE_THRESHOLD_TICK_MS);
  assert.deepEqual(tiny, [CHIP_CHARGE_THRESHOLD_TICK_MS]);
});

test("the confirm pulses are distinct: the send's double tick out-strengths the tap's single", () => {
  assert.equal(CHIP_RELEASE_CONFIRM_PATTERN.length, 3, "the send confirms with a double tick");
  assert.equal(CHIP_FILL_CONFIRM_PATTERN.length, 1, "the fill confirms with a single tick");
  assert.ok(CHIP_RELEASE_CONFIRM_PATTERN[0] > CHIP_FILL_CONFIRM_PATTERN[0]);
});

test("vibration degrades silently where the platform has none", () => {
  const saved = globalThis.navigator;
  try {
    // No navigator.vibrate at all (iOS Safari, desktop browsers).
    Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true, writable: true });
    assert.equal(chipHapticsSupported(), false);
    assert.equal(vibrateChipHaptics(CHIP_RELEASE_CONFIRM_PATTERN), false);
    stopChipHaptics(); // must not throw
  } finally {
    Object.defineProperty(globalThis, "navigator", { value: saved, configurable: true, writable: true });
  }
});

test("where vibration exists, the patterns run and a stop cuts them", () => {
  const calls = [];
  const saved = globalThis.navigator;
  try {
    Object.defineProperty(globalThis, "navigator", {
      value: { vibrate: (pattern) => { calls.push(pattern); return true; } },
      configurable: true, writable: true,
    });
    assert.equal(chipHapticsSupported(), true);
    assert.equal(vibrateChipHaptics(chipChargePattern(600)), true);
    assert.equal(vibrateChipHaptics(CHIP_RELEASE_CONFIRM_PATTERN), true);
    stopChipHaptics();
    assert.deepEqual(calls, [chipChargePattern(600), CHIP_RELEASE_CONFIRM_PATTERN, 0]);
    assert.equal(vibrateChipHaptics([]), false, "an empty pattern runs nothing");
  } finally {
    Object.defineProperty(globalThis, "navigator", { value: saved, configurable: true, writable: true });
  }
});