import type { AssistContextMessage, AssistErrorKind, AssistRunEvent } from "./assist";
import { replaceTextareaRange } from "./composer-textarea";

/**
 * The browser half of composer assist (ADR 0010): reading the one-shot
 * completion route's SSE events, the state machine behind the Prompt
 * Enhancement control, the bounded context snapshot the client assembles, and
 * the apply-to-draft edit both composer assist features land through. Ticket
 * #4 (Input Prediction) reuses the SSE reader and the context snapshot; its
 * suggestion chips render under the transcript and send through the session's
 * own send path, so no composer key arbitration belongs to them.
 *
 * The server (lib/assist.ts) stays the authority on the contract: the system
 * prompts, the error taxonomy and the context bounding all live there. The
 * constants and event shapes here are type imports or mirrors of it, never a
 * second definition of the request body.
 */

/**
 * The client-side pre-trim of the context snapshot, mirroring
 * ASSIST_CONTEXT_MAX_MESSAGES in lib/assist.ts: the client only keeps the
 * payload small; the server re-bounds what it receives (message count and
 * ASSIST_CONTEXT_MAX_CHARS characters, dropping from the front).
 */
export const ENHANCE_CONTEXT_CLIENT_MAX_MESSAGES = 12;

/**
 * What a context snapshot reads from: the shape of pi-web's `AgentMessage`
 * this module needs (a role and a content), so the client bundle never
 * imports lib/types for it. Tool results, custom messages and bash executions
 * carry other shapes and are skipped by role.
 */
export interface AssistContextSourceMessage {
  role: string;
  content?: unknown;
}

/** The body text of a message's content: a string as it is, text blocks joined; anything else, none. */
function assistBodyText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "object" && block !== null) {
      const candidate = block as { type?: unknown; text?: unknown };
      if (candidate.type === "text" && typeof candidate.text === "string") parts.push(candidate.text);
    }
  }
  return parts.join("\n");
}

/**
 * Assemble the context snapshot for one enhance request: the newest
 * ENHANCE_CONTEXT_CLIENT_MAX_MESSAGES user/assistant messages, body text only,
 * oldest first, in conversation order. Empty messages drop out; the server's
 * bounding (lib/assist.ts) has the final say on the character budget.
 */
export function collectEnhanceContext(messages: readonly AssistContextSourceMessage[] | null | undefined): AssistContextMessage[] {
  const kept: AssistContextMessage[] = [];
  for (const message of messages ?? []) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = assistBodyText(message.content).trim();
    if (!text) continue;
    kept.push({ role: message.role, text });
  }
  return kept.slice(-ENHANCE_CONTEXT_CLIENT_MAX_MESSAGES);
}

// ---------------------------------------------------------------------------
// The Prompt Enhancement run's state machine
// ---------------------------------------------------------------------------

/** What the control shows: idle (the ✦ button), starting (no first token), streaming (progress + count). */
export type EnhanceRunPhase = "idle" | "starting" | "streaming";

export interface EnhanceRunState {
  phase: EnhanceRunPhase;
  /** Characters of the rewrite that have arrived in this run; progress feedback. */
  chars: number;
  /** The classified error of the last failed run, for the transient message; null when there is none. */
  error: AssistErrorKind | null;
}

export type EnhanceRunAction =
  /** The ✦ was clicked and a request is going out. */
  | { type: "begin" }
  /** The stop control was clicked; the caller has already kept or dropped the partial. */
  | { type: "cancel" }
  /** One SSE event of the live run. */
  | { type: "assistEvent"; event: AssistRunEvent }
  /** The transient error message's time is up. */
  | { type: "clearError" };

export function initialEnhanceRunState(): EnhanceRunState {
  return { phase: "idle", chars: 0, error: null };
}

/**
 * The run state machine. Events of a run that is no longer current (a cancel
 * already reset it) land on an idle state and are ignored, so a late delta or
 * a server-side abort can never resurrect a finished run. An `aborted` error
 * is a stop, not a failure: it resets without an error message.
 */
