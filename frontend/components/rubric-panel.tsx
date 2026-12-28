"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { hasMessage, useI18n, type MessageKey } from "@/lib/i18n";
import { sendEvent } from "@/lib/billing-api";
import { fluencyChips, type FluencyChip, type FluencyStats, type RateLabel, type Tone } from "@/lib/fluency";
import type { PronunciationAttempt, RubricResult } from "@/lib/pronunciation-api";
import { bandColor, formatBand } from "@/lib/band";
import { Icon } from "@/components/icon";

// Learner-facing names for the IELTS criteria and the Pronunciation features
// (backend/internal/rubric/criteria/*.md), with a fallback to the raw id.
function label(t: (key: MessageKey) => string, prefix: string, id: string) {
  const key = `${prefix}.${id}`;
  return hasMessage(key) ? t(key) : id;
}

// One color per IELTS criterion (bar only); the criterion name is the label.
const CRITERION_COLORS: Record<string, string> = {
  fluency_coherence: "var(--ds-crit-fc)",
  lexical_resource: "var(--ds-crit-lr)",
  grammatical_range_accuracy: "var(--ds-crit-gra)",
  pronunciation: "var(--ds-crit-pron)",
};

/** SUB-001 P2: the LLM criteria of an answer graded after the plan's ielts_grading limit are
 * locked (not_assessed reason plan_limit): the answer keeps its Pronunciation band and fluency;
 * this card names the locked criteria and links to /upgrade. One paywall_shown event per
 * browser session (a mock-test report shows several locked answers). */
const LOCKED_EVENT_KEY = "speakup.paywall.report";

function LockedCriteria({ ids, name }: { ids: string[]; name: (id: string) => string }) {
  const { t } = useI18n();
  useEffect(() => {
    try {
      if (sessionStorage.getItem(LOCKED_EVENT_KEY)) return;
      sessionStorage.setItem(LOCKED_EVENT_KEY, "1");
    } catch {
      // storage blocked: send it (at worst a few extra events)
    }
    sendEvent("paywall_shown", { metric: "ielts_grading", place: "report" });
  }, []);
  return (
    <div className="pay-locked">
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
        <Icon name="lock" />
        <span>{t("rubric.locked.title")}</span>
      </div>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
        {ids.map((id) => (
          <li key={id}>{name(id)}</li>
        ))}
      </ul>
      <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.5 }}>{t("rubric.locked.body")}</p>
      <Link href="/upgrade" className="ds-btn ds-btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => sendEvent("upgrade_clicked", { from: "report" })}>
        <Icon name="premium" />
        <span>{t("rubric.locked.cta")}</span>
      </Link>
    </div>
  );
}

