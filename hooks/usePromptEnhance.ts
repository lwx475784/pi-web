import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  cancelAssistRun,
  collectEnhanceContext,
  initialEnhanceRunState,
  readAssistEventStream,
  reduceEnhanceRunState,
  type AssistContextSourceMessage,
  type EnhanceRunState,
} from "@/lib/assist-client";

/**
 * The Prompt Enhancement control's state machine (ADR 0010, ticket #3): click
 * the ✦ → capture the draft and the session's model → POST /api/assist with
 * the bounded context snapshot when the Settings switch is on → stream the
 * rewrite back → replace the draft, caret at the end. PiDeck's
 * `usePromptEnhance`, ported to pi-web's one-shot route: the run's phases and
 * the cancel semantics live in `lib/assist-client.ts`'s reducer, which is
 * also what its tests drive; this hook only wires fetch, the draft and the
 * Settings switch.
 *
 * One run at a time: while a run is live the control is a spinner whose click
 * cancels, and `start` ignores a second call. Cancelling keeps whatever arrived in the
 * draft (the run's text so far), or leaves the draft untouched when nothing
 * arrived; the server's live run is stopped with DELETE /api/assist. A run
 * that ends `aborted` on its own (another request replaced it server-side)
 * resets quietly, as a stop does.
 *
 * Restore: every run that changes the draft (a finished rewrite, or a cancel
 * with a partial) remembers the draft as it was before the run, and the
 * composer offers a one-click restore of it. The memory is dropped by a new
 * run (which captures its own before-state), by restoring, by sending, by
 * clearing the draft, and by switching sessions.
 */

/** How long a classified error message stays near the composer before it clears itself. */
export const ENHANCE_ERROR_DISMISS_MS = 8000;

export interface UsePromptEnhanceOptions {
  /** The session's current model; without one the control stays disabled and start does nothing. */
  model: { provider: string; modelId: string } | null | undefined;
  /** The composer's current draft, captured when the run starts. */
  getDraft: () => string;
  /** The session's loaded messages, read when the run starts and the context switch is on. */
  getMessages: () => readonly AssistContextSourceMessage[] | null | undefined;
  /** Lands the finished (or, on cancel, the partial) text in the draft. */
  onApplyText: (text: string) => void;
}

export interface UsePromptEnhanceResult {
  state: EnhanceRunState;
  start: () => void;
  cancel: () => void;
  /** The draft as it was before the last draft-changing run, or null when nothing is restorable. */
  restoreOriginal: string | null;
  /** Puts the remembered draft back (one undoable edit) and drops the memory. */
  restore: () => void;
  /** Drops the memory without touching the draft (send, clear, session switch). */
  dismissRestore: () => void;
}

export function usePromptEnhance(options: UsePromptEnhanceOptions): UsePromptEnhanceResult {
  const [state, dispatch] = useReducer(reduceEnhanceRunState, undefined, initialEnhanceRunState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const controllerRef = useRef<AbortController | null>(null);
  const accumulatedRef = useRef("");
  /** The draft as it was when the live run started: what a cancel restores. */
  const draftBeforeRunRef = useRef("");
  const [restoreOriginal, setRestoreOriginal] = useState<string | null>(null);
  const restoreRef = useRef(restoreOriginal);
  restoreRef.current = restoreOriginal;

  // The error message is transient: it clears itself after a while.
  useEffect(() => {
    if (state.error === null) return;
    const timer = setTimeout(() => dispatch({ type: "clearError" }), ENHANCE_ERROR_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [state.error]);

  // Unmounting lets go of the request without applying anything: the composer
  // is gone, and its draft survives in the draft store either way.
  useEffect(() => () => { controllerRef.current?.abort(); }, []);

  const start = useCallback(() => {
    const { model, getDraft, getMessages, onApplyText } = optionsRef.current;
    // controllerRef is the synchronous "a run is live" marker: set here before
    // the first await, so a second click in the same tick cannot double-run
    // even before the re-render lands.
    if (controllerRef.current || stateRef.current.phase !== "idle" || !model) return;
    const draft = getDraft();
    if (!draft.trim()) return;

    const controller = new AbortController();
    controllerRef.current = controller;
    accumulatedRef.current = "";
    draftBeforeRunRef.current = draft;
    dispatch({ type: "begin" });

    void (async () => {
      // The Settings switch is read when the run starts, so toggling it during
      // a run does not change that request. A failed read counts as off: the
      // switch decides context, not whether the enhancement runs.
      let includeContext = false;
      try {
        const settings = await fetch("/api/composer-assist", { signal: controller.signal })
          .then((response) => (response.ok ? response.json() : null)) as { enhanceIncludeContext?: unknown } | null;
        includeContext = settings?.enhanceIncludeContext === true;
      } catch { /* off */ }
      if (controllerRef.current !== controller || controller.signal.aborted) return;

      const context = includeContext ? collectEnhanceContext(getMessages()) : undefined;
      let response: Response;
      try {
        response = await fetch("/api/assist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: model.provider,
            modelId: model.modelId,
            purpose: "enhance",
            userText: draft,
            ...(context && context.length ? { context } : {}),
          }),
          signal: controller.signal,
        });
      } catch {
        // The request itself never reached the server: a classified failure,
        // not a silent nothing.
        if (controllerRef.current === controller) {
          dispatch({ type: "assistEvent", event: { runId: "", phase: "error", errorKind: "protocol", message: "the assist request failed" } });
        }
        return;
      }
      if (controllerRef.current !== controller) return;

      try {
        await readAssistEventStream(response, (event) => {
          if (controllerRef.current !== controller) return;
          if (event.phase === "delta") accumulatedRef.current += event.text;
          dispatch({ type: "assistEvent", event });
          if (event.phase === "done") {
            controllerRef.current = null;
            // The draft is replaced by the rewrite; an empty rewrite keeps what
            // was typed. A suggest run's done (no text) is not this hook's.
            if ("text" in event && event.text) {
              setRestoreOriginal(draft);
              onApplyText(event.text);
            }
          } else if (event.phase === "error") {
            controllerRef.current = null;
          }
        }, controller.signal);
      } catch {
        // The stream broke mid-run and no terminal event arrived.
        if (controllerRef.current === controller && !controller.signal.aborted) {
          dispatch({ type: "assistEvent", event: { runId: "", phase: "error", errorKind: "protocol", message: "the assist stream failed" } });
        }
      }
    })();
  }, []);

  const cancel = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controllerRef.current = null;
    controller.abort();
    cancelAssistRun();
    // The draft keeps what arrived; nothing arriving leaves it untouched.
    const partial = accumulatedRef.current;
    accumulatedRef.current = "";
    dispatch({ type: "cancel" });
    if (partial) {
      setRestoreOriginal(draftBeforeRunRef.current);
      optionsRef.current.onApplyText(partial);
    }
  }, []);

  const restore = useCallback(() => {
    const original = restoreRef.current;
    if (original === null) return;
    setRestoreOriginal(null);
    optionsRef.current.onApplyText(original);
  }, []);

  const dismissRestore = useCallback(() => {
    setRestoreOriginal(null);
  }, []);

  return { state, start, cancel, restoreOriginal, restore, dismissRestore };
}