import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelAssistRun,
  collectEnhanceContext,
  readAssistEventStream,
  type AssistContextSourceMessage,
} from "@/lib/assist-client";
import { shouldShowPredictionChips } from "@/lib/prompt-suggestion";

/**
 * The Input Prediction chips' state machine (ADR 0010): a turn in this session
 * finishes normally (running→idle) → wait one beat for the transcript to
 * settle → confirm the Settings switch and a target model → POST /api/assist
 * (purpose `suggest`) with the bounded conversation snapshot → the parsed
 * candidate sentences (lib/assist.ts's parseSuggestionTexts()) become chips
 * under the transcript's last assistant message. PiDeck's `usePromptSuggestion`,
 * ported onto pi-web's one-shot route and the same seams the enhance control
 * uses: `collectEnhanceContext()`, `readAssistEventStream()`, `cancelAssistRun()`.
 *
 * Against Prompt Enhancement (an explicit click with progress and a transient
 * error), prediction is a background feature: every failure path — the switch
 * off, no model, a turn that ended on an error or an interrupt, an empty
 * snapshot, a network or model error, a timeout, an empty prediction — is
 * logged, never surfaced in the UI. The only visible state is the chips, and
 * they go with a new running turn, a session switch or a send.
 *
 * Sending a chip goes through the session's own send path (`onSend`, the same
 * one the composer's send button lands through), so the suggestion becomes the
 * user's next message and the chips are consumed with it.
 *
 * Per-session scoping: `scopeKey` is the session's identity. Switching sessions
 * cancels the in-flight prediction (the request's abort plus `DELETE /api/assist`)
 * and shows the new session's own chips. Results are paired with the run they
 * were requested under, so a late completion from the old session never lands in
 * the new one.
 *
 * The chips survive a session switch: finished predictions are cached per
 * `scopeKey` (module state, capped), so switching away and back shows them
 * again — PiDeck solved the same problem with per-session atoms. A new running
 * turn, the model going away, or a send drops the cache entry: those make the
 * cached suggestions stale or consumed.
 *
 * Trigger frequency: a prediction is requested only on the running→idle edge —
 * after a turn in this session finishes. Merely opening or switching to a
 * session does not request one; the chips a finished turn produced are cached
 * per session+model+conversation-state, so switching away and back reuses them
 * instead of re-requesting, and a changed transcript or model re-predicts. The
 * cache is in-memory module state: it lives for the page load and is not
 * persisted, so a refresh starts clean (PiDeck ties its predictions to the
 * session and persists them; these are ephemeral).
 */

/** The beat between the turn falling idle and the snapshot: the last message can land a write after the end event (PiDeck). */
export const INPUT_PREDICTION_DELAY_MS = 300;

/** What the trigger reads from a message: pi-web's assistant replies carry `stopReason` beside the assist-client shape. */
export interface InputPredictionMessage extends AssistContextSourceMessage {
  stopReason?: string;
  /** The message's time, part of the conversation fingerprint that decides when a cached prediction is stale. */
  timestamp?: number;
}

export interface UseInputPredictionOptions {
  /** The session's identity; a change clears the chips and cancels an in-flight prediction. */
  scopeKey: string | null | undefined;
  /** The session's current model; without one no prediction is requested. */
  model: { provider: string; modelId: string } | null | undefined;
  /** True while this session's turn runs: the running→idle edge triggers a prediction. */
  turnRunning: boolean;
  /** The session's loaded messages, read at trigger time. */
  getMessages: () => readonly InputPredictionMessage[] | null | undefined;
  /** Sends a chip's text as the user's next message, the composer's send path. */
  onSend: (text: string) => void;
}

export interface UseInputPredictionResult {
  /** The parsed suggestion texts; empty means no chips. */
  texts: string[];
  /** The chips may show: predictions arrived, no turn runs and the request can resolve. */
  visible: boolean;
  /** Send one chip's text as the next message and consume the chips (the hold completion's action). */
  send: (text: string) => void;
}

/** A prediction in flight, paired with the session and cache key it was requested for. */
interface PredictionRun {
  controller: AbortController;
  scopeKey: string;
  key: string;
}

