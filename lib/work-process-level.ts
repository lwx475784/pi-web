/**
 * The Work Process Level: how much of a turn's process the transcript shows,
 * a reading preference kept per browser (localStorage), never in the session.
 *
 * - **simple**: the conversation and its results; the process rows are hidden.
 * - **standard**: the process rows fold into one Process details group, and
 *   their thinking stays hidden inside it.
 * - **detailed**: every process row stands on its own, and a failed tool card
 *   starts expanded.
 *
 * The level only decides what the chat renders: it never touches the session
 * data or the event stream, so switching it mid-run takes effect at once.
 */
export type WorkProcessLevel = "simple" | "standard" | "detailed";

export const WORK_PROCESS_LEVEL_STORAGE_KEY = "pi-work-process-level";

export const WORK_PROCESS_LEVEL_DEFAULT: WorkProcessLevel = "standard";

/** A stored value; anything unrecognized is the default, as with every stored choice. */
export function parseWorkProcessLevel(raw: string | null): WorkProcessLevel {
  return raw === "simple" || raw === "standard" || raw === "detailed" ? raw : WORK_PROCESS_LEVEL_DEFAULT;
}

/** What a level does to a turn's process rows, as the chat's rendering reads it. */
export interface WorkProcessRendering {
  /** The process rows render at all. Simple hides them; a search hit reveals its turn's again. */
  showProcessRows: boolean;
  /** The process rows fold into one Process details group instead of standing as rows. */
  foldProcessRows: boolean;
  /** Thinking blocks are hidden inside the process rows. */
  hideThinking: boolean;
  /** A failed tool card starts expanded, until the reader chooses otherwise. */
  expandFailedToolCalls: boolean;
}

export function getWorkProcessRendering(level: WorkProcessLevel): WorkProcessRendering {
  switch (level) {
    case "simple":
      return { showProcessRows: false, foldProcessRows: true, hideThinking: false, expandFailedToolCalls: false };
    case "detailed":
      return { showProcessRows: true, foldProcessRows: false, hideThinking: false, expandFailedToolCalls: true };
    default:
      return { showProcessRows: true, foldProcessRows: true, hideThinking: true, expandFailedToolCalls: false };
  }
}
