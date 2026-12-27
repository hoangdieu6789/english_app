"use client";

import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import type { WordScore } from "@/lib/pronunciation-api";
import { Icon } from "@/components/icon";

/** Number of pause problems Azure flagged on the words (see PhrasingMarks). */
export function pauseIssueCount(words: WordScore[]): number {
  return words.filter((w) => w.unexpectedBreak || w.missingBreak).length;
}

/**
 * Where the learner's pauses were wrong, on their own words: ‖ before a word = they paused
 * inside a thought group; / before a word = a pause was needed there (punctuation). The flags
 * come from Azure prosody (rubric P-02 "Phrasing"). Nothing is shown when no word is flagged.
 */
export function PhrasingMarks({ words }: { words: WordScore[] }) {
  const { t } = useI18n();
  const n = pauseIssueCount(words);
  if (n === 0) return null;
  const hasUnexpected = words.some((w) => w.unexpectedBreak);
  const hasMissing = words.some((w) => w.missingBreak);

  return (
    <div className="ds-card" style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ font: "700 var(--text-base)/1.3 var(--font-display)" }}>
          {t("chunk.marks.title")}
          <span style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-warning)", marginLeft: 8 }}>{t("chunk.marks.count", { n })}</span>
        </div>
        <Link href="/chunking" className="ds-btn ds-btn-text ds-btn-sm">
          <Icon name="tip" />
          <span>{t("chunk.howTo")}</span>
        </Link>
      </div>
      <div style={{ fontSize: "var(--text-lg)", lineHeight: 2, color: "var(--ds-text)" }}>
        {words.map((w, i) => (
          <span key={i}>
            {i > 0 && " "}
            {w.unexpectedBreak && (
              <b
                role="img"
                title={t("chunk.marks.wordUnexpected", { word: w.word })}
                aria-label={t("chunk.marks.wordUnexpected", { word: w.word })}
                style={{ color: "var(--ds-danger)", padding: "0 0.25em" }}
              >
                ‖
              </b>
            )}
            {w.missingBreak && !w.unexpectedBreak && (
              <b
                role="img"
                title={t("chunk.marks.wordMissing", { word: w.word })}
                aria-label={t("chunk.marks.wordMissing", { word: w.word })}
                style={{ color: "var(--ds-warning)", padding: "0 0.25em" }}
              >
                /
              </b>
            )}
            {w.word}
          </span>
        ))}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
        {hasUnexpected && (
          <span>
            <b style={{ color: "var(--ds-danger)" }}>‖</b> {t("chunk.marks.unexpected")}
          </span>
        )}
        {hasMissing && (
          <span>
            <b style={{ color: "var(--ds-warning)" }}>/</b> {t("chunk.marks.missing")}
          </span>
        )}
      </div>
    </div>
  );
}
