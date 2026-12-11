import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  ASSIST_CONTEXT_MAX_CHARS,
  ASSIST_CONTEXT_MAX_MESSAGES,
  ASSIST_SUGGESTION_MAX_COUNT,
  ENHANCE_SYSTEM_PROMPT,
  SUGGESTION_USER_TEXT,
  SUGGEST_SYSTEM_PROMPT,
  boundAssistContext,
  buildAssistContext,
  classifyAssistError,
  createAssistRequestHandler,
  parseAssistRequest,
  parseSuggestionTexts,
  runAssistCompletion,
} = await jiti.import("./assist.ts");

// ---------------------------------------------------------------------------
// Fakes: the model call is scripted, no live provider.
// ---------------------------------------------------------------------------

const model = { id: "test-model", provider: "test" };

function okRuntime(text = "Hello") {
  return {
    getModel: () => model,
    streamSimple() {
      return (async function* () {
        yield { type: "text_delta", delta: "He" };
        yield { type: "text_delta", delta: "llo" };
        yield { type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text }] } };
      })();
    },
  };
}

/** A stream the test drives itself; abortHook ends it on the run's abort, like pi's lazy streams. */
function controlledStream() {
  const state = { events: [], closed: false, waiters: [] };
  const wake = () => {
    const waiters = state.waiters.splice(0);
    for (const step of waiters) {
      if (step()) break;
    }
  };
  const stream = {
    push(event) { state.events.push(event); wake(); },
    close() { state.closed = true; wake(); },
    abortHook(signal) {
      signal.addEventListener("abort", () => {
        stream.push({ type: "error", reason: "aborted", error: { role: "assistant", content: [] } });
      }, { once: true });
    },
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next() {
          return new Promise((resolve) => {
            const step = () => {
              if (index < state.events.length) { resolve({ value: state.events[index++], done: false }); return true; }
              if (state.closed) { resolve({ done: true, value: undefined }); return true; }
              return false;
            };
            if (step()) return;
            state.waiters.push(step);
          });
        },
      };
    },
  };
  return stream;
}

async function collectEvents(generator) {
  const events = [];
  for await (const event of generator) events.push(event);
  return events;
}

function enhanceRequest(overrides = {}) {
  return { provider: "test", modelId: "test-model", purpose: "enhance", userText: "draft", context: [], ...overrides };
}

// SSE reading for the handler tests: one iterator per response body.