function CriterionLabel({ name }: { name: string }) {
  return <span style={{ width: 190, flex: "none", fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text)", lineHeight: 1.3 }}>{name}</span>;
}

function Bar({ pct, color }: { pct: number; color: string }) {
  return (
    <div style={{ flex: 1, height: 8, background: "var(--ds-surface-muted)", borderRadius: 99, overflow: "hidden" }}>
      <div style={{ height: "100%", borderRadius: 99, background: color, width: `${pct}%` }} />
    </div>
  );
}

const LLM_CRITERIA = ["fluency_coherence", "lexical_resource", "grammatical_range_accuracy"];

const TONE_STYLE: Record<Tone, { color: string; background: string }> = {
  good: { color: "var(--ds-success)", background: "var(--ds-success-bg)" },
  warn: { color: "var(--ds-warning)", background: "var(--ds-warning-bg)" },
};

const CHIP_HINT: Record<FluencyChip["id"], MessageKey> = {
  rate: "rubric.fluency.rateHint",
  fillers: "rubric.fluency.fillersHint",
  longPauses: "rubric.fluency.longPausesHint",
  midPauses: "rubric.fluency.midPausesHint",
};

const RATE_LABEL: Record<RateLabel, MessageKey> = {
  slow: "rubric.fluency.rate.slow",
  good: "rubric.fluency.rate.good",
  fast: "rubric.fluency.rate.fast",
};

function chipText(t: ReturnType<typeof useI18n>["t"], c: FluencyChip) {
  switch (c.id) {
    case "rate":
      return `${t("rubric.fluency.rate", { wpm: c.value })} · ${t(RATE_LABEL[c.label])}`;
    case "fillers":
      return t("rubric.fluency.fillers", { count: c.value });
    case "longPauses":
      return t("rubric.fluency.longPauses", { count: c.value });
    case "midPauses":
      return t("rubric.fluency.midPauses", { count: c.value });
  }
}

/** Speaking rate, fillers and pauses as chips; nothing for answers under MIN_WORDS words. */
export function FluencyRow({ fluency }: { fluency: FluencyStats | null | undefined }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const chips = fluencyChips(fluency);
  if (chips.length === 0) return null;
  const fillersMissing = !chips.some((c) => c.id === "fillers");

  return (
    <div style={{ borderTop: "1px solid var(--ds-border-subtle)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text-secondary)" }}>{t("rubric.fluency.title")}</div>
        <button type="button" className="ds-btn ds-btn-text ds-btn-sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <Icon name="tip" />
          <span>{open ? t("common.hide") : t("rubric.fluency.explain")}</span>
        </button>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {chips.map((c) => (
          <span
            key={c.id}
            title={t(CHIP_HINT[c.id])}
            style={{ fontSize: "var(--text-xs)", fontWeight: 600, padding: "4px 10px", borderRadius: 99, ...TONE_STYLE[c.tone] }}
          >
            {chipText(t, c)}
          </span>
        ))}
      </div>
      {open && (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>
          {chips.map((c) => (
            <li key={c.id}>{t(CHIP_HINT[c.id])}</li>
          ))}
          <li style={{ color: "var(--ds-text-muted)" }}>{t("rubric.fluency.note")}</li>
        </ul>
      )}
      {fillersMissing && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("rubric.fluency.fillersNotMeasured")}</div>}
    </div>
  );
}

