// History paging by turns, sized by how fast the reader moves toward the
// start of the transcript. The server pages by whole turns (see
// `sliceActiveBranchByTurns`); this module only decides how many turns a load
// asks for and when the next one is worth asking for early. No fetching
// happens here: ChatWindow owns the in-flight guard and the scroll anchoring.

/** Turns a fresh session read opens with. Only the initial read uses it. */
export const INITIAL_HISTORY_TURNS = 10;

export const HISTORY_BATCH_SLOW = 5;
export const HISTORY_BATCH_BASE = 10;
export const HISTORY_BATCH_FAST = 25;

/** Velocity is sampled over the trailing window of position reports. */
export const HISTORY_VELOCITY_WINDOW_MS = 120;

/** The three surfaces that can ask for older history: chat scroll, minimap rail, phone list. */
export type HistorySurface = "chat" | "rail" | "mobile";

/**
 * Upward speed thresholds, px/s, in each surface's own units: chat and
 * mobile list positions are scroll offsets, the rail's is pointer Y along
 * the rail. Below the slow bound a load stays small; past the fast bound it
 * grows to the cap.
 */
const SLOW_BOUND: Record<HistorySurface, number> = { chat: 400, rail: 300, mobile: 400 };
const FAST_BOUND: Record<HistorySurface, number> = { chat: 1200, rail: 900, mobile: 1200 };

/** How many turns a load asks for at an upward speed (px/s) on a surface. */
export function historyBatchForVelocity(surface: HistorySurface, speedPxPerSec: number): number {
  if (speedPxPerSec >= FAST_BOUND[surface]) return HISTORY_BATCH_FAST;
  if (speedPxPerSec >= SLOW_BOUND[surface]) return HISTORY_BATCH_BASE;
  return HISTORY_BATCH_SLOW;
}

/** Whether a surface's speed is at least its mid ("base") bound. */
export function isHistorySpeedAtLeastMid(surface: HistorySurface, speedPxPerSec: number): boolean {
  return speedPxPerSec >= SLOW_BOUND[surface];
}

/**
 * How far from the top of a surface a load may be asked for before the
 * sentinel is reached, in px of that surface. The rail's lead is relative to
 * its node spacing, so it takes the current gap.
 */
export function prefetchLeadPx(surface: HistorySurface, nodeGapPx?: number): number {
  if (surface === "rail") return Math.max(0, nodeGapPx ?? 0) * 2;
  return surface === "mobile" ? 400 : 600;
}

/**
 * One position report: `position` decreases as the reader moves toward the
 * older history (scrollTop, pointer Y). Speed is derived from the oldest
 * sample still inside the window, so a held still finger decays to zero
 * instead of keeping the last burst's pace.
 */
export interface HistoryPositionSample {
  time: number;
  position: number;
}

export function historyVelocityFromSamples(samples: readonly HistoryPositionSample[], now: number): number {
  const fresh = samples.filter((sample) => now - sample.time <= HISTORY_VELOCITY_WINDOW_MS);
  if (fresh.length < 2) return 0;
  const first = fresh[0];
  const last = fresh[fresh.length - 1];
  const dtMs = last.time - first.time;
  if (dtMs <= 0) return 0;
  // Upward movement decreases the position: positive speed means older.
  return ((first.position - last.position) / dtMs) * 1000;
}

/** Remembers each surface's recent positions and reports its upward speed. */
export class HistoryVelocityTracker {
  private samples = new Map<HistorySurface, HistoryPositionSample[]>();

  /** Record a position; returns the surface's current upward speed in px/s. */
  push(surface: HistorySurface, position: number, time: number): number {
    const next = [...(this.samples.get(surface) ?? []), { time, position }]
      .filter((sample) => time - sample.time <= HISTORY_VELOCITY_WINDOW_MS);
    this.samples.set(surface, next);
    return historyVelocityFromSamples(next, time);
  }

  /** The most recent speed for a surface, or 0 if it has not moved recently. */
  speed(surface: HistorySurface, now: number): number {
    return historyVelocityFromSamples(this.samples.get(surface) ?? [], now);
  }

  /** Drop all samples, e.g. after a failed load so a retry needs new movement. */
  reset(): void {
    this.samples.clear();
  }
}
