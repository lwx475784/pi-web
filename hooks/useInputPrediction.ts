import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelAssistRun,
  collectEnhanceContext,
  readAssistEventStream,
  type AssistContextSourceMessage,
} from "@/lib/assist-client";
import { normalizePromptSuggestion, shouldShowPromptSuggestion } from "@/lib/prompt-suggestion";

/**
 * The Input Prediction ghost's state machine (ADR 0010, ticket #4): a turn in
 * this session finishes normally (running→idle) → wait one beat for the
 * transcript to settle → confirm the Settings switch and a target model →
 * POST /api/assist (purpose `suggest`) with the bounded conversation snapshot →
 * the cleaned sentence becomes ghost text over the empty draft. PiDeck's
 * `usePromptSuggestion`, ported onto pi-web's one-shot route and the same seams
 * the enhance control uses: `collectEnhanceContext()`, `readAssistEventStream()`,
 * `cancelAssistRun()` and, to land an accepted text, `applyAssistTextToTextarea()`
 * through `onApplyText`.
 *
 * Against Prompt Enhancement (an explicit click with progress and a transient
 * error), prediction is a background feature: every failure path — the switch
 * off, no model, a turn that ended on an error or an interrupt, an empty
 * snapshot, a network or model error, a timeout, an empty prediction — is
 * logged, never surfaced in the UI. The only visible state is the ghost text,
 * and it shows over an empty draft only (`shouldShowPromptSuggestion`): typing
 * hides it without cancelling, so emptying the draft brings it back while the
 * suggestion is still valid.
 *
 * Per-session scoping: `scopeKey` is the session's identity. Switching sessions
 * (as the turn starting again, or the model going away, does too) clears the
 * current ghost and cancels the in-flight prediction (the request's abort plus
 * `DELETE /api/assist`). Results are paired with the run they were requested
 * under, so a late completion from the old session never lands in the new one.
 */

/** The beat between the turn falling idle and the snapshot: the last message can land a write after the end event (PiDeck). */
export const INPUT_PREDICTION_DELAY_MS = 300;

/** What the trigger reads from a message: pi-web's assistant replies carry `stopReason` beside the assist-client shape. */
export interface InputPredictionMessage extends AssistContextSourceMessage {
  stopReason?: string;
}

export interface UseInputPredictionOptions {
  /** The session's identity; a change clears the ghost and cancels an in-flight prediction. */
  scopeKey: string | null | undefined;
  /** The session's current model; without one no prediction is requested. */
  model: { provider: string; modelId: string } | null | undefined;
  /** True while this session's turn runs: the running→idle edge triggers a prediction. */
  turnRunning: boolean;
  /** The draft is empty: the ghost shows only then, and hides while it is not. */
  draftEmpty: boolean;
  /** The session's loaded messages, read at trigger time. */
  getMessages: () => readonly InputPredictionMessage[] | null | undefined;
  /** Lands the accepted text in the draft, as the enhance control's apply does. */
  onApplyText: (text: string) => void;
}

export interface UseInputPredictionResult {
  /** The suggestion text itself, cleaned; an empty string is no suggestion. */
  text: string;
  /** The ghost may show: a prediction arrived, the draft is empty and no turn runs. */
  visible: boolean;
  /** Put the ghost text into the draft (Tab / → / a tap; the caller carries it out). */
  accept: () => void;
  /** Drop the ghost text and cancel whatever is in flight (Esc). */
  dismiss: () => void;
}

/** A prediction in flight, paired with the session it was requested for. */
interface PredictionRun {
  controller: AbortController;
  scopeKey: string;
}

/** Prediction is silent by contract: why nothing showed goes to the console, never to the UI. */
function logPrediction(message: string, detail?: unknown): void {
  console.debug("[input-prediction]", message, detail ?? "");
}

export function useInputPrediction(options: UseInputPredictionOptions): UseInputPredictionResult {
  const [text, setText] = useState("");
  const textRef = useRef(text);
  textRef.current = text;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const runRef = useRef<PredictionRun | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevRunningRef = useRef(options.turnRunning);
  const prevScopeRef = useRef(options.scopeKey);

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

  /** Clear everything the ghost has: the pending timer, the in-flight run and the text. */
  const clear = useCallback(() => {
    clearTimer();
    cancelInFlight();
    setText("");
  }, [cancelInFlight, clearTimer]);

  const requestPrediction = useCallback(() => {
    const { scopeKey, model, getMessages } = optionsRef.current;
    if (!scopeKey || !model) return;
    const run: PredictionRun = { controller: new AbortController(), scopeKey };
    runRef.current = run;
    // runRef is the synchronous pairing marker: a cancel, a session switch or a
    // newer trigger replaces it before the first await lands, and every later
    // step of this run checks it, so a late result never lands.
    const isCurrent = () => runRef.current === run && !run.controller.signal.aborted;

    void (async () => {
      // The Settings switch is read when the trigger fires, as the enhance
      // control reads its switch when its run starts. A failed read counts as
      // off; off is the user's explicit choice, so it is not even logged.
      let settings: { inputPrediction?: unknown } | null = null;
      try {
        const response = await fetch("/api/composer-assist", { signal: run.controller.signal });
        if (response.ok) settings = await response.json() as { inputPrediction?: unknown };
      } catch { /* off */ }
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
            const next = normalizePromptSuggestion(event.text);
            if (!next) {
              logPrediction(`the model returned ${event.text.length} characters, empty after cleaning`);
              return;
            }
            setText(next);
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

  // The turn edge: a running turn clears the ghost and cancels; the fall to
  // idle waits one beat for the transcript to settle, then predicts. The first
  // render is not an edge (PiDeck's prevRunning starts at the incoming value).
  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = options.turnRunning;
    if (options.turnRunning) {
      clearTimer();
      cancelInFlight();
      setText("");
      return;
    }
    if (!wasRunning) return;
    clearTimer();
    if (!optionsRef.current.scopeKey || !optionsRef.current.model) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      requestPrediction();
    }, INPUT_PREDICTION_DELAY_MS);
  }, [options.turnRunning, clearTimer, cancelInFlight, requestPrediction]);

  // Switching sessions clears the ghost and cancels the prediction the old
  // session started; its late result is paired with the old run and never lands.
  useEffect(() => {
    if (prevScopeRef.current === options.scopeKey) return;
    prevScopeRef.current = options.scopeKey;
    clearTimer();
    cancelInFlight();
    setText("");
  }, [options.scopeKey, clearTimer, cancelInFlight]);

  // The model going away (the session lost it, or none resolves) invalidates at
  // once: no ghost outlives the model that predicted it.
  useEffect(() => {
    if (options.model) return;
    clearTimer();
    cancelInFlight();
    setText("");
  }, [options.model, clearTimer, cancelInFlight]);

  // Unmounting lets go of the request and the timer; the draft survives in the
  // draft store either way, and the next finished turn predicts again.
  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    if (runRef.current) {
      runRef.current.controller.abort();
      cancelAssistRun();
    }
  }, []);

  const visible = shouldShowPromptSuggestion({
    text,
    draftEmpty: options.draftEmpty,
    turnRunning: options.turnRunning,
    requestEnabled: Boolean(options.scopeKey && options.model),
  });

  const accept = useCallback(() => {
    const current = textRef.current;
    if (!current) return;
    // Accepting consumes the suggestion: the ghost goes, the text is the draft.
    setText("");
    optionsRef.current.onApplyText(current);
  }, []);

  return { text, visible, accept, dismiss: clear };
}