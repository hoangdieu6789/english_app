"use client";

// Small pieces of the examiner screens that the mock test (components/mock-test) and live
// practice (components/live-practice) both show, so the two stay the same.

import Link from "next/link";
import { Icon } from "@/components/icon";
import { bandColor, formatBand } from "@/lib/band";
import { useI18n } from "@/lib/i18n";

export const bigBtn: React.CSSProperties = { borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 };

const examinerNote: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-primary)", fontWeight: 600 };

/** While the examiner reads the question aloud. */
export function ExaminerSpeaking() {
  const { t } = useI18n();
  return (
    <span style={examinerNote}>
      <Icon name="listen" />
      {t("mock.examinerSpeaking")}
    </span>
  );
}

/** While the AI writes its follow-up question. */
export function ExaminerThinking() {
  return (
    <span style={examinerNote}>
      <Icon name="loading" spin />
    </span>
  );
}

/** The record button while the microphone opens. */
export function MicStartingButton() {
  const { t } = useI18n();
  return (
    <button disabled aria-busy="true" className="ds-btn ds-btn-lg" style={bigBtn}>
      <Icon name="loading" size="lg" spin />
      <span>{t("mock.micStarting")}</span>
    </button>
  );
}

/** "Band 6.5" in the band's colour (an answer row's status). */
export function BandShort({ band }: { band: number }) {
  const { t } = useI18n();
  return <b style={{ color: bandColor(band), fontSize: "var(--text-sm)" }}>{t("mock.bandShort", { band: formatBand(band) })}</b>;
}

/** The link from an answer row to the attempt in History. */
export function HistoryLink({ id, label }: { id: string; label: string }) {
  return (
    <Link href={`/history/${id}`} className="ds-tap" style={{ fontSize: "var(--text-xs)", color: "var(--ds-primary)", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
      <span>{label}</span>
      <Icon name="chevronRight" />
    </Link>
  );
}

/** "n answers sent, m being scored" under the turn (centered: also centre the row's content). */
export function GradingLine({ sent, grading, centered }: { sent: number; grading: number; centered?: boolean }) {
  const { t } = useI18n();
  return (
    <div style={{ display: "flex", ...(centered ? { justifyContent: "center" } : {}), alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", textAlign: "center" }}>
      {grading > 0 && <Icon name="loading" spin />}
      {grading > 0 ? t("mock.gradingBackground", { n: sent, m: grading }) : t("mock.allGraded", { n: sent })}
    </div>
  );
}
