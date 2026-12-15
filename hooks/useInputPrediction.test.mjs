import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// The Input Prediction hook (ADR 0010) driven without a renderer: a mocked
// fetch answers the Settings switch and streams /api/assist's SSE events from
// a body the test controls, so the trigger conditions, the silent failures,
// the send path and the per-session scoping are checked end to end with no
// live provider. The chips' display rules have their own tests
// (lib/prompt-suggestion.test.mjs) and the hold-to-send gesture is the chip
// component's (components/PredictionChips.tsx).
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useInputPrediction, resetInputPredictionCaches, INPUT_PREDICTION_DELAY_MS } = await jiti.import("./useInputPrediction.ts");

const settle = async () => { for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve)); };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const event = (phase, extra = {}) => JSON.stringify({ runId: "r1", phase, ...extra });

const ANSWERED_MESSAGES = [
  { role: "user", content: "old draft" },
  { role: "assistant", content: [{ type: "text", text: "an answer" }], stopReason: "stop" },
];

/** The done event a suggest run answers with: the parsed chip texts. */
const doneTexts = (...texts) => event("done", { texts });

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
  const sent = [];
  const props = {
    scopeKey: "session-a",
    model: { provider: "test", modelId: "test-model" },
    turnRunning: false,
    getMessages: () => ANSWERED_MESSAGES,
    onSend: (text) => sent.push(text),
    ...overrides,
  };
  const hook = renderHook(useInputPrediction, props);
  return { hook, sent, props };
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

