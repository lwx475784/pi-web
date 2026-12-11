# 0010 — Prompt Enhancement and Input Prediction call the model in the web server, not through a session

Ported from PiDeck (`ayuayue/PiDeck`): **Prompt Enhancement** rewrites the composer's draft with a one-shot model call, and **Input Prediction** suggests the user's next sentence as ghost text after a turn ends. Both need a model completion that is not part of any agent session's timeline.

## Decision

Both features call the model **in-process in the Next.js server** as a one-shot streaming completion (the same shape as session-title generation): the server builds a `ModelRuntime`, runs a single streamed completion, and streams deltas to the browser over an SSE route. The client sends the session's current `provider`/`modelId`; the server validates it and owns the system prompts — the browser can never inject system instructions.

Discipline carried over from PiDeck's sidecar contract:

- one-shot text completion only: no session files, no tool calls, no agent timeline;
- a bounded context snapshot (at most 12 messages / 16 000 chars, body text only, no tool or system messages) when context is enabled;
- every run is cancelable; a new run aborts the previous one.

## Considered Options

- **A resident sidecar process (PiDeck's shape).** PiDeck needs it because its Electron main process pays ~1 s of cold start per call. Pi Web's server is already a long-lived Node process holding the pi SDK, so the sidecar would add a protocol, a lifecycle, and a crash path for nothing.
- **Routing through an `AgentSession`.** Rejected: it would write into (or borrow) the session timeline, and the feature must not perturb what the agent sees.
- **Hand-rolled provider HTTP.** Rejected: providers differ in protocol; model calling is pi's job.

## Consequences

- The server gains a second reason to build a `ModelRuntime` outside a session; the shared-runtime helper already exists for provider listings, so this follows an established pattern rather than creating one.
- Input Prediction spends one model call per finished turn; it therefore defaults to **off**, with its own switch in Settings › General. Prompt Enhancement is an explicit click and defaults to on.