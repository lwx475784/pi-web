import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  ENHANCE_CONTEXT_CLIENT_MAX_MESSAGES,
  applyAssistTextToTextarea,
  assistTransportError,
  cancelAssistRun,
  collectEnhanceContext,
  initialEnhanceRunState,
  readAssistEventStream,
  reduceEnhanceRunState,
} = await jiti.import("./assist-client.ts");

// ---------------------------------------------------------------------------
// The context snapshot builder
// ---------------------------------------------------------------------------

test("the context snapshot keeps recent user and assistant body text, oldest first", () => {
  const messages = [
    { role: "user", content: "first draft" },
    { role: "assistant", content: [{ type: "text", text: "an answer" }, { type: "text", text: "with two blocks" }] },
    { role: "toolResult", content: [{ type: "text", text: "a tool result" }] },
    { role: "custom", content: "an extension message" },
    { role: "bashExecution", content: "shell output" },
    { role: "user", content: [{ type: "image", mimeType: "image/png" }] },
    { role: "assistant", content: [{ type: "thinking", thinking: "reasoning" }] },
    { role: "user", content: "  second draft  " },
  ];
  assert.deepEqual(collectEnhanceContext(messages), [
    { role: "user", text: "first draft" },
    { role: "assistant", text: "an answer\nwith two blocks" },
    { role: "user", text: "second draft" },
  ]);
});

test("the context snapshot pre-trims to the newest user and assistant messages it sends", () => {
  // Tool results and custom messages must not crowd the snapshot out: the
  // client filters to user/assistant body text FIRST, then keeps the newest 12.
  const messages = [];
  for (let index = 0; index < ENHANCE_CONTEXT_CLIENT_MAX_MESSAGES + 5; index++) {
    messages.push({ role: "user", content: `message ${index}` });
    messages.push({ role: "toolResult", content: `tool result ${index}` });
  }
  const snapshot = collectEnhanceContext(messages);
  assert.equal(snapshot.length, ENHANCE_CONTEXT_CLIENT_MAX_MESSAGES);
  assert.equal(snapshot[0].text, "message 5");
  assert.equal(snapshot.at(-1).text, `message ${ENHANCE_CONTEXT_CLIENT_MAX_MESSAGES + 4}`);
  assert.ok(snapshot.every((message) => message.role === "user"));
});

test("the context snapshot is empty without messages, or without body text", () => {
  assert.deepEqual(collectEnhanceContext(null), []);
  assert.deepEqual(collectEnhanceContext(undefined), []);
  assert.deepEqual(collectEnhanceContext([]), []);
  assert.deepEqual(collectEnhanceContext([{ role: "user", content: "   " }, { role: "assistant", content: [] }]), []);
});

// ---------------------------------------------------------------------------
// The run state machine
// ---------------------------------------------------------------------------

const started = { runId: "r1", phase: "started" };
const delta = (text) => ({ runId: "r1", phase: "delta", text });
const done = (text) => ({ runId: "r1", phase: "done", text });
const failed = (errorKind) => ({ runId: "r1", phase: "error", errorKind, message: "boom" });

test("a run moves starting to streaming with a character count, then done resets it", () => {
  let state = initialEnhanceRunState();
  state = reduceEnhanceRunState(state, { type: "begin" });
  assert.deepEqual(state, { phase: "starting", chars: 0, error: null });

  state = reduceEnhanceRunState(state, { type: "assistEvent", event: started });
  assert.deepEqual(state, { phase: "starting", chars: 0, error: null });

  state = reduceEnhanceRunState(state, { type: "assistEvent", event: delta("Hello") });
  assert.deepEqual(state, { phase: "streaming", chars: 5, error: null });

  state = reduceEnhanceRunState(state, { type: "assistEvent", event: delta(" world") });
  assert.deepEqual(state, { phase: "streaming", chars: 11, error: null });

  state = reduceEnhanceRunState(state, { type: "assistEvent", event: done("Hello world") });
  assert.deepEqual(state, initialEnhanceRunState());
});

