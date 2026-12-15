/**
 * Remembers which tool-call cards the user has expanded, keyed by toolCallId.
 *
 * A streaming assistant message is rendered from the streaming store, then re-rendered
 * from `messages` after `message_end`, and moves into Process details when the run
 * ends. Each of those hops remounts `ToolCallBlock`, and so does the session file's
 * read when the message's key cannot pass to its entry (lib/message-keys.ts), as in
 * a run longer than the first page; otherwise the read keeps the card mounted. Plain
 * component state would collapse a card the user just opened. Keeping the set
 * outside React lets the remounted card start expanded without threading state
 * through every message component. A choice is kept for both directions, so a
 * level that opens a failed card by default (Detailed) still lets the reader
 * collapse it: `getToolCallExpansion()` answers undefined only before a choice.
 */
const expansionChoices = new Map<string, boolean>();

/** The reader's choice for a card, undefined when they have not chosen: a level's own default decides then. */
export function getToolCallExpansion(toolCallId: string | undefined): boolean | undefined {
  return toolCallId === undefined ? undefined : expansionChoices.get(toolCallId);
}

export function isToolCallExpanded(toolCallId: string | undefined): boolean {
  return getToolCallExpansion(toolCallId) === true;
}

export function setToolCallExpanded(toolCallId: string | undefined, expanded: boolean): void {
  if (!toolCallId) return;
  expansionChoices.set(toolCallId, expanded);
}

export function clearExpandedToolCalls(): void {
  expansionChoices.clear();
}
