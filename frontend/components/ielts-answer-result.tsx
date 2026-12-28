"use client";

// The result of one Part 1 / 2 / 3 practice answer (components/ielts-practice.tsx). Summary first
// (band in plain words, goal, next steps from the weakest criterion with an example from this
// answer, Answer again / Next), then the four criteria (details fold out), what the learner said
// with the recording, the better version, and the longer panels in "More feedback".
// Mount it with key={attempt.id}: the summary takes focus once per answer.

import { useState, type ReactNode } from "react";
import { ImprovedAnswerBox } from "@/components/answer-coach";
import { CriteriaBreakdown, CriterionFeedback, LockedUpgrade, ResultActions, ResultSummary, Transcript, type NoBand } from "@/components/band-result";
import { Icon } from "@/components/icon";
import { PhrasingMarks } from "@/components/phrasing-marks";
import { RubricPanel } from "@/components/rubric-panel";
import { WordTips } from "@/components/word-tips";
import { useI18n } from "@/lib/i18n";
import { bestExample, nextSteps, practiceBand, criterionUnscoredReason, practiceState, pronunciationAssessed, weakestCriterion } from "@/lib/ielts-result";
import { CRITERIA, criterionBands, type CriterionId } from "@/lib/mock-test";
import { resolveAudioUrl, type PronunciationAttempt } from "@/lib/pronunciation-api";

