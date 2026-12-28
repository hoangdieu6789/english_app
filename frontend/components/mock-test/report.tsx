"use client";

import Link from "next/link";
import { useId, type ReactNode } from "react";
import { Icon } from "@/components/icon";
import { HistoryLink } from "@/components/examiner-ui";
import { AnswerStatusText, CriteriaBreakdown, CriterionFeedback, LockedUpgrade, ResultActions, ResultSummary, Transcript, criterionName, noBandSummary, unscoredText, type NoBand } from "@/components/band-result";
import { PART_INFO } from "@/lib/ielts-api";
import { CRITERIA, mockReport, type MockStep } from "@/lib/mock-test";
import { answerBands, isBusy, quotaMessage, type Answer, type Answers } from "@/lib/ielts-flow/mock-answers";
import { answerStatus, answerUnscoredReason, bestExample, gradedAnswers, graderAdvice, lockedAnswers, nextSteps, noBandIcon, sharedNoScoreReason, shownBand, weakestCriterion } from "@/lib/ielts-result";
import { formatBand } from "@/lib/band";
import { resolveAudioUrl } from "@/lib/pronunciation-api";
import { useI18n } from "@/lib/i18n";
import { PARTS, chip } from "./shared";

/** One question of the report: the status in the row; the recording, transcript, scores and
 * feedback fold out. */