test("an error parks its classified kind until it clears, and begin starts a fresh run", () => {
  let state = initialEnhanceRunState();
  state = reduceEnhanceRunState(state, { type: "begin" });
  state = reduceEnhanceRunState(state, { type: "assistEvent", event: delta("par") });
  state = reduceEnhanceRunState(state, { type: "assistEvent", event: failed("timeout") });
  assert.deepEqual(state, { phase: "idle", chars: 0, error: "timeout" });

  state = reduceEnhanceRunState(state, { type: "clearError" });
  assert.deepEqual(state, initialEnhanceRunState());

  state = reduceEnhanceRunState(state, { type: "begin" });
  assert.deepEqual(state, { phase: "starting", chars: 0, error: null });
});

test("an aborted run resets quietly, as a stop does", () => {
  let state = reduceEnhanceRunState(initialEnhanceRunState(), { type: "begin" });
  state = reduceEnhanceRunState(state, { type: "assistEvent", event: delta("some") });
  state = reduceEnhanceRunState(state, { type: "assistEvent", event: failed("aborted") });
  assert.deepEqual(state, initialEnhanceRunState());
});

test("a cancel resets the run, and late events of the finished run are ignored", () => {
  let state = reduceEnhanceRunState(initialEnhanceRunState(), { type: "begin" });
  state = reduceEnhanceRunState(state, { type: "assistEvent", event: delta("abc") });
  state = reduceEnhanceRunState(state, { type: "cancel" });
  assert.deepEqual(state, initialEnhanceRunState());

  // The server's abort answer and any in-flight delta arrive after the reset.
  assert.deepEqual(reduceEnhanceRunState(state, { type: "assistEvent", event: delta("late") }), initialEnhanceRunState());
  assert.deepEqual(reduceEnhanceRunState(state, { type: "assistEvent", event: failed("aborted") }), initialEnhanceRunState());
  assert.deepEqual(reduceEnhanceRunState(state, { type: "cancel" }), initialEnhanceRunState());
});

test("begin while a run is live is ignored, so a double click cannot double-run", () => {
  const running = reduceEnhanceRunState(initialEnhanceRunState(), { type: "begin" });
  assert.equal(reduceEnhanceRunState(running, { type: "begin" }), running);
});

// ---------------------------------------------------------------------------
// Reading one run's SSE events, with a mocked fetch body
// ---------------------------------------------------------------------------

/** An SSE response whose chunks split wherever the test says, so buffering is exercised. */
function sseResponse(chunks, init) {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" }, ...init });
}

test("the stream reader forwards events across split chunks and stops at the terminal one", async () => {
  const sseText = [
    `data: ${JSON.stringify(started)}\n\n`,
    `data: ${JSON.stringify(delta("Hello"))}\n\n`,
    "data: not json\n\n",
    `data: ${JSON.stringify(done("Hello"))}\n\n`,
    `data: ${JSON.stringify(delta("ignored"))}\n\n`,
  ].join("");
  // Cut the wire text wherever it falls, so the reader's buffering is exercised.
  const response = sseResponse([sseText.slice(0, 27), sseText.slice(27, 90), sseText.slice(90)]);
  const events = [];
  await readAssistEventStream(response, (event) => events.push(event));
  assert.deepEqual(events, [started, delta("Hello"), done("Hello")]);
});

test("the reader accepts a suggest run's done with its texts array and rejects a malformed one", async () => {
  const textsDone = { runId: "r1", phase: "done", texts: ["one", "two", "three"] };
  const good = sseResponse([`data: ${JSON.stringify(textsDone)}\n\n`]);
  const goodEvents = [];
  await readAssistEventStream(good, (event) => goodEvents.push(event));
  assert.deepEqual(goodEvents, [textsDone]);

  // A done carrying neither a text nor a whole string array is not a run's end.
  for (const malformed of [
    { runId: "r1", phase: "done" },
    { runId: "r1", phase: "done", texts: "one" },
    { runId: "r1", phase: "done", texts: ["one", 2] },
    { runId: "r1", phase: "done", text: 7 },
  ]) {
    const response = sseResponse([`data: ${JSON.stringify(malformed)}\n\n`, `data: ${JSON.stringify(textsDone)}\n\n`]);
    const events = [];
    await readAssistEventStream(response, (event) => events.push(event));
    assert.deepEqual(events, [textsDone], JSON.stringify(malformed));
  }
});

