// "Copy as image": capture a rendered message with html-to-image and put the
// PNG on the clipboard. The capture library is loaded on demand — only a click
// on 「复制为图片」 pulls it in, never the transcript's first paint.

// The callback form lib.dom types as `(type, blob)`; at runtime the second
// argument is a function that resolves the item's blob (`(type, done) =>
// done(promise)`). Typed as it behaves, not as the lib claims.
type ClipboardItemResolver = (type: string, done: (blob: Promise<Blob>) => void) => void;
type ClipboardItemConstructor = {
  new (items: Record<string, Blob | Promise<Blob>>, onResolve?: ClipboardItemResolver): object;
};

/**
 * Put a PNG on the clipboard.
 *
 * `navigator.clipboard.write()` needs a secure context, and the promise form
 * of `ClipboardItem` (Safari 16.4+) is newer than this app's Safari 16.2
 * floor, so the write goes through the callback form every supported browser
 * has (Chrome 79+, Safari 13.1+, Firefox 127+). A page with neither refuses,
 * and the caller shows the failure instead of claiming a copy.
 */
export function writeClipboardImage(blob: Blob): Promise<void> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard?.write || typeof ClipboardItem === "undefined") {
    return Promise.reject(new Error("The clipboard cannot take an image here"));
  }
  const Ctor = ClipboardItem as unknown as ClipboardItemConstructor;
  const item = new Ctor({ "image/png": blob }, (_type, done) => done(Promise.resolve(blob)));
  return Promise.resolve(clipboard.write([item as ClipboardItem]));
}

/**
 * Capture `element` as a PNG blob.
 *
 * The clone gets padding and the panel background so the image does not sit
 * flush against its content edge, and it is inserted next to the original
 * (absolute, out of flow) so the stylesheet and CSS variables still resolve
 * for the capture. `excludeSelector` drops the chrome that belongs to the
 * live row, not to the message: its action buttons and the open menu.
 */
export async function captureElementAsPngBlob(element: HTMLElement, excludeSelector?: string): Promise<Blob> {
  const { toBlob } = await import("html-to-image");
  const clone = element.cloneNode(true) as HTMLElement;
  clone.style.padding = "16px";
  clone.style.background = getComputedStyle(document.documentElement).getPropertyValue("--bg-panel").trim() || "#fff";
  clone.style.position = "absolute";
  clone.style.left = "0";
  clone.style.top = "0";
  clone.style.zIndex = "-1";
  clone.style.width = `${element.getBoundingClientRect().width}px`;
  clone.style.pointerEvents = "none";
  if (excludeSelector) {
    for (const node of Array.from(clone.querySelectorAll(excludeSelector))) node.remove();
  }
  element.parentElement?.insertBefore(clone, element.nextSibling);
  try {
    // pixelRatio: the image is pasted into chats and documents at 2x at most;
    // more only inflates the clipboard payload.
    const blob = await toBlob(clone, { pixelRatio: Math.min(2, window.devicePixelRatio || 1) });
    if (!blob) throw new Error("The message could not be captured as an image");
    return blob;
  } finally {
    clone.remove();
  }
}