function SpeechScores({ a }: { a: PronunciationAttempt }) {
  const { t } = useI18n();
  const rows = [
    { label: t("common.accuracy"), v: a.overallScore },
    { label: t("common.fluency"), v: a.fluencyScore },
    ...(a.prosodyScore != null ? [{ label: t("common.prosody"), v: a.prosodyScore }] : []),
  ];
  return (
    <details className="br-fold" style={{ fontSize: "var(--text-sm)" }}>
      <summary style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, color: "var(--ds-text-secondary)", fontWeight: 600 }}>
        <span style={{ flex: 1 }}>{t("ielts.result.speech.title")}</span>
        <span className="br-chev" aria-hidden="true">
          <Icon name="chevronDown" />
        </span>
      </summary>
      <div className="br-fold-body">
        <p className="ds-hint">{t("ielts.result.speech.hint")}</p>
        <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexWrap: "wrap", gap: "4px 18px", color: "var(--ds-text-secondary)" }}>
          {rows.map((r) => (
            <li key={r.label}>
              {r.label} <b style={{ color: "var(--ds-text)" }}>{Math.round(r.v)}</b>
              <span className="ds-sr-only"> / 100</span>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

/** The longer panels, closed at first; mounted on first open, kept after. */
function MoreFeedback({ a, pendingSecs }: { a: PronunciationAttempt; pendingSecs?: number }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  return (
    <details className="pr-more" onToggle={(e) => e.currentTarget.open && setOpened(true)}>
      <summary className="ds-card" style={{ padding: "var(--ds-card-pad-sm) var(--ds-card-pad)", display: "flex", alignItems: "center", gap: 12, minHeight: 44 }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", font: "700 var(--text-base)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t("practice.result.more.title")}</span>
          <span style={{ display: "block", fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
            {[t("chunk.marks.title"), t("rubric.detailsTitle"), t("tips.title")].join(" · ")}
          </span>
        </span>
        <span className="pr-chev" style={{ display: "inline-flex", color: "var(--ds-text-muted)" }}>
          <Icon name="chevronDown" size="md" />
        </span>
      </summary>
      {opened && (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)", marginTop: "var(--ds-page-gap)" }}>
          <PhrasingMarks words={a.wordScores} />
          {a.rubric && <RubricPanel rubric={a.rubric} grader={a.grader} pendingSecs={pendingSecs} fluency={a.fluency} detailsOnly />}
          <WordTips words={a.wordScores} />
        </div>
      )}
    </details>
  );
}

export function IeltsAnswerResult({
  attempt: a,
  pendingSecs,
  onAgain,
  onNext,
  nextLabel,
  disabled,
  followup,
}: {
  attempt: PronunciationAttempt;
  pendingSecs?: number;
  /** Absent: no "Answer again" (homework item without a graded try left). */
  onAgain?: () => void;
  onNext: () => void;
  nextLabel: string;
  disabled?: boolean;
  followup?: ReactNode;
}) {
  const { t } = useI18n();
  const shown = practiceBand(a.rubric);
  const bands = criterionBands(a.rubric);
  const pending = a.gradingStatus === "pending";
  const empty = !(a.recognizedText ?? "").trim();
  const pron = pronunciationAssessed(a.rubric);
  const graded = [{ rubric: a.rubric, question: null, text: a.recognizedText }];
  // Like the mock report and live summary: next steps and "work on this first" only with a band
  // (one criterion alone, e.g. Pronunciation, is not "the lowest").
  const steps = shown.band == null ? [] : nextSteps(graded, bands);
  const focus = shown.band == null ? null : weakestCriterion(bands, (id) => bestExample(graded, id) != null);

  // Why there is no band: the grader's own reason (rubric.not_assessed), not only "no AI band".
  const state = practiceState(a);
  const withPron = (text: string) => (pron ? `${text} ${t("ielts.result.pronBelow")}` : text);
  const noBand: NoBand =
    state === "empty"
      ? { title: t("ielts.result.empty.title"), text: t("ielts.result.empty.text"), icon: "record" }
      : state === "pending"
        ? { title: t("ielts.result.pending.title"), text: t(pron ? "ielts.result.pending.text" : "ielts.result.pending.textNoPron", { secs: pendingSecs ?? 0 }), icon: "loading", spin: true }
        : state === "short"
          ? { title: t("ielts.result.tooShort.title"), text: withPron(t("ielts.result.tooShort.text")), icon: "timer" }
          : state === "offTopic"
            ? { title: t("ielts.result.offTopic.title"), text: withPron(t("ielts.result.offTopic.text")), icon: "accuracy" }
            : state === "memorised"
              ? { title: t("ielts.result.memorised.title"), text: withPron(t("ielts.result.memorised.text")), icon: "speakTime" }
              : state === "locked"
                ? { title: t("ielts.result.locked.title"), text: withPron(t("ielts.result.why.locked")), icon: "lock" }
                : state === "classPool"
                  ? { title: t("ielts.result.classPool.title"), text: withPron(t("ielts.result.why.classPool")), icon: "lock" }
                  : state === "classDaily"
                    ? { title: t("ielts.result.classDaily.title"), text: withPron(t("ielts.result.why.classDaily")), icon: "lock" }
                : state === "retry"
                  ? { title: t(pron ? "ielts.result.failed.title" : "ielts.result.failed.titleNone"), text: withPron(t("ielts.result.why.retry")), icon: "refresh" }
                  : state === "unavailable"
                    ? { title: t(pron ? "ielts.result.failed.title" : "ielts.result.failed.titleNone"), text: withPron(t("ielts.result.failed.text")), icon: "loadFailed" }
                    : { title: t("ielts.result.short.title"), text: t("ielts.result.short.text"), icon: "timer" };

  // Nothing heard, an answer the AI declined (too short, off topic, memorised), or a low band:
  // answering again comes first.
  const retryFirst = state === "empty" || state === "short" || state === "offTopic" || state === "memorised" || state === "retry" || (shown.band != null && shown.band < 5);
  const actions = (label: string) => (
    <ResultActions label={label}>
      {onAgain && (
        <button type="button" onClick={onAgain} disabled={disabled} className={retryFirst ? "ds-btn" : "ds-btn ds-btn-outline"}>
          <Icon name="refresh" />
          <span>{t("ielts.answerAgain")}</span>
        </button>
      )}
      <button type="button" onClick={onNext} disabled={disabled} className={retryFirst && onAgain ? "ds-btn ds-btn-outline" : "ds-btn"}>
        <span>{nextLabel}</span>
        <Icon name="next" />
      </button>
    </ResultActions>
  );

  const crit = (id: string) => a.rubric?.criteria.find((c) => c.id === id);
  // A criterion with no band says why (not "No score yet" when nothing more is coming): its own
  // not_assessed reason, else the answer's.
  const declined =
    state === "short" || state === "offTopic" || state === "memorised" || state === "locked" || state === "classPool" || state === "classDaily" || state === "retry" || state === "unavailable"
      ? state
      : null;
  const llmNoScore = (id: CriterionId) => {
    const r = declined && (criterionUnscoredReason(a.rubric, id) ?? declined);
    return r ? t(`ielts.result.q.unscored.${r}`) : undefined;
  };
  const pronShort = a.rubric?.pronunciation?.reason === "insufficient_speech" || (a.rubric?.not_assessed ?? []).some((n) => n.id === "pronunciation" && n.reason === "insufficient_speech");
  const pronNoScore = !pending && pronShort ? t("ielts.result.q.unscored.short") : undefined;
  const words = a.rubric?.pronunciation?.mispronounced_words ?? [];

  return (
    <div className="fade" style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)", minWidth: 0 }}>
      <ResultSummary
        kicker={t("ielts.result.kicker.practice")}
        shown={shown}
        noBand={noBand}
        status={state === "locked" ? <LockedUpgrade /> : undefined}
        steps={steps}
        allGood={!pending}
        actions={actions(t("practice.result.actions"))}
      />

      {!empty && a.rubric && (
        <CriteriaBreakdown
          focus={focus}
          rows={CRITERIA.map((id) => {
            const c = crit(id);
            const details =
              id === "pronunciation"
                ? words.length > 0
                  ? <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text)" }}>{t("ielts.result.crit.mispronounced", { words: words.join(", ") })}</p>
                  : undefined
                : c && (c.rationale || c.issues?.length || c.strengths?.length || c.next_step)
                  ? <CriterionFeedback rationale={c.rationale} strengths={c.strengths} issues={c.issues} advice={c.next_step} />
                  : undefined;
            return { id, band: bands[id] ?? null, pending: pending && id !== "pronunciation", noScore: id === "pronunciation" ? pronNoScore : llmNoScore(id), details };
          })}
        />
      )}

      <section className="ds-card ds-section" aria-label={t("common.youSaid")} style={{ minWidth: 0 }}>
        <h2 className="ds-section-title">{t("common.youSaid")}</h2>
        <Transcript
          text={a.recognizedText}
          audio={a.audioUrl ? [resolveAudioUrl(a.audioUrl)] : []}
          note={empty ? undefined : <p className="ds-hint">{a.transcriptSource === "whisper" ? t("ielts.byWhisper") : t("ielts.byAzure")}</p>}
        />
        {!empty && <SpeechScores a={a} />}
      </section>

      {(a.recognizedText ?? "").split(/\s+/).filter(Boolean).length >= 3 && <ImprovedAnswerBox key={a.id} attemptId={a.id} initial={a.improvedAnswer} />}

      {!empty && <MoreFeedback a={a} pendingSecs={pendingSecs} />}

      {followup}

      <div style={{ display: "flex", justifyContent: "center" }}>
        <div style={{ width: "100%", maxWidth: 480 }}>{actions(t("ielts.result.actionsEnd"))}</div>
      </div>
    </div>
  );
}
