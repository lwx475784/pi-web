/**
 * Input Prediction's pure policy (ADR 0010, ticket #4): the model's completion
 * text cleaned into ghost text, and the rule for when the ghost shows. Ported
 * from PiDeck's `src/renderer/src/utils/promptSuggestion.ts`; React-free so the
 * rules have a regression seam. The accept/dismiss keys are not here: they are
 * key arbitration against the composer's popup menus, which `lib/composer-keys.ts`
 * owns (an open completion menu with a selection keeps Tab for itself, exactly
 * as it does for the enhance control).
 */

/** The ghost's hard cap: one sentence is enough; a longer answer clips by code point (PiDeck's PROMPT_SUGGESTION_MAX_CHARS). */
export const PROMPT_SUGGESTION_MAX_CHARS = 200;

const WRAPPING_QUOTES = /^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g;
/** The model occasionally adds a list marker or a number ("1. ", "- "); it is not content to type. */
const LEADING_MARKER = /^(?:[-*•]\s+|\d+[.、)]\s+)/;

/**
 * The model's output → displayable ghost text. Models often break "one
 * sentence only": quotes, newlines, numbering, several clauses. Keep the first
 * line, drop a leading marker and wrapping quotes, cut at an explicit
 * second sentence on the same line, then clip to the cap by code point so a
 * clip never splits a surrogate pair.
 */
export function normalizePromptSuggestion(raw: string): string {
  const firstLine = raw.trim().split(/\r?\n/, 1)[0] ?? "";
  let text = firstLine.trim().replace(LEADING_MARKER, "").replace(WRAPPING_QUOTES, "").trim();
  // Several sentences on one line: keep the first (a sentence end followed by more text).
  const sentenceEnd = text.search(/[。！？!?]\s*[^\s。！？!?]/);
  if (sentenceEnd >= 0) text = text.slice(0, sentenceEnd + 1).trim();
  text = text.replace(/\s+/g, " ").trim();
  if (text.length <= PROMPT_SUGGESTION_MAX_CHARS) return text;
  let clipped = text.slice(0, PROMPT_SUGGESTION_MAX_CHARS);
  // A clip ending on a high surrogate steps back one, never rendering a replacement character.
  if (/[\uD800-\uDBFF]$/.test(clipped)) clipped = clipped.slice(0, -1);
  return clipped.trimEnd();
}

export interface PromptSuggestionViewInput {
  /** The cleaned suggestion text; an empty string is no displayable content. */
  text: string;
  /** The draft is empty: typing hides the ghost (keeping the text) without cancelling the prediction. */
  draftEmpty: boolean;
  /** A turn is running: the ghost waits for the next finished turn. */
  turnRunning: boolean;
  /** The switch, the target model and the session identity all resolve: anything missing hides it. */
  requestEnabled: boolean;
}

/**
 * Whether the ghost shows. Trim, not length: the model occasionally answers
 * whitespace only (a protocol breach), which would draw an empty ghost.
 */
export function shouldShowPromptSuggestion(input: PromptSuggestionViewInput): boolean {
  return input.requestEnabled && input.text.trim().length > 0 && input.draftEmpty && !input.turnRunning;
}