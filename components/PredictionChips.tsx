"use client";

import { useI18n } from "@/hooks/useI18n";
import { useChipHoldGesture } from "@/hooks/useChipHoldGesture";

/**
 * How long the pointer must stay on a chip to send its suggestion. A short tap
 * fills the composer's draft instead; the hold is what guards the direct send
 * (a stray tap on the transcript must not fire the user's next message). The
 * hold's haptics — the charge train, its threshold jump and the release-confirm
 * pulses — live in lib/chip-haptics.ts and hooks/useChipHoldGesture.ts.
 */
export const PREDICTION_CHIP_HOLD_MS = 600;

const RING_RADIUS = 7;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

interface ChipProps {
  text: string;
  holdHint: string;
  onSend: (text: string) => void;
  onFill: (text: string) => void;
}

/**
 * One suggestion chip (ADR 0010, the Input Prediction revision): a pill with a
 * tap-to-fill and a Haptic Charge-and-Release hold-to-send. Around its send icon
 * a thin circular ring draws itself clockwise from the 12-o'clock position
 * (stroke-dashoffset over the circle's circumference) while the hold runs, and
 * the pill's background darkens toward the pressed tone; completing the hold
 * sends, and releasing early snaps the ring back to empty and fills the
 * composer's draft. Dragging off the chip cancels without either. Keyboard
 * Enter/Space fills, like the tap.
 */
function PredictionChip({ text, holdHint, onSend, onFill }: ChipProps) {
  const { holding, handlers } = useChipHoldGesture({ holdMs: PREDICTION_CHIP_HOLD_MS, text, onSend, onFill });

  return (
    <button
      type="button"
      dir="auto"
      title={holdHint}
      aria-label={`${text} — ${holdHint}`}
      onPointerDown={handlers.onPointerDown}
      onPointerUp={handlers.onPointerUp}
      onPointerLeave={handlers.onPointerLeave}
      onPointerCancel={handlers.onPointerCancel}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={handlers.onKeyDown}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "var(--space-8)",
        maxWidth: "100%",
        padding: "var(--space-4) var(--space-12) var(--space-4) var(--space-8)",
        background: holding ? "color-mix(in srgb, var(--accent) 16%, var(--bg-hover))" : "var(--bg-panel)",
        border: "1px solid color-mix(in srgb, var(--border) 80%, transparent)",
        borderRadius: 999,
        color: holding ? "var(--text)" : "var(--text-muted)",
        fontSize: 13,
        lineHeight: 1.4,
        cursor: "pointer",
        userSelect: "none",
        WebkitUserSelect: "none",
        touchAction: "none",
        transition: "background var(--motion-hover-out) var(--motion-ease), color var(--motion-hover-out) var(--motion-ease), border-color var(--motion-hover-out) var(--motion-ease)",
      }}
      onMouseEnter={(e) => {
        if (!holding) {
          e.currentTarget.style.background = "var(--bg-hover)";
          e.currentTarget.style.color = "var(--text)";
        }
      }}
      onMouseLeave={(e) => {
        if (!holding) {
          e.currentTarget.style.background = "var(--bg-panel)";
          e.currentTarget.style.color = "var(--text-muted)";
        }
      }}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style={{ flexShrink: 0 }}>
        {/* The track, then the progress ring: it starts at 12 o'clock
            (rotate -90) and its dash sweeps clockwise as the offset falls. */}
        <circle cx="9" cy="9" r={RING_RADIUS} fill="none" stroke="var(--border)" strokeWidth="1.5" />
        <circle
          cx="9"
          cy="9"
          r={RING_RADIUS}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={holding ? 0 : RING_CIRCUMFERENCE}
          transform="rotate(-90 9 9)"
          style={{
            // The hold draws the ring over exactly the hold's duration; an
            // early release snaps it back to empty quickly.
            transition: holding
              ? `stroke-dashoffset ${PREDICTION_CHIP_HOLD_MS}ms linear`
              : "stroke-dashoffset 120ms ease-out",
          }}
        />
        <path
          d="M5.8 9h5.4M8.9 6.6L11.3 9l-2.4 2.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text}</span>
    </button>
  );
}

interface Props {
  /** The parsed suggestion texts (lib/assist.ts's parseSuggestionTexts()). */
  texts: readonly string[];
  /** Sends one chip's text as the user's next message (the completed hold). */
  onSend: (text: string) => void;
  /** Puts one chip's text into the composer's draft (a tap). */
  onFill: (text: string) => void;
}

/**
 * Input Prediction's suggestion chips (ADR 0010): the row under the session's
 * last assistant message holding up to three pills. A tap fills the composer's
 * draft; a completed hold sends the suggestion. Rendered only while
 * useInputPrediction's chips show; sending or the next turn consumes them.
 */
export function PredictionChips({ texts, onSend, onFill }: Props) {
  const { t } = useI18n();
  const holdHint = t("chat.suggestHoldHint");

  return (
    <div
      className="prediction-chips motion-open-up"
      style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-8)", marginTop: "var(--space-12)", marginBottom: "var(--space-12)" }}
    >
      {texts.filter((text) => text.trim().length > 0).map((text, index) => (
        <PredictionChip key={`${index}-${text}`} text={text} holdHint={holdHint} onSend={onSend} onFill={onFill} />
      ))}
    </div>
  );
}