test("a rejected request's JSON error becomes one classified error event", async () => {
  const response = new Response(JSON.stringify({ error: "userText is required for an enhance request", errorKind: "invalid-request" }), {
    status: 400,
    headers: { "Content-Type": "application/json" },
  });
  const events = [];
  await readAssistEventStream(response, (event) => events.push(event));
  assert.deepEqual(events, [{ runId: "", phase: "error", errorKind: "invalid-request", message: "userText is required for an enhance request" }]);
});

test("a stream with no body reports a transport error rather than hanging", async () => {
  const response = new Response(null, { headers: { "Content-Type": "text/event-stream" } });
  const events = [];
  await readAssistEventStream(response, (event) => events.push(event));
  assert.deepEqual(events, [assistTransportError("the response carried no body")]);
});

test("cancelAssistRun fires a DELETE and swallows its failure", async () => {
  const calls = [];
  const restore = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push([url, init]);
    if (calls.length === 1) throw new Error("network down");
    return new Response(null, { status: 200 });
  };
  try {
    cancelAssistRun();
    cancelAssistRun();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [["/api/assist", { method: "DELETE" }], ["/api/assist", { method: "DELETE" }]]);
  } finally {
    globalThis.fetch = restore;
  }
});

// ---------------------------------------------------------------------------
// Key arbitration (the composer's menus against the assist controls)
// ---------------------------------------------------------------------------

test("an open completion menu with a selection keeps Tab for itself beside an assist run", async () => {
  const { composerKeyAction } = await jiti.import("./composer-keys.ts");
  const action = composerKeyAction(
    { key: "Tab", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
    {
      now: 0,
      lastCompositionEndAt: 0,
      isMobile: false,
      enterSendMode: "enter",
      isStreaming: false,
      extensionUiOpen: false,
      extensionUiWaiting: false,
      canSteer: false,
      canFollowUp: false,
      canAbort: false,
      argumentCompletionOwnsEscape: () => false,
      argumentCompletions: { open: false, index: 0, items: [] },
      history: { open: false, index: 0, items: [] },
      slash: { open: true, selected: { name: "help" } },
      at: { open: false, index: 0, items: [] },
      hash: { open: false, index: 0, items: [] },
      value: "/he",
    },
  );
  // The ✦ control adds no key handling; the menu's Tab still applies its selection.
  assert.equal(action.type, "applySlash");
});

// ---------------------------------------------------------------------------
// The apply-to-draft edit (the enhance control's landing seam)
// ---------------------------------------------------------------------------

/** A textarea stand-in with the pieces replaceTextareaRange uses; execCommand failing exercises the fallback. */
function fakeTextarea(value, { selectionStart = 0, selectionEnd = value.length } = {}) {
  const events = [];
  const textarea = {
    value,
    selectionStart,
    selectionEnd,
    focused: false,
    events,
    focus() { textarea.focused = true; },
    setSelectionRange(start, end) { textarea.selectionStart = start; textarea.selectionEnd = end; },
    setRangeText(text, start, end) {
      textarea.value = textarea.value.slice(0, start) + text + textarea.value.slice(end);
      textarea.selectionStart = textarea.selectionEnd = start + text.length;
      events.push(textarea.value);
    },
    dispatchEvent(event) { events.push(event.type); return true; },
  };
  return textarea;
}

test("the rewrite replaces the whole draft as one edit with the caret at the end", () => {
  const savedDocument = globalThis.document;
  // execCommand unavailable: replaceTextareaRange falls back to setRangeText, the same edit.
  globalThis.document = { execCommand: () => false };
  try {
    const textarea = fakeTextarea("an old draft");
    applyAssistTextToTextarea(textarea, "a rewritten draft");
    assert.equal(textarea.value, "a rewritten draft");
    assert.equal(textarea.selectionStart, "a rewritten draft".length);
    assert.equal(textarea.selectionEnd, textarea.selectionStart);
    assert.ok(textarea.focused);
    assert.deepEqual(textarea.events, ["a rewritten draft", "input"]);
  } finally {
    if (savedDocument === undefined) delete globalThis.document;
    else globalThis.document = savedDocument;
  }
});