// pendingSecs: set while the AI is still grading FC/LR/GRA in the background (seconds waited).
// fluency: the attempt's speech-rate and pause numbers (shown as a row of chips).
// detailsOnly: the IELTS practice result (components/ielts-answer-result.tsx) already shows the
// band, the summary, the criterion bands and the mistakes: only the speech details here.
export function RubricPanel({
  rubric,
  grader,
  pendingSecs,
  fluency,
  detailsOnly = false,
}: {
  rubric: RubricResult;
  grader?: PronunciationAttempt["grader"];
  pendingSecs?: number;
  fluency?: FluencyStats | null;
  detailsOnly?: boolean;
}) {
  const { t } = useI18n();
  const criterion = (id: string) => label(t, "rubric.criterion", id);
  const pending = pendingSecs != null;
  const pron = rubric.pronunciation;
  const overall = rubric.overall;
  const ielts = rubric.task_type !== "shadowing";
  const missing = overall.missing ?? [];
  // The rubric averages over the criteria it could assess. For an IELTS part a band from fewer
  // than 3 of the 4 criteria (e.g. a too-short answer: Pronunciation only) is not shown as an
  // overall band; with one missing it is shown as provisional. CEFR only for a complete band.
  const scored = overall.band > 0 && (!ielts || !overall.provisional || missing.length <= 1);
  const showCefr = !!overall.cefr && !overall.provisional;
  const bandLabel = !ielts
    ? t("rubric.bandPronunciation")
    : overall.provisional
      ? t("rubric.bandProvisional", { missing: missing.map(criterion).join(", ") })
      : t("rubric.bandOverall");
  const rows: { id: string; band: number | null }[] = [
    ...rubric.criteria.map((c) => ({ id: c.id, band: c.band })),
    ...(pending ? LLM_CRITERIA.filter((id) => !rubric.criteria.some((c) => c.id === id)).map((id) => ({ id, band: null })) : []),
    ...(pron?.assessed && pron.band ? [{ id: pron.id, band: pron.band }] : []),
  ];
  const lockedIds = rubric.not_assessed.filter((n) => n.reason === "plan_limit").map((n) => n.id);
  const notAssessed = (pending ? rubric.not_assessed.filter((n) => !LLM_CRITERIA.includes(n.id)) : rubric.not_assessed).filter((n) => n.reason !== "plan_limit");
  const mispronounced = pron?.mispronounced_words ?? [];
  const unlinked = pron?.unlinked_pairs ?? [];
  const linkingMeasured = (pron?.items ?? []).some((it) => it.code === "P-05" && it.measured);

  return (
    <div className="ds-card" style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div>
          <div style={{ font: "700 var(--text-base)/1.3 var(--font-display)" }}>{detailsOnly ? t("rubric.detailsTitle") : t("rubric.title")}</div>
          <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }} title={`v${rubric.version}`}>
            IELTS Speaking · {label(t, "rubric.task", rubric.task_type)}
          </div>
          {/* Grader name and version only in the tooltip: learners don't need vendor or model names. */}
          <div
            style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}
            title={grader ? `${t("rubric.graderNote")} · ${grader.provider}${grader.model ? ` · ${grader.model}` : ""}` : t("rubric.graderNote")}
          >
            {pending
              ? t("rubric.graderPending", { secs: pendingSecs })
              : grader
              ? t("rubric.gradedBy")
              : rubric.task_type === "shadowing"
                ? t("rubric.gradedByCode")
                : t("rubric.notGraded")}
          </div>
        </div>
        {detailsOnly ? null : pending ? (
          <div style={{ textAlign: "right", fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
            <Icon name="loading" spin style={{ marginRight: 6 }} />
            {t("rubric.pendingOverall")}
          </div>
        ) : scored ? (
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ textAlign: "right" }}>
              <div style={{ font: "700 var(--text-2xl)/1.3 var(--font-display)", color: bandColor(overall.band), lineHeight: 1.1 }}>
                {formatBand(overall.band)}
              </div>
              <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
                {bandLabel}
              </div>
            </div>
            {showCefr && (
              <span
                title={t("rubric.cefrTitle")}
                style={{
                  fontSize: "var(--text-xs)",
                  fontWeight: 700,
                  padding: "3px 10px",
                  borderRadius: 99,
                  background: "var(--ds-surface-subtle)",
                  color: bandColor(overall.band),
                }}
              >
                ~{overall.cefr}
              </span>
            )}
          </div>
        ) : (
          <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", textAlign: "right", maxWidth: 220 }}>
            {ielts && overall.band > 0 ? t("rubric.noOverall") : t("rubric.noData")}
          </span>
        )}
      </div>

      {!detailsOnly && rubric.summary && <div style={{ fontSize: "var(--text-base)", color: "var(--ds-text)", lineHeight: 1.7 }}>{rubric.summary}</div>}

      {!detailsOnly && rows.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {rows.map((r) =>
            r.band == null ? (
              <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <CriterionLabel name={criterion(r.id)} />
                <div style={{ flex: 1, height: 8, borderRadius: 99, background: "var(--ds-surface-muted)", overflow: "hidden" }}>
                  <div style={{ width: "35%", height: "100%", background: "var(--ds-border-strong)", animation: "recpulse 1.6s infinite" }} />
                </div>
                <span style={{ fontSize: "var(--text-xs)", width: 30, textAlign: "right", color: "var(--ds-text-muted)" }}>
                  <Icon name="loading" spin />
                </span>
              </div>
            ) : (
              <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <CriterionLabel name={criterion(r.id)} />
                <Bar pct={(r.band / 9) * 100} color={CRITERION_COLORS[r.id] ?? bandColor(r.band)} />
                <span style={{ fontSize: "var(--text-sm)", fontWeight: 800, width: 44, textAlign: "right", color: "var(--ds-text)" }}>{r.band}/9</span>
              </div>
            ),
          )}
        </div>
      )}

      <FluencyRow fluency={fluency} />

      {/* In "More feedback" (detailsOnly) the result summary above already says the AI criteria
          are locked and links to /upgrade: one message, not a second card. */}
      {!detailsOnly && lockedIds.length > 0 && <LockedCriteria ids={lockedIds} name={criterion} />}

      {pron && (
        <div style={{ borderTop: "1px solid var(--ds-border-subtle)", paddingTop: 14 }}>
          <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text-secondary)", marginBottom: 10 }}>
            {t("rubric.pronunciationCoverage", { coverage: pron.coverage })}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 8 }}>
            {pron.items.map((it) => (
              <div
                key={it.code}
                title={it.note}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: "var(--text-xs)",
                  padding: "6px 10px",
                  borderRadius: "var(--ds-radius-md)",
                  background: "var(--ds-surface-subtle)",
                  color: it.measured ? "var(--ds-text)" : "var(--ds-text-muted)",
                }}
              >
                <span>
                  {label(t, "rubric.feature", it.code)}
                  {it.code === "P-05" && it.measured && <span style={{ color: "var(--ds-text-muted)" }}> ({t("rubric.estimate")})</span>}
                </span>
                <span style={{ fontWeight: 600, whiteSpace: "nowrap", marginLeft: 8, color: it.measured && it.band ? bandColor(it.band) : undefined }}>
                  {it.measured && it.band ? `${it.band}/9` : t("rubric.notMeasured")}
                </span>
              </div>
            ))}
          </div>
          {mispronounced.length > 0 && (
            <div style={{ marginTop: 10, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
              {t("rubric.mispronounced")} <span style={{ fontWeight: 600, color: "var(--ds-danger)" }}>{mispronounced.join(", ")}</span>
            </div>
          )}
          {unlinked.length > 0 && (
            <div style={{ marginTop: 10, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
              {t("rubric.unlinked")} <span style={{ fontWeight: 600, color: "var(--ds-warning)" }}>{unlinked.map((p) => p.replace(" ", " ‿ ")).join(", ")}</span>
            </div>
          )}
          {linkingMeasured && (
            <div style={{ marginTop: 6, fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("rubric.linkingEstimate")}</div>
          )}
          {pron.tone_issues && pron.tone_issues.length > 0 && (
            <ul style={{ margin: "10px 0 0", paddingLeft: 18, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
              {pron.tone_issues.map((ti) => (
                <li key={ti.segment_id}>{t(ti.expected === "rise" ? "rubric.toneRise" : "rubric.toneFall", { quote: ti.quote })}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!detailsOnly && rubric.criteria.some((c) => (c.issues ?? []).length > 0) && (
        <div style={{ borderTop: "1px solid var(--ds-border-subtle)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text-secondary)" }}>{t("rubric.issuesTitle")}</div>
          {rubric.criteria.flatMap((c) =>
            (c.issues ?? []).map((is, i) => (
              <div key={`${c.id}-${i}`} style={{ fontSize: "var(--text-sm)", lineHeight: 1.5 }}>
                <span style={{ fontWeight: 600, color: "var(--ds-danger)" }}>{is.quote}</span>
                {" → "}
                <span style={{ fontWeight: 600, color: "var(--ds-success)" }}>{is.correction}</span>
                <span style={{ color: "var(--ds-text-muted)" }}> · {is.code}</span>
                <div style={{ color: "var(--ds-text-secondary)" }}>{is.explanation}</div>
              </div>
            )),
          )}
        </div>
      )}

      {notAssessed.length > 0 && (
        <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
          {t("rubric.notAssessed")}{" "}
          {notAssessed
            .map((n) => `${criterion(n.id)} (${label(t, "rubric.reason", n.reason)})`)
            .join(", ")}
        </div>
      )}
    </div>
  );
}
