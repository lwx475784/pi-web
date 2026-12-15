import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { writeClipboardImage } = await jiti.import("./copy-image.ts");

function withClipboard(write, run) {
  // Node's `navigator` is a getter-only global; redefine it for the test.
  const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const previousItem = Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem");
  Object.defineProperty(globalThis, "navigator", { value: { clipboard: { write } }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "ClipboardItem", {
    value: class ClipboardItem {
      constructor(items, onResolve) {
        this.items = items;
        this.onResolve = onResolve;
      }
    },
    configurable: true,
    writable: true,
  });
  return run().finally(() => {
    if (previousDescriptor) Object.defineProperty(globalThis, "navigator", previousDescriptor);
    else delete globalThis.navigator;
    if (previousItem) Object.defineProperty(globalThis, "ClipboardItem", previousItem);
    else delete globalThis.ClipboardItem;
  });
}

const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

test("writes the PNG through the clipboard with the callback-form ClipboardItem", async () => {
  const writes = [];
  await withClipboard((items) => { writes.push(items); return Promise.resolve(); }, () => writeClipboardImage(blob));
  assert.equal(writes.length, 1);
  const item = writes[0][0];
  assert.deepEqual(Object.keys(item.items), ["image/png"]);
  // The callback resolves the very blob the caller handed in.
  let resolved;
  item.onResolve("image/png", (promise) => { resolved = promise; });
  assert.equal(await resolved, blob);
});

test("rejects when the write rejects", async () => {
  await withClipboard(() => Promise.reject(new Error("refused")), () =>
    assert.rejects(() => writeClipboardImage(blob), /refused/));
});

test("rejects when the page has no clipboard write at all", async () => {
  await withClipboard(undefined, () =>
    assert.rejects(() => writeClipboardImage(blob), /cannot take an image/));
});