"use client";

// Shared pieces of the live examiner (hands-free Part 1 / Part 3), used by the mock test and by
// Part 1 / Part 3 practice: the status line screen readers hear ("Your turn" / "Got it"), the
// panel while the learner answers (timer, mic level, Done / Hold on with keys D / H), the
// "We can't hear you" retry, and the option toggle.

import { useEffect, useRef } from "react";
import { Icon } from "@/components/icon";
import { MAX_ANSWER_SECONDS, formatSecs } from "@/lib/use-recorder";
import type { LiveTurn } from "@/lib/use-live-turn";
import { useI18n } from "@/lib/i18n";

const bigBtn: React.CSSProperties = { borderRadius: "var(--ds-radius-full)", padding: "0 26px", height: 56 };

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string; disabled?: boolean }) {
  return (
    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: disabled ? "default" : "pointer", minHeight: 44, opacity: disabled ? 0.7 : 1 }}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        style={{ width: 20, height: 20, marginTop: 2, flex: "none", accentColor: "var(--ds-primary)" }}
      />
      <span>
        <span style={{ display: "block", fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text)" }}>{label}</span>
        <span style={{ display: "block", fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{hint}</span>
      </span>
    </label>
  );
}

/** "Use headphones": the examiner's voice can leak into the mic. */
export function HeadphonesHint() {
  const { t } = useI18n();
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 14px", borderRadius: "var(--ds-radius-md)", background: "var(--ds-info-bg)", color: "var(--ds-info)", fontSize: "var(--text-sm)" }}>
      <Icon name="headphones" style={{ flex: "none", marginTop: 2 }} />
      <span>{t("live.headphones")}</span>
    </div>
  );
}

/** The one line screen readers hear when the turn changes ("Your turn", "Got it"). Visible too. */
export function LiveStatus({ text }: { text: string }) {
  return (
    <div role="status" aria-live="polite" aria-atomic="true" style={{ minHeight: "1.5em", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--ds-primary)", textAlign: "center" }}>
      {text}
    </div>
  );
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/** While the learner answers: timer, mic level, what the examiner is doing, Done and Hold on.
 * `holdTip`: also say that Hold on (H) exists (the first turn of a session). */
export function LiveTurnPanel({ turn, holdTip }: { turn: LiveTurn; holdTip?: boolean }) {
  const { t } = useI18n();
  const recording = turn.state === "recording";
  const actions = useRef({ done: turn.done, hold: turn.hold });
  useEffect(() => {
    actions.current = { done: turn.done, hold: turn.hold };
  });
  // D = Done, H = Hold on (not while typing, not with Ctrl/Cmd/Alt).
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "d") {
        e.preventDefault();
        actions.current.done();
      } else if (k === "h") {
        e.preventDefault();
        actions.current.hold();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recording]);

  const hint =
    turn.holds > 0 && turn.phase !== "speaking"
      ? t("live.holding")
      : turn.phase === "waiting"
        ? t("live.waiting")
        : turn.phase === "pause"
          ? t("live.pause", { s: turn.silenceLimit })
          : turn.secs >= MAX_ANSWER_SECONDS - 10
            ? t("ielts.almostOver")
            : t("live.speaking");
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, width: "100%" }}>
      <div role="timer" aria-label={t("live.timer", { time: formatSecs(turn.secs), max: formatSecs(MAX_ANSWER_SECONDS) })} style={{ font: "700 var(--text-lg)/1.2 var(--font-display)", color: "var(--ds-text)" }}>
        {formatSecs(turn.secs)} <span style={{ color: "var(--ds-text-muted)", fontWeight: 600 }}>/ {formatSecs(MAX_ANSWER_SECONDS)}</span>
      </div>
      <div style={{ width: 220, maxWidth: "100%", height: 6, borderRadius: 99, background: "var(--ds-surface-muted)", overflow: "hidden" }} title={t("ielts.micLevel")}>
        <div style={{ height: "100%", width: `${Math.min(100, Math.round(turn.level * 400))}%`, background: "var(--ds-success)", transition: "width .2s" }} />
      </div>
      <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, textAlign: "center", maxWidth: 460, color: turn.phase === "pause" ? "var(--ds-warning)" : "var(--ds-text-secondary)" }}>{hint}</div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
        <button onClick={turn.hold} disabled={!recording} aria-keyshortcuts="H" className="ds-btn ds-btn-outline ds-btn-lg" style={bigBtn}>
          <Icon name="pause" size="lg" />
          <span>{turn.holds > 0 ? t("live.holdMore") : t("live.hold")}</span>
        </button>
        <button onClick={turn.done} disabled={!recording} aria-keyshortcuts="D" className="ds-btn ds-btn-lg" style={{ ...bigBtn, animation: "recpulse 1.6s infinite" }}>
          <Icon name="done" size="lg" />
          <span>{t("live.done")}</span>
        </button>
      </div>
      <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", textAlign: "center" }}>{t("live.keys")}</div>
      {holdTip && <HoldTip />}
    </div>
  );
}

/** "Need time to think? Press Hold on (H)": on the intro and the first turn. */
export function HoldTip() {
  const { t } = useI18n();
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "flex-start", justifyContent: "center", fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", textAlign: "center", maxWidth: 460 }}>
      <Icon name="pause" style={{ flex: "none", marginTop: 2 }} />
      <span>{t("live.holdTip")}</span>
    </div>
  );
}

/** No speech was heard: nothing was sent. */
export function NoSpeechPanel({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
      <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)", fontWeight: 600, textAlign: "center", maxWidth: 460 }}>
        {t("live.noSpeech")}
      </div>
      <button onClick={onRetry} className="ds-btn ds-btn-lg" style={bigBtn}>
        <Icon name="record" size="lg" />
        <span>{t("live.retry")}</span>
      </button>
    </div>
  );
}
