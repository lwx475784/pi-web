import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// The Input Prediction hook (ADR 0010, ticket #4) driven without a renderer:
// a mocked fetch answers the Settings switch and streams /api/assist's SSE
// events from a body the test controls, so the trigger conditions, the silent
// failures and the per-session scoping are checked end to end with no live
// provider. The ghost's visibility rules and the key arbitration have their own
// tests (lib/prompt-suggestion.test.mjs, components/ChatInput.test.mjs).
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useInputPrediction, INPUT_PREDICTION_DELAY_MS } = await jiti.import("./useInputPrediction.ts");

const settle = async () => { for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve)); };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const event = (phase, extra = {}) => JSON.stringify({ runId: "r1", phase, ...extra });

const ANSWERED_MESSAGES = [
  { role: "user", content: "old draft" },
  { role: "assistant", content: [{ type: "text", text: "an answer" }], stopReason: "stop" },
];

/**
 * A fetch stand-in: the settings switch answers `settings`; each assist POST
 * records its body and answers a fresh SSE stream the test pushes events
 * into. DELETE /api/assist (the cancel) is counted.
 */
function setupFetch({ settings = { inputPrediction: true }, assistFails = false } = {}) {
  const restore = globalThis.fetch;
  const server = { posts: [], deletes: 0, settings, stream: null };
  globalThis.fetch = async (url, init = {}) => {
    if (url === "/api/composer-assist") return json(server.settings);
    if (url === "/api/assist" && (!init.method || init.method === "POST")) {
      if (assistFails) throw new Error("network down");
      server.posts.push(JSON.parse(init.body));
      let controller = null;
      const stream = new ReadableStream({
        start(source) { controller = source; },
      });
      server.stream = {
        // A cancelled run closes the stream under the reader: pushing into it
        // afterwards is the late result the pairing must drop, not a test error.
        push(...lines) {
          for (const line of lines) {
            try { controller.enqueue(new TextEncoder().encode(`data: ${line}\n\n`)); } catch { /* cancelled */ }
          }
        },
        close() { try { controller.close(); } catch { /* cancelled */ } },
      };
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    }
    if (url === "/api/assist" && init.method === "DELETE") {
      server.deletes++;
      return json({ ok: true, aborted: true });
    }
    throw new Error(`unexpected fetch: ${url} ${init.method ?? "GET"}`);
  };
  return { server, restore() { globalThis.fetch = restore; } };
}

function renderPrediction(overrides = {}) {
  const applied = [];
  const props = {
    scopeKey: "session-a",
    model: { provider: "test", modelId: "test-model" },
    turnRunning: false,
    draftEmpty: true,
    getMessages: () => ANSWERED_MESSAGES,
    onApplyText: (text) => applied.push(text),
    ...overrides,
  };
  const hook = renderHook(useInputPrediction, props);
  return { hook, applied, props };
}

/** The running→idle edge: start a turn, finish it, wait out the prediction delay. */
async function finishTurn(hook, props, next = {}) {
  hook.rerender({ ...props, turnRunning: true, ...next });
  hook.rerender({ ...props, turnRunning: false, ...next });
  mock.timers.tick(INPUT_PREDICTION_DELAY_MS);
  await settle();
  hook.flush();
}

/** Records console.debug calls for the duration of `body` (prediction is silent: it logs, never shows). */
async function withLoggedSuggestions(body) {
  const saved = console.debug;
  const logged = [];
  console.debug = (...args) => { logged.push(args); };
  try {
    await body();
  } finally {
    console.debug = saved;
  }
  return logged;
}

