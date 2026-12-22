# 0013 — History pages are whole turns, sized by how fast the reader moves up

Older history used to load by entries: the initial read and every `before` page took `tail` visible entries (default 50). A page could end inside a turn, so the minimap's `turnsBefore` count and the loaded turns did not line up, and loading more meant clicking the "earlier turns" row, waiting for a smooth scroll to the top, and hoping the top sentinel fired — one 50-entry page per trip. Decision: history pages are **History Pages** — whole **Turn**s — and the page size follows the reader's upward speed on whichever surface is moving (chat scroll, minimap rail, phone list).

## Decision details

- **Turn paging on the server**: `buildSessionContext(..., { turns })` slices the branch by `getTurnAnchors()` over the whole branch, starting at the `turns`-th anchor counting back from the newest. A page never splits a turn; when a batch boundary falls inside a turn, the whole turn comes along, so a page can hold slightly more than the requested number of turns. `turns` wins over `tail` when both are sent; `tail` (search restore, branch reads) is unchanged. The initial session read (`sessionViewReadUrl`) asks for `turns=10`; cached reads keep any wider window already on screen.
- **Velocity-sized batches**: `lib/history-prefetch.ts` maps upward speed (px/s, sampled over the trailing 120 ms) to a batch — slow 5 turns, mid 10, fast 25. Thresholds are per surface because the units differ: chat and phone list use scroll offsets (400 / 1200 px/s), the rail uses pointer Y (300 / 900 px/s).
- **Prefetch, not just bigger pages**: a surface at mid pace or faster inside its lead from the top (chat 600 px, phone list 400 px, rail two node gaps) loads the next batch before the sentinel is reached. A finished load chains the next batch while that surface is still at mid pace; a slowdown, a downward move, a failed load, or the start of the branch stops the chain.
- **All three surfaces load**: the chat sentinel, the rail (pointer drag and wheel), and the phone list's own scroll all feed the same in-flight guard. Loads from the minimap keep the chat viewport put (scroll distance is captured and restored), and the phone list stays open. Unloaded turns still show only as the `turnsBefore` count placeholder — no ghost nodes.
- **The render window follows the load**: `visibleCount` starts at 0 and the existing layout effect raises it to every loaded row before paint, so a 10-turn first page is shown whole even when it holds more than 50 rows.

## Considered Options

- **Keep entry paging, shrink `tail` to 10.** Rejected: a 10-entry page usually holds less than one turn in agent-heavy sessions, so the minimap would gain almost nothing per load, and turns could still split.
- **Placeholder nodes for unloaded turns.** Rejected for now: the server only counts `turnsBefore`; ghost nodes need per-turn titles/previews for turns whose messages were never sent. The count placeholder plus faster loading answers the complaint without a new payload.
- **One fixed batch of 10, no velocity.** Rejected: a fast fling would still wait page by page; velocity is what makes the load feel like it keeps up with the finger.
- **Entry cap on top of turn paging.** Rejected: it reintroduces split turns for giant turns. Whole turns are the invariant; a single enormous turn loads whole.
- **Rail-only scrolling.** Rejected: the rail is a full-height ratio layout with no scroll position; drag and wheel activity on it is the rail's equivalent of scrolling, and the chat surface already scrolls.

## Consequences

- A page can return more entries than `tail` ever did when a turn is large; the only bound is the requested turn count.
- The initial read is smaller (10 turns instead of 50 visible entries), so long sessions open faster and `turnsBefore` is larger than before — the minimap now surfaces more of its "earlier turns" row on first open.
- History loading behaviour lives in three places that must agree: `lib/history-prefetch.ts` (sizing), `lib/session-reader.ts` (turn boundaries), and `components/ChatWindow.tsx` (triggers, chaining, anchoring). `docs/agents/chat-transcript.md` carries the behaviour notes.
- Velocity thresholds and leads are constants in `lib/history-prefetch.ts`; tuning them is a one-file change, and `lib/history-prefetch.test.mjs` guards the mapping.
