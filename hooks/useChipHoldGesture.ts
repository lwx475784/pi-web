"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CHIP_FILL_CONFIRM_PATTERN,
  CHIP_RELEASE_CONFIRM_PATTERN,
  chipChargePattern,
  stopChipHaptics,
  vibrateChipHaptics,
} from "@/lib/chip-haptics";

/**
 * The prediction chip's Haptic Charge-and-Release gesture (see GLOSSARY.md and
 * lib/chip-haptics.ts): press-and-hold starts the charge train and a timer at
 * the hold's duration; completing the hold sends and answers with the
 * release-confirm pulse; releasing early was a tap, which fills the draft and
 * answers with the lighter fill-confirm pulse; dragging off or a system
 * interrupt cancels with the train cut short and no pulse — the ring's snap-back
 * already signals the cancel unambiguously, and a cancel is often an exploratory
 * gesture (a scroll starting on the chip) that should not buzz.
 *
 * The gesture is also the chips' only pointer contract: a plain tap never sends
 * (the hold guards the direct send), and keyboard Enter/Space fills, like the tap.
 * Everything degrades silently where `navigator.vibrate` is missing.
 */
export interface UseChipHoldGestureOptions {
  /** The hold duration after which the press sends. */
  holdMs: number;
  /** The chip's text: what a completed hold sends and a tap fills. */
  text: string;
  /** Sends the text as the user's next message (the hold completion's action). */
  onSend: (text: string) => void;
  /** Puts the text into the composer's draft (the tap's action). */
  onFill: (text: string) => void;
}

export interface UseChipHoldGestureResult {
  /** Whether the press is mid-charge: drives the ring and the pressed tone. */
  holding: boolean;
  /** Pointer and keyboard handlers for the chip's button. */
  handlers: {
    onPointerDown: (event: { preventDefault: () => void }) => void;
    onPointerUp: () => void;
    onPointerLeave: () => void;
    onPointerCancel: () => void;
    onKeyDown: (event: { key: string; preventDefault: () => void }) => void;
  };
}

export function useChipHoldGesture(options: UseChipHoldGestureOptions): UseChipHoldGestureResult {
  const [holding, setHolding] = useState(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const clearTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const press = useCallback(() => {
    if (holdTimerRef.current !== null) return;
    const { holdMs, text, onSend } = optionsRef.current;
    setHolding(true);
    // The charge train starts with the press; its last tick ends at holdMs, the
    // instant the send fires, so the jump and the arrow land together.
    vibrateChipHaptics(chipChargePattern(holdMs));
    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      setHolding(false);
      vibrateChipHaptics(CHIP_RELEASE_CONFIRM_PATTERN);
      onSend(text);
    }, holdMs);
  }, []);

  /** A release before the hold completed was a tap: fill the draft, confirm it. */
  const releaseAsTap = useCallback(() => {
    const wasHolding = holdTimerRef.current !== null;
    clearTimer();
    setHolding(false);
    if (!wasHolding) return;
    vibrateChipHaptics(CHIP_FILL_CONFIRM_PATTERN);
    optionsRef.current.onFill(optionsRef.current.text);
  }, [clearTimer]);

  /** Dragged off or interrupted: cut the train, no pulse (the ring snaps back). */
  const cancelPress = useCallback(() => {
    clearTimer();
    setHolding(false);
    stopChipHaptics();
  }, [clearTimer]);

  const onKeyDown = useCallback((event: { key: string; preventDefault: () => void }) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    // Only a hold already in progress has a train to cut; a plain keyboard fill
    // must not buzz a stop into nothing.
    if (holdTimerRef.current !== null) cancelPress();
    vibrateChipHaptics(CHIP_FILL_CONFIRM_PATTERN);
    optionsRef.current.onFill(optionsRef.current.text);
  }, [cancelPress]);

  // Unmounting mid-charge must not leave the send firing into a gone composer.
  useEffect(() => () => {
    if (holdTimerRef.current !== null) clearTimeout(holdTimerRef.current);
  }, []);

  return {
    holding,
    handlers: {
      onPointerDown: (event) => {
        // The hold is the gesture; the browser's own click, selection and touch
        // behaviours (scroll, long-press menu) stand aside for it.
        event.preventDefault();
        press();
      },
      onPointerUp: releaseAsTap,
      onPointerLeave: cancelPress,
      onPointerCancel: cancelPress,
      onKeyDown,
    },
  };
}