test("a finished turn after the switch turned on requests a suggestion and the ghost shows", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    const { hook, props } = renderPrediction();
    await finishTurn(hook, props);

    assert.equal(fetchMock.server.posts.length, 1);
    const [post] = fetchMock.server.posts;
    assert.equal(post.provider, "test");
    assert.equal(post.modelId, "test-model");
    assert.equal(post.purpose, "suggest");
    assert.equal(post.userText, "");
    assert.deepEqual(post.context, [
      { role: "user", text: "old draft" },
      { role: "assistant", text: "an answer" },
    ]);

    // Nothing shows before the completion arrives.
    assert.equal(hook.result.visible, false);

    fetchMock.server.stream.push(event("done", { text: "the next sentence" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.text, "the next sentence");
    assert.equal(hook.result.visible, true);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("the snapshot waits the delay beat before the request goes out", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    const { hook, props } = renderPrediction();
    hook.rerender({ ...props, turnRunning: true });
    hook.rerender({ ...props, turnRunning: false });
    await settle();
    assert.equal(fetchMock.server.posts.length, 0, "no request before the beat");
    mock.timers.tick(INPUT_PREDICTION_DELAY_MS);
    await settle();
    hook.flush();
    assert.equal(fetchMock.server.posts.length, 1);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("the switch off requests nothing, and the reason is not logged every turn", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch({ settings: { inputPrediction: false } });
  try {
    const logged = await withLoggedSuggestions(async () => {
      const { hook, props } = renderPrediction();
      await finishTurn(hook, props);
      assert.equal(fetchMock.server.posts.length, 0);
      assert.equal(hook.result.visible, false);
    });
    // Off is the user's explicit choice: a skipped prediction is not a failure to log.
    assert.deepEqual(logged, []);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("without a model no prediction is requested", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    const { hook, props } = renderPrediction({ model: null });
    await finishTurn(hook, props);
    assert.equal(fetchMock.server.posts.length, 0);
    assert.equal(hook.result.visible, false);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("a turn that did not end with a normal assistant reply requests nothing", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    const endings = [
      ["the reply ended on an error", [
        { role: "user", content: "old draft" },
        { role: "assistant", content: [{ type: "text", text: "half an answer" }], stopReason: "error" },
      ]],
      ["the reply was interrupted", [
        { role: "user", content: "old draft" },
        { role: "assistant", content: [{ type: "text", text: "half an answer" }], stopReason: "aborted" },
      ]],
      ["the last message is still the user's", [
        { role: "user", content: "old draft" },
        { role: "assistant", content: [{ type: "text", text: "an answer" }], stopReason: "stop" },
        { role: "user", content: "and another question" },
      ]],
      ["the session holds no messages", []],
    ];
    for (const [name, messages] of endings) {
      const { hook, props } = renderPrediction({ getMessages: () => messages });
      await finishTurn(hook, props);
      assert.equal(fetchMock.server.posts.length, 0, name);
      assert.equal(hook.result.visible, false, name);
    }
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("every failure path is silent: logged, never surfaced", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
  const logged = await withLoggedSuggestions(async () => {
    // The request itself fails (network): no ghost, a log line, nothing thrown.
    const fetchMock = setupFetch({ assistFails: true });
    try {
      const { hook, props } = renderPrediction();
      await finishTurn(hook, props);
      assert.equal(hook.result.visible, false);
      assert.equal(hook.result.text, "");
    } finally {
      fetchMock.restore();
    }

    // A model error and a timeout end the run classified: no ghost.
    for (const errorKind of ["model-error", "timeout"]) {
      const errorFetch = setupFetch();
      try {
        const { hook, props } = renderPrediction();
        await finishTurn(hook, props);
        errorFetch.server.stream.push(event("error", { errorKind, message: "it broke" }));
        errorFetch.server.stream.close();
        await settle();
        hook.flush();
        assert.equal(hook.result.visible, false, errorKind);
        assert.equal(hook.result.text, "", errorKind);
      } finally {
        errorFetch.restore();
      }
    }

    // The model answered, but with nothing usable after cleaning: no ghost.
    const emptyFetch = setupFetch();
    try {
      const { hook, props } = renderPrediction();
      await finishTurn(hook, props);
      emptyFetch.server.stream.push(event("done", { text: "  \n " }));
      emptyFetch.server.stream.close();
      await settle();
      hook.flush();
      assert.equal(hook.result.visible, false);
    } finally {
      emptyFetch.restore();
    }
    });
  assert.ok(logged.length >= 3, "each failure was logged");
  } finally {
    mock.timers.reset();
  }
});

test("a running turn clears the ghost and cancels the in-flight prediction", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    const { hook, props } = renderPrediction();
    await finishTurn(hook, props);
    assert.equal(fetchMock.server.posts.length, 1);

    // While the run is in flight the turn starts again: the request is cancelled
    // (abort + DELETE) and the run's late result is dropped by its pairing.
    hook.rerender({ ...props, turnRunning: true });
    hook.flush();
    assert.equal(fetchMock.server.deletes, 1);
    fetchMock.server.stream.push(event("done", { text: "a late sentence" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, false);
    assert.equal(hook.result.text, "");

    // And a ghost already on screen goes with it.
    fetchMock.server.posts.length = 0;
    await finishTurn(hook, props, { turnRunning: true });
    // finishTurn's second rerender already started the new turn; finish it once more.
    hook.rerender({ ...props, turnRunning: false });
    mock.timers.tick(INPUT_PREDICTION_DELAY_MS);
    await settle();
    hook.flush();
    fetchMock.server.stream.push(event("done", { text: "the next sentence" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, true);
    hook.rerender({ ...props, turnRunning: true });
    hook.flush();
    assert.equal(hook.result.visible, false);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("switching sessions clears the ghost, cancels the run and drops the late result", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    // A ghost from session-a.
    const { hook, props } = renderPrediction();
    await finishTurn(hook, props);
    fetchMock.server.stream.push(event("done", { text: "a session-a sentence" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, true);

    // Switch to session-b: the ghost goes with the old session.
    hook.rerender({ ...props, scopeKey: "session-b" });
    hook.flush();
    assert.equal(hook.result.visible, false);
    assert.equal(hook.result.text, "");

    // A prediction in flight when the switch happens is cancelled, and its late
    // result never lands in the new session.
    fetchMock.server.posts.length = 0;
    const sessionBProps = { ...props, scopeKey: "session-b" };
    await finishTurn(hook, sessionBProps);
    assert.equal(fetchMock.server.posts.length, 1);
    hook.rerender({ ...props, scopeKey: "session-c" });
    hook.flush();
    assert.equal(fetchMock.server.deletes, 1);
    fetchMock.server.stream.push(event("done", { text: "a late session-b sentence" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, false);
    assert.equal(hook.result.text, "");

    // The new session predicts on its own: its ghost shows there.
    fetchMock.server.posts.length = 0;
    await finishTurn(hook, { ...props, scopeKey: "session-c" });
    assert.equal(fetchMock.server.posts.length, 1);
    fetchMock.server.stream.push(event("done", { text: "a session-c sentence" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.text, "a session-c sentence");
    assert.equal(hook.result.visible, true);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("accept puts the text in the draft and consumes the ghost; dismiss drops it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    const { hook, applied, props } = renderPrediction();
    await finishTurn(hook, props);
    fetchMock.server.stream.push(event("done", { text: "the next sentence" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, true);

    hook.result.accept();
    hook.flush();
    assert.deepEqual(applied, ["the next sentence"]);
    assert.equal(hook.result.visible, false);
    assert.equal(hook.result.text, "");

    // A second accept with no suggestion does nothing.
    hook.result.accept();
    hook.flush();
    assert.deepEqual(applied, ["the next sentence"]);

    // Dismiss clears the ghost and cancels whatever is in flight.
    fetchMock.server.posts.length = 0;
    await finishTurn(hook, props);
    hook.result.dismiss();
    hook.flush();
    assert.equal(hook.result.visible, false);
    assert.equal(hook.result.text, "");
    assert.equal(fetchMock.server.deletes, 1, "the in-flight run was cancelled");
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("typing hides the ghost, and emptying the draft brings it back while it is valid", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    const { hook, props } = renderPrediction();
    await finishTurn(hook, props);
    fetchMock.server.stream.push(event("done", { text: "the next sentence" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, true);

    // The draft takes content: the ghost hides, but the suggestion survives.
    hook.rerender({ ...props, draftEmpty: false });
    hook.flush();
    assert.equal(hook.result.visible, false);
    assert.equal(fetchMock.server.deletes, 0, "hiding does not cancel");

    // Emptied again: the ghost returns without a new request.
    hook.rerender({ ...props, draftEmpty: true });
    hook.flush();
    assert.equal(hook.result.visible, true);
    assert.equal(fetchMock.server.posts.length, 1);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});