test("a finished turn after the switch turned on requests suggestions and the chips show", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetInputPredictionCaches();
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

    fetchMock.server.stream.push(doneTexts("the first chip", "the second chip", "the third chip"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.texts, ["the first chip", "the second chip", "the third chip"]);
    assert.equal(hook.result.visible, true);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("the snapshot waits the delay beat before the request goes out", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetInputPredictionCaches();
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
  resetInputPredictionCaches();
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
  resetInputPredictionCaches();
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
  resetInputPredictionCaches();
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
  resetInputPredictionCaches();
  try {
  const logged = await withLoggedSuggestions(async () => {
    // The request itself fails (network): no chips, a log line, nothing thrown.
    const fetchMock = setupFetch({ assistFails: true });
    try {
      const { hook, props } = renderPrediction();
      await finishTurn(hook, props);
      assert.equal(hook.result.visible, false);
      assert.deepEqual(hook.result.texts, []);
    } finally {
      fetchMock.restore();
    }

    // A model error and a timeout end the run classified: no chips.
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
        assert.deepEqual(hook.result.texts, [], errorKind);
      } finally {
        errorFetch.restore();
      }
    }

    // The model answered, but with nothing usable after cleaning: no chips.
    const emptyFetch = setupFetch();
    try {
      const { hook, props } = renderPrediction();
      await finishTurn(hook, props);
      emptyFetch.server.stream.push(doneTexts("   "));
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

test("a running turn clears the chips and cancels the in-flight prediction", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetInputPredictionCaches();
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
    fetchMock.server.stream.push(doneTexts("a late chip"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, false);
    assert.deepEqual(hook.result.texts, []);

    // And chips already on screen go with the new turn.
    fetchMock.server.posts.length = 0;
    await finishTurn(hook, props, { turnRunning: true });
    // finishTurn's second rerender already started the new turn; finish it once more.
    hook.rerender({ ...props, turnRunning: false });
    mock.timers.tick(INPUT_PREDICTION_DELAY_MS);
    await settle();
    hook.flush();
    fetchMock.server.stream.push(doneTexts("the next chip"));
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

test("switching sessions clears the chips, cancels the run and drops the late result", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetInputPredictionCaches();
  const fetchMock = setupFetch();
  try {
    // Chips from session-a.
    const { hook, props } = renderPrediction();
    await finishTurn(hook, props);
    fetchMock.server.stream.push(doneTexts("a session-a chip"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, true);

    // Switch to session-b: the chips go with the old session.
    hook.rerender({ ...props, scopeKey: "session-b" });
    hook.flush();
    assert.equal(hook.result.visible, false);
    assert.deepEqual(hook.result.texts, []);

    // A prediction in flight when the switch happens is cancelled, and its late
    // result never lands in the new session.
    fetchMock.server.posts.length = 0;
    const sessionBProps = { ...props, scopeKey: "session-b" };
    await finishTurn(hook, sessionBProps);
    assert.equal(fetchMock.server.posts.length, 1);
    hook.rerender({ ...props, scopeKey: "session-c" });
    hook.flush();
    assert.equal(fetchMock.server.deletes, 1);
    fetchMock.server.stream.push(doneTexts("a late session-b chip"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, false);
    assert.deepEqual(hook.result.texts, []);

    // The new session predicts on its own: its chips show there.
    fetchMock.server.posts.length = 0;
    await finishTurn(hook, { ...props, scopeKey: "session-c" });
    assert.equal(fetchMock.server.posts.length, 1);
    fetchMock.server.stream.push(doneTexts("a session-c chip"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.texts, ["a session-c chip"]);
    assert.equal(hook.result.visible, true);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("sending a chip goes through the send path and consumes the chips", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetInputPredictionCaches();
  const fetchMock = setupFetch();
  try {
    const { hook, sent, props } = renderPrediction();
    await finishTurn(hook, props);
    fetchMock.server.stream.push(doneTexts("the first chip", "the second chip"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.visible, true);

    // The hold's completion (or the keyboard) sends this session's next message
    // through the send path, and every chip goes with it.
    hook.result.send("the second chip");
    hook.flush();
    assert.deepEqual(sent, ["the second chip"]);
    assert.equal(hook.result.visible, false);
    assert.deepEqual(hook.result.texts, []);

    // A send of a text the chips no longer hold is a no-op: a late pointer-up
    // can never send what already went.
    hook.result.send("the second chip");
    hook.flush();
    assert.deepEqual(sent, ["the second chip"]);
    hook.result.send("a stale chip");
    hook.flush();
    assert.deepEqual(sent, ["the second chip"]);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});
test("the chips survive a session switch and switch back, and die with a new turn or a send", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetInputPredictionCaches();
  const fetchMock = setupFetch();
  try {
    const { hook, props, sent } = renderPrediction();
    await finishTurn(hook, props);
    fetchMock.server.stream.push(doneTexts("a remembered chip"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.texts, ["a remembered chip"]);

    // Switch away and back: the chips come with the session.
    hook.rerender({ ...props, scopeKey: "session-b" });
    hook.flush();
    assert.deepEqual(hook.result.texts, [], "session-b has none of its own");
    hook.rerender(props);
    hook.flush();
    assert.deepEqual(hook.result.texts, ["a remembered chip"]);
    assert.equal(hook.result.visible, true);

    // A new running turn makes them stale: gone from the view and the cache.
    hook.rerender({ ...props, turnRunning: true });
    hook.flush();
    assert.deepEqual(hook.result.texts, []);
    hook.rerender({ ...props, turnRunning: false });
    await settle();
    hook.flush();
    hook.rerender({ ...props, scopeKey: "session-b" });
    hook.flush();
    hook.rerender(props);
    hook.flush();
    assert.deepEqual(hook.result.texts, [], "the stale cache entry was dropped");

    // Predict again, then send: the send consumes the cache too.
    await finishTurn(hook, props);
    fetchMock.server.stream.push(doneTexts("a chip that gets sent"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.texts, ["a chip that gets sent"]);
    hook.result.send("a chip that gets sent");
    hook.flush();
    assert.deepEqual(sent, ["a chip that gets sent"]);
    hook.rerender({ ...props, scopeKey: "session-b" });
    hook.flush();
    hook.rerender(props);
    hook.flush();
    assert.deepEqual(hook.result.texts, []);
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("switching to another session requests nothing — only a finished turn predicts", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetInputPredictionCaches();
  const fetchMock = setupFetch();
  try {
    // Open session-a already idle with a normal answer on record. The opening
    // trigger is gone, so merely looking at it spends nothing.
    const { hook, props } = renderPrediction();
    await settle();
    hook.flush();
    mock.timers.tick(INPUT_PREDICTION_DELAY_MS);
    await settle();
    hook.flush();
    assert.equal(fetchMock.server.posts.length, 0, "opening a session does not predict");

    // Switch to session-b (a different conversation): still no request.
    hook.rerender({ ...props, scopeKey: "session-b" });
    await settle();
    hook.flush();
    mock.timers.tick(INPUT_PREDICTION_DELAY_MS);
    await settle();
    hook.flush();
    assert.equal(fetchMock.server.posts.length, 0, "switching sessions does not predict");
    assert.equal(hook.result.visible, false);

    // Only a finished turn in this session predicts.
    await finishTurn(hook, { ...props, scopeKey: "session-b" });
    assert.equal(fetchMock.server.posts.length, 1, "a finished turn predicts");
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});

test("a finished turn's prediction is cached and reused when switching back, not re-requested", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  resetInputPredictionCaches();
  const fetchMock = setupFetch();
  try {
    const { hook, props } = renderPrediction();
    // A turn finishes and the model's suggestions arrive; they are cached.
    await finishTurn(hook, props);
    fetchMock.server.stream.push(doneTexts("a chip", "another chip"));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.texts, ["a chip", "another chip"]);
    assert.equal(fetchMock.server.posts.length, 1);

    // Switch away and back: the chips come from the cache, no new request.
    hook.rerender({ ...props, scopeKey: "session-b" });
    hook.flush();
    assert.deepEqual(hook.result.texts, [], "session-b has none of its own");
    hook.rerender(props);
    hook.flush();
    assert.deepEqual(hook.result.texts, ["a chip", "another chip"], "the cached chips come back");
    assert.equal(fetchMock.server.posts.length, 1, "switching back did not re-request");

    // A new finished turn re-predicts (the transcript changed): one more request.
    await finishTurn(hook, props);
    assert.equal(fetchMock.server.posts.length, 2, "a new turn predicts again");
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});