export function reduceEnhanceRunState(state: EnhanceRunState, action: EnhanceRunAction): EnhanceRunState {
  switch (action.type) {
    case "begin":
      return state.phase === "idle" ? { phase: "starting", chars: 0, error: null } : state;
    case "cancel":
      return state.phase === "idle" ? state : { phase: "idle", chars: 0, error: null };
    case "clearError":
      return state.error === null ? state : { ...state, error: null };
    case "assistEvent": {
      const event = action.event;
      switch (event.phase) {
        case "started":
          return state.phase === "idle" ? { phase: "starting", chars: 0, error: null } : state;
        case "delta":
          return state.phase === "idle" ? state : { ...state, phase: "streaming", chars: state.chars + event.text.length };
        case "done":
          return { phase: "idle", chars: 0, error: null };
        case "error":
          return { phase: "idle", chars: 0, error: event.errorKind === "aborted" ? null : event.errorKind };
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Reading one run's SSE events, and cancelling it
// ---------------------------------------------------------------------------

function isAssistRunEvent(value: unknown): value is AssistRunEvent {
  if (typeof value !== "object" || value === null) return false;
  const event = value as { runId?: unknown; phase?: unknown };
  if (typeof event.runId !== "string" || !event.runId) return false;
  switch (event.phase) {
    case "started":
      return true;
    case "done": {
      // An enhance run's done carries the rewrite text; a suggest run's carries
      // the parsed chip texts. Either shape must be whole to count as a run.
      const done = value as { text?: unknown; texts?: unknown };
      if (done.texts !== undefined) {
        return Array.isArray(done.texts) && done.texts.every((item) => typeof item === "string");
      }
      return typeof done.text === "string";
    }
    case "delta":
      return typeof (value as { text?: unknown }).text === "string";
    case "error":
      return typeof (value as { errorKind?: unknown }).errorKind === "string"
        && typeof (value as { message?: unknown }).message === "string";
    default:
      return false;
  }
}

/** A failure of the request itself (network, a non-stream reply): classified like a server error. */
export function assistTransportError(message: string): AssistRunEvent {
  return { runId: "", phase: "error", errorKind: "protocol", message };
}

/**
 * Consume one /api/assist response, forwarding each well-formed event. The
 * route answers a rejected request (a bad body, no content type) with a JSON
 * `{ error, errorKind }` instead of a stream; that becomes one error event of
 * its own kind, so no failure is ever silent. Ends at the terminal event or
 * when the stream closes; `signal` ends the read when the run is cancelled.
 */
export async function readAssistEventStream(response: Response, onEvent: (event: AssistRunEvent) => void, signal?: AbortSignal): Promise<void> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    let errorKind: AssistErrorKind = "invalid-request";
    let message = `HTTP ${response.status}`;
    try {
      const body = await response.json() as { error?: unknown; errorKind?: unknown };
      if (typeof body.error === "string") message = body.error;
      if (typeof body.errorKind === "string") errorKind = body.errorKind as AssistErrorKind;
    } catch { /* the status alone stands */ }
    onEvent({ runId: "", phase: "error", errorKind, message });
    return;
  }
  if (!response.body) {
    onEvent(assistTransportError("the response carried no body"));
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trimEnd();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line.startsWith("data:")) continue;
        const payload = line.slice("data:".length).trim();
        if (!payload) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }
        if (!isAssistRunEvent(parsed)) continue;
        onEvent(parsed);
        if (parsed.phase === "done" || parsed.phase === "error") return;
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Stop the server's live run. Fire-and-forget: the caller has already reset
 * its own state, and a DELETE that reaches no run (already finished, or one
 * another tab started) is not a failure anyone sees.
 */
export function cancelAssistRun(): void {
  void fetch("/api/assist", { method: "DELETE" }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// The apply-to-draft edit (the enhance control's landing seam)
// ---------------------------------------------------------------------------

/**
 * Replace the draft with assist text as one undoable edit, the caret at the
 * end — the same edit an extension's `setEditorText()` makes, so undo returns
 * to what the person had typed. The caller then grows and focuses the box, as
 * typing does.
 */
export function applyAssistTextToTextarea(textarea: HTMLTextAreaElement, text: string): void {
  textarea.setSelectionRange(0, textarea.value.length);
  replaceTextareaRange(textarea, 0, textarea.value.length, text);
}