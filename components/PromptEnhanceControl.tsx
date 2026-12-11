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
 * The Prompt Enhancement control beside the composer's send button (ADR 0010,
 * ticket #3): the ✦ button when idle, and while a run is live a spinner in the
 * same control slot whose click cancels the run (the partial rewrite stays in
 * the draft). The phases stay told apart without reading: an idle button, a
 * quiet spinner (no first token yet), an accent spinner that counts the
 * characters that have arrived in its label. The spinner is the repo's usual
 * arc idiom (ModelSelector's busy state); clicking a neighbour of the send
 * button keeps it one tap from the draft it rewrites.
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
    <button
      onClick={onCancel}
      title={t("chat.enhanceStop")}
      aria-label={t("chat.enhanceStop")}
      style={{
        flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
        width: controlSize, height: controlSize, padding: 0,
        background: "none", border: "none",
        borderRadius: 9,
        color: phase === "streaming" ? "var(--accent)" : "var(--text-muted)",
        cursor: "pointer",
        transition: "background 0.12s, color 0.12s",
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
    >
      <svg
        width={isMobile ? 18 : 15}
        height={isMobile ? 18 : 15}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        aria-hidden="true"
        style={{ animation: "spin 0.8s linear infinite", flexShrink: 0 }}
      >
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      </svg>
      {/* The phase and the count stay announced while the control is a spinner. */}
      <span role="status" aria-live="polite" className="sr-only">{busyLabel}</span>
    </button>
  );
}