/**
 * Finished predictions, keyed by session + model + conversation state, so a
 * session switch and switch back keeps its chips (PiDeck's per-session-atom
 * idea, module state here) while a changed transcript or model re-predicts.
 * Capped: the oldest entries go first once the map outgrows the limit.
 */
const PREDICTION_CACHE_LIMIT = 50;
const predictionCache = new Map<string, readonly string[]>();

/** The cache and marker key: session, model, and a fingerprint of the last message. */
function predictionKey(scopeKey: string, model: { provider: string; modelId: string }, fingerprint: string): string {
  return `${scopeKey}\u0000${model.provider}\u0000${model.modelId}\u0000${fingerprint}`;
}

/**
 * A cheap identity for a session's conversation state: the last message's
 * timestamp and text. It changes when the transcript grows or the ending
 * changes (a new turn answered, a reply was interrupted), and is stable while
 * nothing moved, which is what makes a cached prediction reusable.
 */
function conversationFingerprint(messages: readonly InputPredictionMessage[] | null | undefined): string {
  const last = messages?.at(-1);
  if (!last) return "";
  const text = "content" in last && Array.isArray(last.content)
    ? last.content.map((block) => ("text" in block ? String(block.text) : "")).join("\n")
    : String((last as { content?: unknown }).content ?? "");
  return `${last.timestamp ?? ""}\u0000${text.slice(0, 200)}`;
}

function cachePredictions(key: string, texts: readonly string[]): void {
  predictionCache.set(key, texts);
  while (predictionCache.size > PREDICTION_CACHE_LIMIT) {
    const oldest = predictionCache.keys().next().value;
    if (oldest === undefined) break;
    predictionCache.delete(oldest);
  }
}

function cachedPredictions(key: string | null | undefined): readonly string[] {
  return key ? predictionCache.get(key) ?? [] : [];
}

function dropCachedPredictions(scopeKey: string | null | undefined): void {
  if (!scopeKey) return;
  for (const key of [...predictionCache.keys()]) {
    if (key.startsWith(`${scopeKey}\u0000`)) predictionCache.delete(key);
  }
}

/** Prediction is silent by contract: why nothing showed goes to the console, never to the UI. */
function logPrediction(message: string, detail?: unknown): void {
  console.debug("[input-prediction]", message, detail ?? "");
}

/**
 * The Settings switch, read once per page load. The opening trigger fires on
 * every session switch; without this cache each switch would spend a
 * `/api/composer-assist` GET just to learn the switch is off. A failed read
 * counts as off and is not cached, so a transient error retries next time.
 */
let settingsCache: { inputPrediction?: unknown } | null = null;
let settingsInFlight: Promise<void> | null = null;

async function loadSettings(signal?: AbortSignal): Promise<{ inputPrediction?: unknown } | null> {
  if (settingsCache) return settingsCache;
  if (!settingsInFlight) {
    settingsInFlight = (async () => {
      try {
        const response = await fetch("/api/composer-assist", { signal });
        if (response.ok) settingsCache = await response.json() as { inputPrediction?: unknown };
      } catch { /* off; not cached, so a later trigger retries */ }
      finally { settingsInFlight = null; }
    })();
  }
  await settingsInFlight;
  return settingsCache;
}

/**
 * Drop the module-level caches. Production never calls this; the hook tests
 * do, between cases, so one test's switch or cached chips do not leak into the
 * next (the caches outlive a hook instance by design).
 */
export function resetInputPredictionCaches(): void {
  settingsCache = null;
  settingsInFlight = null;
  predictionCache.clear();
}