async function* sseEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let separator;
      while ((separator = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
        if (dataLine) yield JSON.parse(dataLine.slice(6));
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

const isTerminal = (event) => event.phase === "done" || event.phase === "error";

/** Read events until `stop(event)` accepts one (inclusive) or the stream ends. */
async function readWhile(iterator, stop) {
  const events = [];
  for (;;) {
    const { value, done } = await iterator.next();
    if (done) break;
    events.push(value);
    if (stop(value)) break;
  }
  return events;
}

function postAssist(handler, payload) {
  return handler(new Request("http://localhost/api/assist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }));
}

function deleteAssist(handler) {
  return handler(new Request("http://localhost/api/assist", { method: "DELETE" }));
}

// ---------------------------------------------------------------------------
// Payload validation
// ---------------------------------------------------------------------------

test("parseAssistRequest accepts a valid enhance request and trims provider and modelId", () => {
  const parsed = parseAssistRequest({
    provider: " test ",
    modelId: " test-model ",
    purpose: "enhance",
    userText: "  make a button  ",
    context: [{ role: "user", text: "earlier" }, { role: "assistant", text: "reply" }],
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.request, {
    provider: "test",
    modelId: "test-model",
    purpose: "enhance",
    userText: "  make a button  ",
    context: [{ role: "user", text: "earlier" }, { role: "assistant", text: "reply" }],
  });
});

test("parseAssistRequest rejects non-objects, bad purposes, and missing provider, modelId or draft", () => {
  for (const body of [
    undefined,
    null,
    "string",
    [],
    { purpose: "rewrite", provider: "p", modelId: "m", userText: "d" },
    { purpose: "enhance", provider: "", modelId: "m", userText: "d" },
    { purpose: "enhance", provider: 42, modelId: "m", userText: "d" },
    { purpose: "suggest", provider: "p", modelId: "  ", userText: "d" },
    { purpose: "enhance", provider: "p", modelId: "m" },
    { purpose: "enhance", provider: "p", modelId: "m", userText: "   " },
  ]) {
    const parsed = parseAssistRequest(body);
    assert.equal(parsed.ok, false, JSON.stringify(body));
  }
});

test("parseAssistRequest rejects context messages that are not body text of a user or assistant turn", () => {
  for (const context of [
    "not-an-array",
    [null],
    [{ role: "system", text: "instructions" }],
    [{ role: "toolResult", text: "x" }],
    [{ role: "user", text: 7 }],
    [{ role: "user" }],
  ]) {
    const parsed = parseAssistRequest({ provider: "p", modelId: "m", purpose: "enhance", userText: "d", context });
    assert.equal(parsed.ok, false, JSON.stringify(context));
  }
});

// ---------------------------------------------------------------------------
// Context bounding
// ---------------------------------------------------------------------------

test("boundAssistContext keeps the newest messages up to the count cap", () => {
  const messages = Array.from({ length: 20 }, (_, i) => ({ role: "user", text: `m${i}` }));
  const bounded = boundAssistContext(messages);
  assert.equal(bounded.length, ASSIST_CONTEXT_MAX_MESSAGES);
  assert.equal(bounded[0].text, "m8");
  assert.equal(bounded[bounded.length - 1].text, "m19");
});

test("boundAssistContext drops from the front until the character budget fits", () => {
  const messages = Array.from({ length: 13 }, () => ({ role: "user", text: "x".repeat(2_000) }));
  const bounded = boundAssistContext(messages);
  const total = bounded.reduce((sum, message) => sum + message.text.length, 0);
  assert.ok(total <= ASSIST_CONTEXT_MAX_CHARS);
  assert.equal(bounded.length, 8);
});

test("buildAssistContext puts the server prompt first, the history as reference data, and the draft last", () => {
  const bare = buildAssistContext(enhanceRequest());
  assert.equal(bare.systemPrompt, ENHANCE_SYSTEM_PROMPT);
  assert.equal(bare.messages.length, 1);
  assert.equal(bare.messages[0].role, "user");
  assert.equal(bare.messages[0].content, "draft");

  const withContext = buildAssistContext(enhanceRequest({
    context: [{ role: "user", text: "earlier" }, { role: "assistant", text: "reply" }],
  }));
  assert.ok(withContext.systemPrompt.startsWith(ENHANCE_SYSTEM_PROMPT));
  assert.ok(withContext.systemPrompt.includes("只是参考数据"));
  assert.equal(withContext.messages.length, 2);
  assert.ok(withContext.messages[0].content.startsWith("会话参考数据（JSON）：\n"));
  assert.deepEqual(JSON.parse(withContext.messages[0].content.split("\n")[1]), [
    { role: "user", text: "earlier" },
    { role: "assistant", text: "reply" },
  ]);
  assert.equal(withContext.messages[1].content, "draft");
});

test("buildAssistContext for suggest ignores the draft and ends on the trigger sentence", () => {
  const bare = buildAssistContext({ provider: "p", modelId: "m", purpose: "suggest", userText: "ignored", context: [] });
  assert.equal(bare.systemPrompt, SUGGEST_SYSTEM_PROMPT);
  assert.equal(bare.messages.length, 1);
  assert.equal(bare.messages[0].content, SUGGESTION_USER_TEXT);

  const withHistory = buildAssistContext({ provider: "p", modelId: "m", purpose: "suggest", userText: "", context: [{ role: "user", text: "earlier" }] });
  assert.ok(withHistory.systemPrompt.includes("待预测对话的正文"));
  assert.ok(withHistory.messages[0].content.startsWith("对话历史（JSON）：\n"));
  assert.equal(withHistory.messages[1].content, SUGGESTION_USER_TEXT);
});

// ---------------------------------------------------------------------------
// The suggest run's output: three suggestion chips
// ---------------------------------------------------------------------------

test("parseSuggestionTexts keeps the three candidate lines as they are", () => {
  assert.deepEqual(
    parseSuggestionTexts("Run the tests\nCommit the change\nPush the branch"),
    ["Run the tests", "Commit the change", "Push the branch"],
  );
  // Fewer than three answers with what there is: the prompt's "exactly three"
  // is a request, not a contract the chips depend on.
  assert.deepEqual(parseSuggestionTexts("Run the tests"), ["Run the tests"]);
});

test("parseSuggestionTexts tolerates numbering, bullets, quotes, blank lines and stray whitespace", () => {
  assert.deepEqual(
    parseSuggestionTexts('\n1. "Run the tests"\n- 「跑一下测试」\n\n  3)   Push   it  \n'),
    ["Run the tests", "跑一下测试", "Push it"],
  );
  // Parenthesised numbers and middle dots are list markers too.
  assert.deepEqual(
    parseSuggestionTexts("（1）First\n• Second\n· Third"),
    ["First", "Second", "Third"],
  );
  // Wrapping quotes of every kind the model reaches for come off.
  assert.deepEqual(
    parseSuggestionTexts("『Quoted』\n\u2018Ticked\u2019"),
    ["Quoted", "Ticked"],
  );
});

test("parseSuggestionTexts drops empties, dedupes and caps at three", () => {
  assert.deepEqual(parseSuggestionTexts(""), []);
  assert.deepEqual(parseSuggestionTexts("  \n \n\n "), []);
  // A marker-only line cleans to nothing and drops out.
  assert.deepEqual(parseSuggestionTexts("- \n1. \nReal"), ["Real"]);
  // Exact duplicates collapse; a fourth line never becomes a chip.
  assert.deepEqual(
    parseSuggestionTexts("Same\nSame\n Same \nFourth\nFifth"),
    ["Same", "Fourth", "Fifth"],
  );
  assert.equal(ASSIST_SUGGESTION_MAX_COUNT, 3);
});

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

test("classifyAssistError maps pi's auth ModelsError to no-provider and anything else to model-error", () => {
  assert.equal(classifyAssistError(Object.assign(new Error("Provider is not configured: p"), { code: "auth" })), "no-provider");
  assert.equal(classifyAssistError(Object.assign(new Error("Unknown provider: p"), { code: "provider" })), "model-error");
  assert.equal(classifyAssistError(new Error("boom")), "model-error");
  assert.equal(classifyAssistError("boom"), "model-error");
});

// ---------------------------------------------------------------------------
// runAssistCompletion
// ---------------------------------------------------------------------------

test("runAssistCompletion streams started, deltas and done with the authoritative text", async () => {
  const events = await collectEvents(runAssistCompletion({
    runtime: okRuntime(),
    request: enhanceRequest(),
    runId: "run-1",
    signal: new AbortController().signal,
  }));
  assert.deepEqual(events.map((event) => event.phase), ["started", "delta", "delta", "done"]);
  assert.ok(events.every((event) => event.runId === "run-1"));
  assert.equal(events.at(-1).text, "Hello");
});

test("runAssistCompletion falls back to the accumulated deltas when done carries no text", async () => {
  const events = await collectEvents(runAssistCompletion({
    runtime: {
      getModel: () => model,
      streamSimple() {
        return (async function* () {
          yield { type: "text_delta", delta: "partial" };
          yield { type: "done", reason: "stop", message: { role: "assistant", content: [] } };
        })();
      },
    },
    request: enhanceRequest(),
    runId: "run-1",
    signal: new AbortController().signal,
  }));
  assert.equal(events.at(-1).phase, "done");
  assert.equal(events.at(-1).text, "partial");
});

test("a suggest run's done event carries the parsed chip texts, not display text", async () => {
  const events = await collectEvents(runAssistCompletion({
    runtime: okRuntime('1. "Run the tests"\n- 跑一下测试\n\nCommit the change\nPush the branch'),
    request: { provider: "test", modelId: "test-model", purpose: "suggest", userText: "", context: [] },
    runId: "run-1",
    signal: new AbortController().signal,
  }));
  assert.deepEqual(events.map((event) => event.phase), ["started", "delta", "delta", "done"]);
  assert.deepEqual(events.at(-1).texts, ["Run the tests", "跑一下测试", "Commit the change"]);
  assert.equal("text" in events.at(-1), false);
});

test("a suggest run whose answer cleans to nothing ends on an empty texts array", async () => {
  const events = await collectEvents(runAssistCompletion({
    runtime: okRuntime("  \n \n"),
    request: { provider: "test", modelId: "test-model", purpose: "suggest", userText: "", context: [] },
    runId: "run-1",
    signal: new AbortController().signal,
  }));
  assert.equal(events.at(-1).phase, "done");
  assert.deepEqual(events.at(-1).texts, []);
});

test("runAssistCompletion reports an unknown provider or model as model-not-found without calling the model", async () => {
  let streamCalled = false;
  const events = await collectEvents(runAssistCompletion({
    runtime: {
      getModel: () => undefined,
      streamSimple() { streamCalled = true; return []; },
    },
    request: enhanceRequest(),
    runId: "run-1",
    signal: new AbortController().signal,
  }));
  assert.equal(streamCalled, false);
  assert.deepEqual(events.map((event) => [event.phase, event.errorKind]), [["started", undefined], ["error", "model-not-found"]]);
  assert.equal(events.at(-1).message, "test/test-model");
});

test("runAssistCompletion classifies a provider error event as model-error with its message", async () => {
  const events = await collectEvents(runAssistCompletion({
    runtime: {
      getModel: () => model,
      streamSimple() {
        return (async function* () {
          yield { type: "error", reason: "error", error: { role: "assistant", content: [], errorMessage: "rate limited" } };
        })();
      },
    },
    request: enhanceRequest(),
    runId: "run-1",
    signal: new AbortController().signal,
  }));
  assert.equal(events.at(-1).phase, "error");
  assert.equal(events.at(-1).errorKind, "model-error");
  assert.equal(events.at(-1).message, "rate limited");
});

test("runAssistCompletion classifies an aborted error event, a thrown auth failure and a silent stream end", async () => {
  const signal = new AbortController().signal;
  const aborted = await collectEvents(runAssistCompletion({
    runtime: {
      getModel: () => model,
      streamSimple() {
        return (async function* () {
          yield { type: "error", reason: "aborted", error: { role: "assistant", content: [] } };
        })();
      },
    },
    request: enhanceRequest(),
    runId: "run-1",
    signal,
  }));
  assert.equal(aborted.at(-1).errorKind, "aborted");

  const noProvider = await collectEvents(runAssistCompletion({
    runtime: {
      getModel: () => model,
      streamSimple() {
        throw Object.assign(new Error("Provider is not configured: test"), { code: "auth" });
      },
    },
    request: enhanceRequest(),
    runId: "run-1",
    signal,
  }));
  assert.equal(noProvider.at(-1).errorKind, "no-provider");
  assert.equal(noProvider.at(-1).message, "Provider is not configured: test");

  const silent = await collectEvents(runAssistCompletion({
    runtime: {
      getModel: () => model,
      streamSimple() { return (async function* () {})(); },
    },
    request: enhanceRequest(),
    runId: "run-1",
    signal,
  }));
  assert.equal(silent.at(-1).errorKind, "protocol");
});

test("runAssistCompletion reports an abort as aborted, or as the abortKind says (timeout)", async () => {
  for (const [abortKind, expected] of [[undefined, "aborted"], [() => "timeout", "timeout"]]) {
    const controller = new AbortController();
    const pending = collectEvents(runAssistCompletion({
      runtime: {
        getModel: () => model,
        streamSimple(_m, _c, options) {
          return (async function* () {
            await new Promise((resolve) => options.signal.addEventListener("abort", resolve, { once: true }));
            // The stream simply ends after the abort: no terminal event.
          })();
        },
      },
      request: enhanceRequest(),
      runId: "run-1",
      signal: controller.signal,
      ...(abortKind ? { abortKind } : {}),
    }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const events = await pending;
    assert.equal(events.at(-1).phase, "error");
    assert.equal(events.at(-1).errorKind, expected);
  }
});

// ---------------------------------------------------------------------------
// The request handler: SSE framing, single flight, cancellation, timeout
// ---------------------------------------------------------------------------

test("the handler streams the completion as SSE events paired by one runId", async () => {
  const handler = createAssistRequestHandler({ getRuntime: async () => okRuntime("Enhanced") });
  const response = await postAssist(handler, {
    provider: "test",
    modelId: "test-model",
    purpose: "enhance",
    userText: "draft",
    context: [{ role: "user", text: "earlier" }],
  });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const events = await readWhile(sseEvents(response.body)[Symbol.asyncIterator](), isTerminal);
  assert.deepEqual(events.map((event) => event.phase), ["started", "delta", "delta", "done"]);
  assert.ok(events.every((event) => event.runId === events[0].runId));
  assert.equal(events.at(-1).text, "Enhanced");
});

test("the handler streams a suggest run's done with the parsed texts array", async () => {
  const handler = createAssistRequestHandler({ getRuntime: async () => okRuntime("One\nTwo\nThree\nFour") });
  const response = await postAssist(handler, {
    provider: "test",
    modelId: "test-model",
    purpose: "suggest",
    userText: "",
    context: [{ role: "user", text: "earlier" }],
  });
  const events = await readWhile(sseEvents(response.body)[Symbol.asyncIterator](), isTerminal);
  assert.equal(events.at(-1).phase, "done");
  assert.deepEqual(events.at(-1).texts, ["One", "Two", "Three"]);
});

test("the handler answers an invalid payload with a classified 400 and starts no run", async () => {
  let modelCalls = 0;
  const handler = createAssistRequestHandler({
    getRuntime: async () => ({
      getModel: () => { modelCalls++; return model; },
      streamSimple: okRuntime().streamSimple,
    }),
  });
  const response = await postAssist(handler, { provider: "test", purpose: "enhance", userText: "d" });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.errorKind, "invalid-request");
  assert.equal(modelCalls, 0);

  const badJson = await handler(new Request("http://localhost/api/assist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not json",
  }));
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).errorKind, "invalid-request");
});

test("the handler bounds the context snapshot before calling the model", async () => {
  let sentContext;
  const handler = createAssistRequestHandler({
    getRuntime: async () => ({
      getModel: () => model,
      streamSimple(_m, context) {
        sentContext = context;
        return (async function* () {
          yield { type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } };
        })();
      },
    }),
  });
  const context = Array.from({ length: 20 }, (_, i) => ({ role: "user", text: `m${i}` }));
  const response = await postAssist(handler, { provider: "test", modelId: "test-model", purpose: "enhance", userText: "d", context });
  const events = await readWhile(sseEvents(response.body)[Symbol.asyncIterator](), isTerminal);
  assert.equal(events.at(-1).phase, "done");
  const history = JSON.parse(sentContext.messages[0].content.split("\n")[1]);
  assert.equal(history.length, ASSIST_CONTEXT_MAX_MESSAGES);
  assert.equal(history.at(-1).text, "m19");
});

test("a second request aborts the run the first stream is serving, deterministically", async () => {
  const firstStream = controlledStream();
  const secondStream = controlledStream();
  let call = 0;
  const handler = createAssistRequestHandler({
    getRuntime: async () => ({
      getModel: () => model,
      streamSimple(_m, _c, options) {
        const stream = call++ === 0 ? firstStream : secondStream;
        stream.abortHook(options.signal);
        return stream;
      },
    }),
  });

  const first = await postAssist(handler, { provider: "test", modelId: "test-model", purpose: "enhance", userText: "one" });
  const firstIterator = sseEvents(first.body)[Symbol.asyncIterator]();
  const [started] = await readWhile(firstIterator, (event) => event.phase === "started");
  assert.equal(started.phase, "started");

  firstStream.push({ type: "text_delta", delta: "slow" });
  // A second request arrives while the first run streams: it aborts the first.
  const second = await postAssist(handler, { provider: "test", modelId: "test-model", purpose: "enhance", userText: "two" });
  const secondIterator = sseEvents(second.body)[Symbol.asyncIterator]();

  const firstEvents = await readWhile(firstIterator, isTerminal);
  const terminal = firstEvents.at(-1);
  assert.equal(terminal.phase, "error");
  assert.equal(terminal.errorKind, "aborted");
  assert.equal(terminal.runId, started.runId);

  secondStream.push({ type: "done", reason: "stop", message: { role: "assistant", content: [{ type: "text", text: "two" }] } });
  const secondEvents = await readWhile(secondIterator, isTerminal);
  assert.equal(secondEvents.at(-1).phase, "done");
  assert.notEqual(secondEvents[0].runId, started.runId);

  assert.deepEqual(await (await deleteAssist(handler)).json(), { ok: true, aborted: false });
});

test("an explicit cancel (DELETE) aborts the live run", async () => {
  const live = controlledStream();
  let capturedSignal;
  const handler = createAssistRequestHandler({
    getRuntime: async () => ({
      getModel: () => model,
      streamSimple(_m, _c, options) {
        capturedSignal = options.signal;
        live.abortHook(options.signal);
        return live;
      },
    }),
  });
  const response = await postAssist(handler, { provider: "test", modelId: "test-model", purpose: "enhance", userText: "d" });
  const iterator = sseEvents(response.body)[Symbol.asyncIterator]();
  const [started] = await readWhile(iterator, (event) => event.phase === "started");
  assert.equal(started.phase, "started");
  assert.equal(capturedSignal.aborted, false);

  assert.deepEqual(await (await deleteAssist(handler)).json(), { ok: true, aborted: true });
  assert.equal(capturedSignal.aborted, true);

  const events = await readWhile(iterator, isTerminal);
  assert.equal(events.at(-1).phase, "error");
  assert.equal(events.at(-1).errorKind, "aborted");
});

test("the request's disconnect aborts the underlying model call", async () => {
  const live = controlledStream();
  let capturedSignal;
  const handler = createAssistRequestHandler({
    getRuntime: async () => ({
      getModel: () => model,
      streamSimple(_m, _c, options) {
        capturedSignal = options.signal;
        live.abortHook(options.signal);
        return live;
      },
    }),
  });
  const disconnect = new AbortController();
  const response = await handler(new Request("http://localhost/api/assist", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "test", modelId: "test-model", purpose: "enhance", userText: "d" }),
    signal: disconnect.signal,
  }));
  const iterator = sseEvents(response.body)[Symbol.asyncIterator]();
  const [started] = await readWhile(iterator, (event) => event.phase === "started");
  assert.equal(started.phase, "started");
  disconnect.abort();
  assert.equal(capturedSignal.aborted, true);
  const events = await readWhile(iterator, isTerminal);
  assert.equal(events.at(-1).errorKind, "aborted");
});

test("a run that outlives the timeout is aborted and classified as timeout", async () => {
  const handler = createAssistRequestHandler({
    timeoutMs: 30,
    getRuntime: async () => ({
      getModel: () => model,
      streamSimple(_m, _c, options) {
        return (async function* () {
          await new Promise((resolve) => options.signal.addEventListener("abort", resolve, { once: true }));
          yield { type: "error", reason: "aborted", error: { role: "assistant", content: [] } };
        })();
      },
    }),
  });
  const response = await postAssist(handler, { provider: "test", modelId: "test-model", purpose: "enhance", userText: "d" });
  const events = await readWhile(sseEvents(response.body)[Symbol.asyncIterator](), isTerminal);
  assert.equal(events.at(-1).phase, "error");
  assert.equal(events.at(-1).errorKind, "timeout");
});