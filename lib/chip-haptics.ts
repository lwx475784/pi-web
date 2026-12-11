/**
 * Haptic Charge-and-Release for the prediction chips (see GLOSSARY.md): the
 * press phase ramps a vibration train from light to strong over the hold's
 * duration, the threshold moment lands one longer tick ("the jump"), and a
 * completed hold or a tap answers with a distinct release-confirm pulse.
 *
 * The Web Vibration API carries no amplitude channel, so intensity is expressed
 * the way the platform allows: a pulse-density ramp. Tick gaps shrink linearly
 * while tick lengths grow linearly over the hold, which reads as one smooth
 * climb in perceived intensity; the final over-length tick at the send threshold
 * is the perceptible jump that makes "full charge, then release the arrow".
 *
 * Silent degradation is the contract: every entry point here checks
 * `navigator.vibrate` and no-ops when it is missing (iOS Safari, desktops), so
 * neither the tap-to-fill nor the hold-to-send path can fail on it.
 */

/** The over-length tick at the end of the charge train: the threshold jump. */
export const CHIP_CHARGE_THRESHOLD_TICK_MS = 30;

/** The release-confirm pulse after a completed hold sends: a strong double tick. */
export const CHIP_RELEASE_CONFIRM_PATTERN: readonly number[] = [28, 45, 28];

/** The confirm pulse after a tap fills the draft: one light tick. */
export const CHIP_FILL_CONFIRM_PATTERN: readonly number[] = [16];

/** The charge train's first and last tick gap: gaps shrink linearly over the hold. */
const CHARGE_START_GAP_MS = 96;
const CHARGE_END_GAP_MS = 26;
/** The charge train's first and last tick length: ticks grow linearly over the hold. */
const CHARGE_START_TICK_MS = 8;
const CHARGE_END_TICK_MS = 18;

/**
 * The press-phase vibration pattern for a hold of `holdMs`: a tick train whose
 * gaps shrink and ticks grow linearly (a smooth ramp in perceived intensity),
 * ending with the over-length threshold tick. The train's ticks all fall inside
 * `[0, holdMs)`, and the threshold tick ends at the hold's completion, so the
 * jump and the send land on the same instant.
 */
export function chipChargePattern(holdMs: number): number[] {
  if (!(holdMs > 0)) return [];
  const trainEnd = Math.max(0, holdMs - CHIP_CHARGE_THRESHOLD_TICK_MS);
  const pattern: number[] = [];
  let t = 0;
  while (t < trainEnd) {
    const progress = trainEnd === 0 ? 1 : t / trainEnd;
    let tick = Math.round(CHARGE_START_TICK_MS + (CHARGE_END_TICK_MS - CHARGE_START_TICK_MS) * progress);
    const gap = Math.round(CHARGE_START_GAP_MS + (CHARGE_END_GAP_MS - CHARGE_START_GAP_MS) * progress);
    if (t + tick > trainEnd) tick = trainEnd - t;
    pattern.push(tick, gap);
    t += tick + gap;
  }
  pattern.push(CHIP_CHARGE_THRESHOLD_TICK_MS);
  return pattern;
}

/** Whether this platform can vibrate at all; everything else degrades silently. */
export function chipHapticsSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
}

/**
 * Runs one vibration pattern, silently doing nothing where the platform has no
 * vibration. Returns whether it ran, for tests and logs.
 */
export function vibrateChipHaptics(pattern: readonly number[]): boolean {
  if (!chipHapticsSupported() || pattern.length === 0) return false;
  navigator.vibrate(pattern as number[] | number);
  return true;
}

/** Cuts a running charge train short without any confirm pulse (a cancelled hold). */
export function stopChipHaptics(): void {
  if (!chipHapticsSupported()) return;
  navigator.vibrate(0);
}