export function useInputPrediction(options: UseInputPredictionOptions): UseInputPredictionResult {
  // A remount (or a fresh composer for the same session) picks the cached
  // chips back up instead of starting blank.
  const [texts, setTexts] = useState<string[]>(() => {
    const { scopeKey, model, getMessages } = options;
    if (!scopeKey || !model) return [];
    return [...cachedPredictions(predictionKey(scopeKey, model, conversationFingerprint(getMessages())))];
  });
  const textsRef = useRef(texts);
  textsRef.current = texts;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const runRef = useRef<PredictionRun | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevRunningRef = useRef(options.turnRunning);
  const prevScopeRef = useRef(options.scopeKey);
  /**
   * The session+model+conversation-state the prediction already went out for
   * (or was ruled out for). Set by both triggers so neither double-requests;
   * cleared when a turn runs (a new state is coming) so the next opportunity
   * predicts again. A model that resolves after the trigger ran re-fires it,
   * because its key no longer matches.
   */
  const predictedScopeRef = useRef<string | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /** Discard the in-flight prediction: the request's abort stops the read, DELETE stops the server's run. */
  const cancelInFlight = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    runRef.current = null;
    run.controller.abort();
    cancelAssistRun();
  }, []);

  const requestPrediction = useCallback(() => {
    const { scopeKey, model, getMessages } = optionsRef.current;
    if (!scopeKey || !model) return;
    const key = predictionKey(scopeKey, model, conversationFingerprint(getMessages()));
    const run: PredictionRun = { controller: new AbortController(), scopeKey, key };
    runRef.current = run;
    // runRef is the synchronous pairing marker: a cancel, a session switch or a
    // newer trigger replaces it before the first await lands, and every later
    // step of this run checks it, so a late result never lands.
    const isCurrent = () => runRef.current === run && !run.controller.signal.aborted;

    void (async () => {
      // The Settings switch is read when the trigger fires, as the enhance
      // control reads its switch when its run starts, and cached for the page.
      // A failed read counts as off; off is the user's explicit choice, so it
      // is not even logged.
      const settings = await loadSettings(run.controller.signal);
      if (!isCurrent()) return;
      if (settings?.inputPrediction !== true) {
        runRef.current = null;
        return;
      }

      // Only a conversation that just answered normally predicts: the last
      // message must be the assistant's `stopReason: "stop"` reply (an error,
      // an interrupt or a still-user message means the turn did not finish a
      // question), and the snapshot must carry a user message to continue from.
      const messages = getMessages();
      const last = messages?.at(-1);
      if (!last || last.role !== "assistant" || last.stopReason !== "stop") {
        runRef.current = null;
        logPrediction("no prediction: the turn did not end with a normal assistant reply", last?.role);
        return;
      }
      const context = collectEnhanceContext(messages);
      if (!context.length || !context.some((message) => message.role === "user")) {
        runRef.current = null;
        logPrediction("no prediction: the conversation snapshot is empty");
        return;
      }

      let response: Response;
      try {
        response = await fetch("/api/assist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: model.provider,
            modelId: model.modelId,
            purpose: "suggest",
            userText: "",
            context,
          }),
          signal: run.controller.signal,
        });
      } catch {
        if (isCurrent()) {
          runRef.current = null;
          logPrediction("the prediction request failed");
        }
        return;
      }
      if (!isCurrent()) return;

      try {
        await readAssistEventStream(response, (event) => {
          if (!isCurrent()) return;
          if (event.phase === "done") {
            runRef.current = null;
            // Belt and braces for the pairing: the run's session must still be
            // the composer's session when its result lands.
            if (run.scopeKey !== optionsRef.current.scopeKey) {
              logPrediction("the prediction landed after the session switched");
              return;
            }
            // The server parsed the model's answer into chip texts; the reader
            // validated the event's shape, so an enhance-shaped done (no texts)
            // is the protocol breach it looks like.
            if (!("texts" in event)) {
              runRef.current = null;
              logPrediction("the prediction's done event carried no texts");
              return;
            }
            const next = event.texts.filter((text) => text.trim().length > 0);
            if (!next.length) {
              // A negative result is cached too: the model answered for this
              // exact state and had nothing usable, so switching back must not
              // spend another call to learn the same thing.
              logPrediction(`the model returned ${event.texts.length} suggestions, empty after cleaning`);
              cachePredictions(run.key, []);
              return;
            }
            cachePredictions(run.key, next);
            setTexts(next);
          } else if (event.phase === "error") {
            runRef.current = null;
            logPrediction(`the prediction run failed: ${event.errorKind}`, event.message);
          }
        }, run.controller.signal);
      } catch {
        if (isCurrent() && !run.controller.signal.aborted) {
          runRef.current = null;
          logPrediction("the prediction stream failed");
        }
      }
    })();
  }, []);

  // The turn edge: a running turn clears the chips and cancels; the fall to
  // idle waits one beat for the transcript to settle, then predicts. This is
  // the only trigger: opening or switching to a session never requests one.
  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = options.turnRunning;
    if (options.turnRunning) {
      clearTimer();
      cancelInFlight();
      // The running turn makes any cached suggestion stale: drop it with the
      // chips it produced, and clear the marker so the next fall to idle marks
      // a fresh state.
      dropCachedPredictions(optionsRef.current.scopeKey);
      predictedScopeRef.current = null;
      setTexts([]);
      return;
    }
    if (wasRunning) {
      clearTimer();
      const edgeScope = optionsRef.current.scopeKey;
      const edgeModel = optionsRef.current.model;
      if (edgeScope && edgeModel) {
        predictedScopeRef.current = predictionKey(edgeScope, edgeModel, conversationFingerprint(optionsRef.current.getMessages()));
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        requestPrediction();
      }, INPUT_PREDICTION_DELAY_MS);
    }
  }, [options.turnRunning, clearTimer, cancelInFlight, requestPrediction]);

  // Switching sessions cancels the prediction the old session started (its late
  // result is paired with the old run and never lands) and shows the new
  // session's own cached chips, if it has any. Switching never requests a new
  // prediction — only a finished turn does.
  useEffect(() => {
    if (prevScopeRef.current === options.scopeKey) return;
    prevScopeRef.current = options.scopeKey;
    clearTimer();
    cancelInFlight();
    const { model, getMessages } = optionsRef.current;
    setTexts(model ? [...cachedPredictions(predictionKey(options.scopeKey!, model, conversationFingerprint(getMessages())))] : []);
  }, [options.scopeKey, clearTimer, cancelInFlight]);

  // The model going away invalidates at once: no chip outlives the model that
  // predicted it. A session switch, though, briefly resolves the model to null
  // before the new session's model loads; that transient must not drop the
  // cache, or switching back would re-request a prediction it already has. The
  // previous model and scope are tracked together so a switch (the scope
  // changed) keeps the cache, while a genuine model change or a session that
  // truly loses its model drops it.
  const prevModelRef = useRef<{ model: { provider: string; modelId: string } | null; scopeKey: string | null }>({ model: options.model ?? null, scopeKey: options.scopeKey ?? null });
  useEffect(() => {
    const model = options.model ?? null;
    const scopeKey = options.scopeKey ?? null;
    const prev = prevModelRef.current;
    const scopeChanged = prev.scopeKey !== scopeKey;
    prevModelRef.current = { model, scopeKey };

    // A different model resolved (the session's model changed): the old chips
    // belong to the old model. A switch that lands on a new session is not a
    // model change — its transient null is handled below.
    const modelChanged = model !== null && prev.model !== null
      && (prev.model.provider !== model.provider || prev.model.modelId !== model.modelId);
    // The session genuinely lost its model: the model went null while the scope
    // stayed put, so this is a real loss, not a switch's transient null.
    const lostModel = model === null && prev.model !== null && !scopeChanged;
    if (!modelChanged && !lostModel) return;

    clearTimer();
    cancelInFlight();
    dropCachedPredictions(scopeKey);
    predictedScopeRef.current = null;
    setTexts([]);
  }, [options.model, options.scopeKey, clearTimer, cancelInFlight]);

  // Unmounting lets go of the request and the timer; the draft survives in the
  // draft store either way, and the next finished turn predicts again.
  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    if (runRef.current) {
      runRef.current.controller.abort();
      cancelAssistRun();
    }
  }, []);

  const visible = shouldShowPredictionChips({
    texts,
    turnRunning: options.turnRunning,
    requestEnabled: Boolean(options.scopeKey && options.model),
  });

  const send = useCallback((text: string) => {
    // A send consumes the chips: they belong to the turn that just ended, and
    // the message it becomes starts the next one. A stale or unknown text is
    // no-ops, so a late pointer-up can never send what already went.
    if (!textsRef.current.includes(text)) return;
    dropCachedPredictions(optionsRef.current.scopeKey);
    setTexts([]);
    optionsRef.current.onSend(text);
  }, []);

  return { texts, visible, send };
}