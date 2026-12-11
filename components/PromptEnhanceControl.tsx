"use client";

import { useI18n } from "@/hooks/useI18n";
import type { EnhanceRunPhase } from "@/lib/assist-client";

interface Props {
  phase: EnhanceRunPhase;
  /** Characters of the rewrite that have arrived; the streaming state's progress feedback. */
  chars: number;
  /** The draft is empty or a run is active: the ✦ button cannot start. */
  disabled: boolean;
  isMobile: boolean;
  controlSize: number;
  onStart: () => void;
  onCancel: () => void;
}

/**
 * The Prompt Enhancement control in the composer's bottom bar (ADR 0010,
 * ticket #3): the ✦ button when idle, and while a run is live a pill that
 * says the rewrite is under way, counts the characters that have arrived, and
 * offers the stop control. The three states are told apart without reading:
 * a button, a quiet pill, a pulsing pill with a count. PiDeck's
 * PromptEnhanceControls, reduced to pi-web's bar buttons.
 */
export function PromptEnhanceControl({ phase, chars, disabled, isMobile, controlSize, onStart, onCancel }: Props) {
  const { t } = useI18n();

  if (phase === "idle") {
    return (
      <button
        onClick={onStart}
        disabled={disabled}
        title={t("chat.enhanceStart")}
        aria-label={t("chat.enhanceStart")}
        style={{
          flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
          width: controlSize, height: controlSize, padding: 0,
          background: "none", border: "none",
          borderRadius: 9,
          color: "var(--text-muted)",
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.4 : 1,
          transition: "background 0.12s, color 0.12s",
        }}
        onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.background = "var(--bg-hover)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
      >
        <svg width={isMobile ? 18 : 15} height={isMobile ? 18 : 15} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 2.6l2.2 6.2 6.2 2.2-6.2 2.2-2.2 6.2-2.2-6.2-6.2-2.2 6.2-2.2z" />
          <path d="M19.2 15.4l.9 2.5 2.5.9-2.5.9-.9 2.5-.9-2.5-2.5-.9 2.5-.9z" />
        </svg>
      </button>
    );
  }

  const busyLabel = phase === "starting"
    ? t("chat.enhanceRewriting")
    : `${t("chat.enhanceRewriting")} · ${t("chat.enhanceChars", { count: chars })}`;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        flexShrink: 1, minWidth: 0,
        display: "flex", alignItems: "center", gap: 4,
        height: controlSize,
        padding: "0 2px 0 10px",
        background: "var(--bg-hover)",
        borderRadius: 9,
      }}
    >
      <span
        style={{
          minWidth: 0,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          fontSize: 12,
          color: phase === "streaming" ? "var(--accent)" : "var(--text-muted)",
          animation: phase === "streaming" ? "pulse 1.4s ease-in-out infinite" : undefined,
        }}
      >
        {busyLabel}
      </span>
      <button
        onClick={onCancel}
        title={t("chat.enhanceStop")}
        aria-label={t("chat.enhanceStop")}
        style={{
          flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
          width: controlSize - 8, height: controlSize - 8, padding: 0,
          background: "none", border: "none",
          borderRadius: 7,
          color: "var(--text)",
          cursor: "pointer",
          transition: "background 0.12s",
        }}
        onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-panel)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
          <rect x="1" y="1" width="8" height="8" rx="1.5" />
        </svg>
      </button>
    </div>
  );
}