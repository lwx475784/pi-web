import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// The chip's Haptic Charge-and-Release gesture (hooks/useChipHoldGesture.ts):
// when the charge starts, when the threshold jump and the send share an instant,
// what a tap answers with, what a cancelled hold answers with, and that a
// platform without vibration degrades silently while the gesture still works.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useChipHoldGesture } = await jiti.import("./useChipHoldGesture.ts");
const {
  CHIP_FILL_CONFIRM_PATTERN,
  CHIP_RELEASE_CONFIRM_PATTERN,
  chipChargePattern,
} = await jiti.import("../lib/chip-haptics.ts");

const HOLD_MS = 600;

/** Records every navigator.vibrate call; `supported` decides whether one exists. */
function withVibration(supported, body) {
  const saved = globalThis.navigator;
  const calls = [];
  try {
    Object.defineProperty(globalThis, "navigator", {
      value: supported ? { vibrate: (pattern) => { calls.push(pattern); return true; } } : {},
      configurable: true, writable: true,
    });
    return body(calls);
  } finally {
    Object.defineProperty(globalThis, "navigator", { value: saved, configurable: true, writable: true });
  }
}

function renderGesture(overrides = {}) {
  const sent = [];
  const filled = [];
  const options = {
    holdMs: HOLD_MS,
    text: "a suggestion",
    onSend: (text) => sent.push(text),
    onFill: (text) => filled.push(text),
    ...overrides,
  };
  const hook = renderHook(useChipHoldGesture, options);
  return { hook, sent, filled, options };
}

const press = (hook) => hook.result.handlers.onPointerDown({ preventDefault() {} });
const release = (hook) => hook.result.handlers.onPointerUp();
const leave = (hook) => hook.result.handlers.onPointerLeave();

test("pressing starts the charge train; the jump and the send share the threshold", async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  await withVibration(true, async (calls) => {
    const { hook, sent } = renderGesture();
    press(hook);
    hook.flush();
    assert.equal(hook.result.holding, true);
    assert.deepEqual(calls[0], chipChargePattern(HOLD_MS), "the charge starts with the press");

    mock.timers.tick(HOLD_MS - 1);
    hook.flush();
    assert.deepEqual(sent, [], "one millisecond short of the threshold: still holding");

    mock.timers.tick(1);
    hook.flush();
    assert.equal(hook.result.holding, false);
    assert.deepEqual(sent, ["a suggestion"], "the hold completion sends");
    assert.deepEqual(calls[1], CHIP_RELEASE_CONFIRM_PATTERN, "the release-confirm answers the send");
  });
  mock.timers.reset();
});

test("a release before the threshold was a tap: it fills and confirms, never sends", async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  await withVibration(true, async (calls) => {
    const { hook, sent, filled } = renderGesture();
    press(hook);
    hook.flush();
    mock.timers.tick(300);
    release(hook);
    hook.flush();
    assert.equal(hook.result.holding, false);
    assert.deepEqual(filled, ["a suggestion"]);
    assert.deepEqual(sent, []);
    assert.deepEqual(calls[1], CHIP_FILL_CONFIRM_PATTERN, "the fill confirms with the light pulse");
    assert.ok(!calls.includes(CHIP_RELEASE_CONFIRM_PATTERN), "a tap never sends, so never its pulse");
  });
  mock.timers.reset();
});

test("a cancelled hold cuts the train and answers with no pulse at all", async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  await withVibration(true, async (calls) => {
    const { hook, sent, filled } = renderGesture();
    press(hook);
    hook.flush();
    mock.timers.tick(200);
    leave(hook);
    hook.flush();
    assert.equal(hook.result.holding, false);
    assert.deepEqual(sent, []);
    assert.deepEqual(filled, [], "a drag-off is not a tap: it neither sends nor fills");
    assert.deepEqual(calls[1], 0, "the train is cut short, silently");
    mock.timers.tick(HOLD_MS);
    hook.flush();
    assert.deepEqual(sent, [], "the cancelled hold never fires late");
  });
  mock.timers.reset();
});

test("keyboard Enter and Space fill with the tap's confirm, like the tap", async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  await withVibration(true, async (calls) => {
    const { hook, filled } = renderGesture();
    hook.result.handlers.onKeyDown({ key: "Enter", preventDefault() {} });
    hook.flush();
    assert.deepEqual(filled, ["a suggestion"]);
    assert.deepEqual(calls, [CHIP_FILL_CONFIRM_PATTERN]);
  });
  mock.timers.reset();
});

test("a platform without vibration degrades silently: the gesture still sends and fills", async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  await withVibration(false, async () => {
    const { hook, sent } = renderGesture();
    press(hook);
    hook.flush();
    mock.timers.tick(HOLD_MS);
    hook.flush();
    assert.deepEqual(sent, ["a suggestion"], "the hold sends with no vibration available");

    const second = renderGesture();
    press(second.hook);
    hook.flush();
    mock.timers.tick(200);
    release(second.hook);
    hook.flush();
    assert.deepEqual(second.filled, ["a suggestion"], "the tap fills with no vibration available");
  });
  mock.timers.reset();
});