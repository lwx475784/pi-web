import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// The Prompt Enhancement hook (ADR 0010, ticket #3) driven without a renderer:
// a mocked fetch answers the Settings switch and streams /api/assist's SSE
// events from a body the test controls, so start / stream / cancel / error are
// checked end to end with no live provider.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { usePromptEnhance, ENHANCE_ERROR_DISMISS_MS } = await jiti.import("./usePromptEnhance.ts");

const settle = async () => { for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve)); };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const event = (phase, extra = {}) => JSON.stringify({ runId: "r1", phase, ...extra });

/**
 * A fetch stand-in: the settings switch answers `settings`; each assist POST
 * records its body and answers a fresh SSE stream the test pushes events
 * into. DELETE /api/assist (the cancel) is counted.
 */
function setupFetch({ settings = { enhanceIncludeContext: false } } = {}) {
  const restore = globalThis.fetch;
  const server = { posts: [], deletes: 0, settings, stream: null };
  globalThis.fetch = async (url, init = {}) => {
    if (url === "/api/composer-assist") return json(server.settings);
    if (url === "/api/assist" && (!init.method || init.method === "POST")) {
      server.posts.push(JSON.parse(init.body));
      let controller = null;
      const stream = new ReadableStream({
        start(source) { controller = source; },
      });
      server.stream = {
        push(...lines) {
          for (const line of lines) controller.enqueue(new TextEncoder().encode(`data: ${line}\n\n`));
        },
        close() { controller.close(); },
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

function renderEnhance(overrides = {}) {
  const applied = [];
  const options = {
    model: { provider: "test", modelId: "test-model" },
    getDraft: () => "the draft",
    getMessages: () => overrides.messages ?? [
      { role: "user", content: "old draft" },
      { role: "assistant", content: [{ type: "text", text: "an answer" }] },
    ],
    onApplyText: (text) => applied.push(text),
    ...overrides.options,
  };
  const hook = renderHook(usePromptEnhance, options);
  return { hook, applied, options };
}

test("start with an empty draft does nothing", async () => {
  const fetchMock = setupFetch();
  try {
    const { hook } = renderEnhance({ options: { getDraft: () => "   " } });
    hook.result.start();
    await settle();
    hook.flush();
    assert.equal(hook.result.state.phase, "idle");
    assert.equal(fetchMock.server.posts.length, 0);
  } finally {
    fetchMock.restore();
  }
});

test("start streams into the state and the finished rewrite replaces the draft", async () => {
  const fetchMock = setupFetch();
  try {
    const { hook, applied } = renderEnhance();
    hook.result.start();
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.state, { phase: "starting", chars: 0, error: null });

    const [post] = fetchMock.server.posts;
    assert.equal(post.provider, "test");
    assert.equal(post.modelId, "test-model");
    assert.equal(post.purpose, "enhance");
    assert.equal(post.userText, "the draft");
    assert.equal(post.context, undefined, "the context switch is off: no context");

    fetchMock.server.stream.push(event("started"), event("delta", { text: "Hello" }), event("delta", { text: " world" }));
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.state, { phase: "streaming", chars: 11, error: null });

    fetchMock.server.stream.push(event("done", { text: "Hello world" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.deepEqual(applied, ["Hello world"]);
    assert.deepEqual(hook.result.state, { phase: "idle", chars: 0, error: null });
  } finally {
    fetchMock.restore();
  }
});

test("a second click before the run's state lands does not double-run", async () => {
  const fetchMock = setupFetch();
  try {
    const { hook } = renderEnhance();
    hook.result.start();
    hook.result.start();
    await settle();
    hook.flush();
    assert.equal(fetchMock.server.posts.length, 1);
    assert.deepEqual(hook.result.state, { phase: "starting", chars: 0, error: null });
  } finally {
    fetchMock.restore();
  }
});

test("with the context switch on, the request carries the bounded snapshot", async () => {
  const fetchMock = setupFetch({ settings: { enhanceIncludeContext: true } });
  try {
    const { hook } = renderEnhance();
    hook.result.start();
    await settle();
    hook.flush();
    const [post] = fetchMock.server.posts;
    assert.deepEqual(post.context, [
      { role: "user", text: "old draft" },
      { role: "assistant", text: "an answer" },
    ]);
  } finally {
    fetchMock.restore();
  }
});

test("cancel keeps the partial in the draft, and leaves it untouched when nothing arrived", async () => {
  const fetchMock = setupFetch();
  try {
    const { hook, applied } = renderEnhance();
    hook.result.start();
    await settle();
    hook.flush();
    fetchMock.server.stream.push(event("started"), event("delta", { text: "part " }), event("delta", { text: "arrived" }));
    await settle();
    hook.flush();

    hook.result.cancel();
    await settle();
    hook.flush();
    assert.deepEqual(applied, ["part arrived"]);
    assert.deepEqual(hook.result.state, { phase: "idle", chars: 0, error: null });
    assert.equal(fetchMock.server.deletes, 1);

    // A second run cancelled before its first token applies nothing.
    fetchMock.server.posts.length = 0;
    applied.length = 0;
    hook.result.start();
    await settle();
    hook.flush();
    hook.result.cancel();
    await settle();
    hook.flush();
    assert.deepEqual(applied, []);
    assert.equal(fetchMock.server.deletes, 2);
  } finally {
    fetchMock.restore();
  }
});

test("an error surfaces its classified kind and clears itself", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const fetchMock = setupFetch();
  try {
    const { hook } = renderEnhance();
    hook.result.start();
    await settle();
    hook.flush();
    fetchMock.server.stream.push(event("error", { errorKind: "model-not-found", message: "test/test-model" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.state, { phase: "idle", chars: 0, error: "model-not-found" });

    mock.timers.tick(ENHANCE_ERROR_DISMISS_MS);
    await settle();
    hook.flush();
    assert.deepEqual(hook.result.state, { phase: "idle", chars: 0, error: null });
  } finally {
    mock.timers.reset();
    fetchMock.restore();
  }
});
test("a finished rewrite leaves the pre-run draft restorable, and restoring puts it back", async () => {
  const fetchMock = setupFetch();
  try {
    const { hook, applied } = renderEnhance();
    hook.result.start();
    await settle();
    hook.flush();
    fetchMock.server.stream.push(event("done", { text: "Hello world" }));
    fetchMock.server.stream.close();
    await settle();
    hook.flush();
    assert.equal(hook.result.restoreOriginal, "the draft");
    assert.deepEqual(applied, ["Hello world"]);

    hook.result.restore();
    await settle();
    hook.flush();
    assert.deepEqual(applied, ["Hello world", "the draft"]);
    assert.equal(hook.result.restoreOriginal, null, "restoring drops the memory");
  } finally {
    fetchMock.restore();
  }
});

test("cancelling with a partial also leaves the pre-run draft restorable; dismiss drops it", async () => {
  const fetchMock = setupFetch();
  try {
    const { hook, applied } = renderEnhance();
    hook.result.start();
    await settle();
    hook.flush();
    fetchMock.server.stream.push(event("delta", { text: "Hel" }));
    await settle();
    hook.flush();
    hook.result.cancel();
    await settle();
    hook.flush();
    assert.deepEqual(applied, ["Hel"], "the partial lands in the draft");
    assert.equal(hook.result.restoreOriginal, "the draft");

    hook.result.dismissRestore();
    await settle();
    hook.flush();
    assert.equal(hook.result.restoreOriginal, null);
    assert.deepEqual(applied, ["Hel"], "dismiss does not touch the draft");
  } finally {
    fetchMock.restore();
  }
});
