import assert from "node:assert/strict";
import test from "node:test";

import {
  getWorkProcessRendering,
  parseWorkProcessLevel,
  WORK_PROCESS_LEVEL_DEFAULT,
} from "./work-process-level.ts";

test("the work process level defaults to Standard, and only the three levels parse", () => {
  assert.equal(WORK_PROCESS_LEVEL_DEFAULT, "standard");
  assert.equal(parseWorkProcessLevel(null), "standard");
  assert.equal(parseWorkProcessLevel("bogus"), "standard");
  assert.equal(parseWorkProcessLevel("simple"), "simple");
  assert.equal(parseWorkProcessLevel("standard"), "standard");
  assert.equal(parseWorkProcessLevel("detailed"), "detailed");
});

test("Simple hides a turn's process rows entirely", () => {
  assert.deepEqual(getWorkProcessRendering("simple"), {
    showProcessRows: false,
    foldProcessRows: true,
    hideThinking: false,
    expandFailedToolCalls: false,
  });
});

test("Standard folds the process rows and hides their thinking, keeping failed calls folded too", () => {
  assert.deepEqual(getWorkProcessRendering("standard"), {
    showProcessRows: true,
    foldProcessRows: true,
    hideThinking: true,
    expandFailedToolCalls: false,
  });
});

test("Detailed shows every process row unfolded, with failed tool cards open by default", () => {
  assert.deepEqual(getWorkProcessRendering("detailed"), {
    showProcessRows: true,
    foldProcessRows: false,
    hideThinking: false,
    expandFailedToolCalls: true,
  });
});