function QuestionRow({ step, answer, n }: { step: MockStep; answer: Answer | undefined; n: number }) {
  const { t } = useI18n();
  const status = answerStatus(answer);
  const pieces = answer?.status === "sent" ? answer.pieces : [];
  const done = pieces.flatMap((p, k) => (p.state === "done" ? [{ a: p.attempt, k, stale: p.stale }] : []));
  const failed = pieces.flatMap((p) => (p.state === "failed" ? [p.quota ? t("mock.quotaShort") : p.error] : []));
  const bands = answerBands(answer);
  const text = done.map((d) => d.a.recognizedText ?? "").filter((x) => x.trim()).join(" ");
  const audio = done.flatMap((d) => (d.a.audioUrl ? [resolveAudioUrl(d.a.audioUrl)] : []));
  const graded = done.filter((d) => d.a.gradingStatus !== "pending" && d.a.rubric);
  const summary = graded.map((d) => d.a.rubric?.summary?.trim()).find((s) => s);
  const issues = graded.flatMap((d) => (d.a.rubric?.criteria ?? []).flatMap((c) => (c.issues ?? []).filter((i) => i.quote?.trim() && i.correction?.trim())));
  const canOpen = status !== "notAnswered" && status !== "skipped";
  const title = (
    <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text)", minWidth: 0, overflowWrap: "anywhere" }}>
      {step.part === "part2" ? step.question : `${n}. ${step.question}`}
      {step.part !== "part2" && step.followup && <span style={{ ...chip, marginLeft: 6, background: "var(--ds-primary-50)", color: "var(--ds-primary)" }}>{t("live.followupRow")}</span>}
    </span>
  );
  const statusEl = (
    <span style={{ fontSize: "var(--text-sm)", whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: 8 }}>
      <AnswerStatusText status={status} answer={answer} />
      {canOpen && (
        <span className="br-chev" aria-hidden="true">
          <Icon name="chevronDown" />
        </span>
      )}
    </span>
  );
  if (!canOpen) {
    return (
      <li className="br-q">
        <span className="br-crit-head">
          {title}
          {statusEl}
        </span>
      </li>
    );
  }
  return (
    <li className="br-q">
      <details className="br-fold">
        <summary>
          <span className="br-crit-head">
            {title}
            {statusEl}
          </span>
        </summary>
        <div className="br-fold-body">
          {failed.length > 0 && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>{failed[0]}</p>}
          {status === "stale" && <p className="ds-hint">{t("mock.notScoredYetHint")}</p>}
          {(status === "partial" || status === "unscored") && (
            <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{unscoredText(t, answerUnscoredReason(answer) ?? "unavailable", bands.pronunciation != null)}</p>
          )}
          {status === "empty" && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{t("ielts.result.empty.text")}</p>}
          {done.length > 0 && (status !== "empty" || audio.length > 0) && <Transcript text={text} audio={audio} />}
          {status !== "empty" && CRITERIA.some((id) => bands[id] != null) && (
            <div>
              <div className="ds-sub-title">{t("ielts.result.q.bands")}</div>
              <ul style={{ margin: "4px 0 0", padding: 0, listStyle: "none", display: "flex", flexWrap: "wrap", gap: "4px 16px", fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
                {CRITERIA.filter((id) => bands[id] != null).map((id) => (
                  <li key={id}>
                    {criterionName(t, id)} <b style={{ color: "var(--ds-text)" }}>{formatBand(bands[id] as number)}</b>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {status !== "empty" && (summary || issues.length > 0) && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="ds-sub-title">{t("ielts.result.q.feedback")}</div>
              {summary && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text)" }}>{summary}</p>}
              {issues.length > 0 && <CriterionFeedback issues={issues} />}
            </div>
          )}
          {done.length > 0 && (
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
              {done.map((d) => (
                <HistoryLink key={d.a.id} id={d.a.id} label={pieces.length > 1 ? t("mock.openPiece", { n: d.k + 1 }) : t("mock.openHistory")} />
              ))}
            </div>
          )}
        </div>
      </details>
    </li>
  );
}

function Actions({ onNew, end = false }: { onNew: () => void; end?: boolean }) {
  const { t } = useI18n();
  return (
    <ResultActions label={end ? t("ielts.result.actionsEnd") : t("practice.result.actions")}>
      <button type="button" onClick={onNew} className="ds-btn">
        <Icon name="refresh" />
        <span>{t("mock.again")}</span>
      </button>
      <Link href="/practice" className="ds-btn ds-btn-outline">
        <Icon name="back" />
        <span>
          {t("nav.backTo")} {t("nav.practice")}
        </span>
      </Link>
    </ResultActions>
  );
}

/** After the test: the summary (band in plain words, goal, next steps, actions), the four
 * criteria, then each part with its questions (recording, transcript and feedback fold out). */
export function Report({ plan, answers, onNew }: { plan: MockStep[]; answers: Answers; onNew: () => void }) {
  const { t } = useI18n();
  const partsId = useId();
  const report = mockReport(plan.map((s, i) => ({ part: s.part, bands: answerBands(answers[i]) })));
  const { overall } = report;
  const shown = shownBand(overall);
  const grading = answers.filter((a) => isBusy(a, "grading")).length;
  const quota = quotaMessage(answers);
  const graded = gradedAnswers(plan.map((s, i) => ({ answer: answers[i], question: s.question })));
  const bands = Object.fromEntries(CRITERIA.map((id) => [id, overall.criteria[id].band]));
  const steps = shown.band != null ? nextSteps(graded, bands) : [];
  const focus = shown.band != null ? weakestCriterion(bands, (id) => bestExample(graded, id) != null) : null;

  const noBand: NoBand =
    grading > 0
      ? { title: t("mock.report.waiting"), text: t("mock.report.grading", { n: grading }), icon: "loading", spin: true }
      : (() => {
          const shared = sharedNoScoreReason(answers);
          return { ...noBandSummary(t, { ...shared, withBands: overall.answers, pronOnly: CRITERIA.every((id) => id === "pronunciation" || overall.criteria[id].band == null) }), icon: noBandIcon(shared.reason) };
        })();

  const status: ReactNode = (
    <>
      {grading > 0 && shown.band != null && (
        <p style={{ margin: 0, display: "flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
          <Icon name="loading" spin />
          {t("mock.report.grading", { n: grading })}
        </p>
      )}
      {lockedAnswers(answers) > 0 && <LockedUpgrade />}
      {quota && (
        <p role="alert" style={{ margin: 0, display: "flex", gap: 6, alignItems: "baseline", fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
          <Icon name="loadFailed" />
          <span>
            {quota} {t("mock.quotaRest")}
          </span>
        </p>
      )}
    </>
  );

  const basis = (
    <details className="br-fold" style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
      <summary style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44 }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          {overall.answers > 0 && <>{t("ielts.result.basis", { n: overall.answers, total: plan.length })} </>}
          <span style={{ color: "var(--ds-primary)", fontWeight: 600 }}>{t("ielts.result.how")}</span>
        </span>
        <span className="br-chev" aria-hidden="true">
          <Icon name="chevronDown" />
        </span>
      </summary>
      <div className="br-fold-body">
        <p style={{ margin: 0 }}>{t("mock.report.basis", { n: overall.answers, total: plan.length })}</p>
        <p style={{ margin: 0 }}>{t("mock.report.disclaimer")}</p>
      </div>
    </details>
  );

  return (
    <div className="fade" style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)", minWidth: 0 }}>
      <ResultSummary kicker={t("mock.report.title")} shown={shown} noBand={noBand} status={status} steps={steps} allGood allGoodText={t("ielts.result.next.allGoodMock")} actions={<Actions onNew={onNew} />} basis={basis} />

      {overall.answers > 0 && (
        <CriteriaBreakdown
          focus={focus}
          rows={CRITERIA.map((id) => ({
            id,
            band: overall.criteria[id].band,
            pending: grading > 0 && overall.criteria[id].band == null,
            noScore: grading > 0 ? undefined : t("ielts.result.crit.notScored"), // nothing more is coming
            details:
              overall.criteria[id].answers > 0 ? (
                <>
                  <CriterionFeedback advice={graderAdvice(graded, id) ?? undefined} />
                  <p className="ds-hint">{t("ielts.result.crit.from", { n: overall.criteria[id].answers })}</p>
                </>
              ) : undefined,
          }))}
        />
      )}

      <section aria-labelledby={partsId} style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)", minWidth: 0 }}>
        <div>
          <h2 id={partsId} className="ds-section-title">
            {t("ielts.result.parts.title")}
          </h2>
          <p className="ds-hint">{t("ielts.result.parts.hint")}</p>
        </div>
        {PARTS.map((part) => {
          const steps = plan.map((s, i) => ({ s, i })).filter(({ s }) => s.part === part);
          if (steps.length === 0) return null;
          const sum = shownBand(report.parts[part]);
          const answered = steps.filter(({ i }) => answers[i]?.status === "sent").length;
          return (
            <section key={part} className="ds-card ds-section" style={{ minWidth: 0, gap: 0 }} aria-label={t(PART_INFO[part].title)}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                <h3 style={{ margin: 0, font: "700 var(--text-base)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t(PART_INFO[part].title)}</h3>
                <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
                  {sum.band != null ? <b style={{ color: "var(--ds-text)" }}>{t("mock.bandShort", { band: formatBand(sum.band) })}</b> : t("ielts.result.part.noBand")}
                  {" · "}
                  {t("mock.report.answered", { n: answered, total: steps.length })}
                </span>
              </div>
              <ol style={{ margin: "6px 0 0", padding: 0, listStyle: "none" }}>
                {steps.map(({ s, i }, n) => (
                  <QuestionRow key={i} step={s} answer={answers[i]} n={n + 1} />
                ))}
              </ol>
            </section>
          );
        })}
      </section>

      <p className="ds-hint" style={{ textAlign: "center" }}>
        {t("mock.report.disclaimer")}
      </p>
      <div style={{ display: "flex", justifyContent: "center" }}>
        <div style={{ width: "100%", maxWidth: 480 }}>
          <Actions onNew={onNew} end />
        </div>
      </div>
    </div>
  );
}
