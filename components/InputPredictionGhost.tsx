"use client";

import { useI18n } from "@/hooks/useI18n";

interface Props {
  /** The normalized suggestion text (lib/prompt-suggestion.ts). */
  text: string;
  /** A phone keyboard has no Tab or →: the keycap hint is a desktop affordance. */
  isMobile: boolean;
  /** Tab, → or a tap on the ghost puts the text into the draft. */
  onAccept: () => void;
}

/**
 * Input Prediction's ghost text (ADR 0010, ticket #4): the suggested sentence
 * drawn over the empty draft, aligned to the caret as if typed, in the dimmest
 * text tone. It is a visual layer only — the draft and the undo history are
 * untouched, and while it shows the placeholder stands aside — and tapping it
 * accepts (the phone's accept path; a keyboard uses Tab / → through
 * `composerKeyAction()`). PiDeck's `.composer-ghost`, reduced to pi-web's
 * textarea.
 */
export function InputPredictionGhost({ text, isMobile, onAccept }: Props) {
  const { t } = useI18n();
  const label = t("chat.suggestAccept");

  return (
    <div
      role={isMobile ? "button" : undefined}
      aria-label={label}
      title={isMobile ? label : undefined}
      onClick={isMobile ? onAccept : undefined}
      dir="auto"
      className="chat-prediction-ghost"
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        overflow: "hidden",
        color: "var(--text-dim)",
        fontSize: "var(--chat-content-font-size, 14px)",
        lineHeight: 1.6,
        fontFamily: "inherit",
        // A keyboard accepts with Tab / → through composerKeyAction(): the ghost
        // stays a visual layer there and lets clicks reach the textarea. A phone
        // has no such keys, so the ghost itself is the tap target that accepts.
        pointerEvents: isMobile ? "auto" : "none",
        cursor: isMobile ? "pointer" : undefined,
        userSelect: "none",
      }}
    >
      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text}</span>
      {!isMobile && (
        <kbd
          style={{
            flexShrink: 0,
            marginTop: 4,
            padding: "0 4px",
            border: "1px solid var(--border)",
            borderRadius: 4,
            fontSize: 10,
            lineHeight: "14px",
            color: "var(--text-muted)",
          }}
        >
          Tab
        </kbd>
      )}
    </div>
  );
}