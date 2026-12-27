"use client";

import Link from "next/link";
import { Icon } from "@/components/icon";
import { BandShort, HistoryLink } from "@/components/examiner-ui";
import { PART_INFO } from "@/lib/ielts-api";
import { CRITERIA, criterionBands, mockReport, summarizeBands, type MockStep } from "@/lib/mock-test";
import { answerBands, isBusy, quotaMessage, type Answer, type Answers } from "@/lib/ielts-flow/mock-answers";
import { bandColor, formatBand } from "@/lib/band";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { PARTS, chip } from "./shared";

function AnswerRow({ step, answer, n }: { step: MockStep; answer: Answer | undefined; n: number }) {
  const { t } = useI18n();
  const band = summarizeBands([{ part: step.part, bands: answerBands(answer) }]).band;
  let status: React.ReactNode;
  if (!answer) status = t("mock.row.notAnswered");
  else if (answer.status === "skipped") status = t("mock.row.skipped");
  else if (answer.pieces.some((p) => p.state === "sending")) status = t("mock.sending");
  else if (isBusy(answer, "grading")) status = t("history.pending");
  else if (band != null) status = <BandShort band={band} />;
  else if (answer.pieces.some((p) => p.state === "done" && p.stale)) status = t("mock.notScoredYet");
  else status = t("mock.notScored");
  const pieces = answer?.status === "sent" ? answer.pieces : [];
  const failed = pieces.flatMap((p) => (p.state === "failed" ? [p.quota ? t("mock.quotaShort") : p.error] : []));
  const links = pieces.flatMap((p, k) => (p.state === "done" ? [{ id: p.attempt.id, k }] : []));
  const stale = pieces.some((p) => p.state === "done" && p.stale);
  // Scored, but without the AI criteria (FC, LR, GRA): the free AI was busy or its daily limit was used up.
  const noAi =
    !stale &&
    pieces.some((p) => {
      if (p.state !== "done" || p.attempt.gradingStatus === "pending") return false;
      const b = criterionBands(p.attempt.rubric);
      return b.fluency_coherence == null && b.lexical_resource == null && b.grammatical_range_accuracy == null;
    });
  return (
    <li style={{ display: "flex", flexDirection: "column", gap: 4, padding: "10px 0", borderTop: "1px solid var(--ds-border-subtle)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline" }}>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text)", minWidth: 0 }}>
          {step.part === "part2" ? step.question : `${n}. ${step.question}`}
          {step.part !== "part2" && step.followup && <span style={{ ...chip, marginLeft: 6, background: "var(--ds-primary-50)", color: "var(--ds-primary)" }}>{t("live.followupRow")}</span>}
        </span>
        <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", whiteSpace: "nowrap" }}>{status}</span>
      </div>
      {failed.length > 0 && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-danger)" }}>{failed[0]}</div>}
      {stale && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("mock.notScoredYetHint")}</div>}
      {noAi && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-warning)" }}>{t("mock.noAiScore")}</div>}
      {links.length > 0 && (
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          {links.map((l) => (
            <HistoryLink key={l.id} id={l.id} label={links.length > 1 || (answer?.status === "sent" && answer.pieces.length > 1) ? t("mock.openPiece", { n: l.k + 1 }) : t("mock.openHistory")} />
          ))}
        </div>
      )}
    </li>
  );
}

/** After the test: the overall band, the criteria, and each part with its answers. */
export function Report({ plan, answers, onNew }: { plan: MockStep[]; answers: Answers; onNew: () => void }) {
  const { t } = useI18n();
  const report = mockReport(plan.map((s, i) => ({ part: s.part, bands: answerBands(answers[i]) })));
  const { overall } = report;
  const grading = answers.filter((a) => isBusy(a, "grading")).length;
  const quota = quotaMessage(answers);
  const criterion = (id: string) => t(`rubric.criterion.${id}` as MessageKey);
  return (
    <div className="fade" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="ds-card" style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", gap: 20, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ textAlign: "center", minWidth: 120 }}>
            <div style={{ font: "800 var(--text-4xl)/1.1 var(--font-display)", color: overall.band != null ? bandColor(overall.band) : "var(--ds-text-muted)" }}>
              {overall.band != null ? formatBand(overall.band) : "–"}
            </div>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", fontWeight: 600 }}>{t("mock.report.overall")}</div>
          </div>
          <div style={{ flex: "1 1 240px", display: "flex", flexDirection: "column", gap: 6 }}>
            <h2 style={{ margin: 0, font: "700 var(--text-lg)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t("mock.report.title")}</h2>
            <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
              {overall.band == null
                ? grading > 0
                  ? t("mock.report.waiting")
                  : t("mock.report.noBand")
                : t("mock.report.basis", { n: overall.answers, total: plan.length })}
            </div>
            {overall.missing.length > 0 && (
              <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-warning)" }}>{t("mock.report.missing", { missing: overall.missing.map(criterion).join(", ") })}</div>
            )}
            {grading > 0 && (
              <div role="status" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
                <Icon name="loading" spin />
                {t("mock.report.grading", { n: grading })}
              </div>
            )}
            {quota && (
              <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
                {quota} {t("mock.quotaRest")}
              </div>
            )}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {CRITERIA.map((id) => {
            const c = overall.criteria[id];
            return (
              <div key={id} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <span style={{ flex: "0 1 190px", minWidth: 120, fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text)" }}>{criterion(id)}</span>
                <div style={{ flex: "1 1 120px", height: 8, background: "var(--ds-surface-muted)", borderRadius: 99, overflow: "hidden" }}>
                  <div style={{ height: "100%", borderRadius: 99, background: `var(--ds-crit-${{ fluency_coherence: "fc", lexical_resource: "lr", grammatical_range_accuracy: "gra", pronunciation: "pron" }[id]})`, width: `${((c.band ?? 0) / 9) * 100}%` }} />
                </div>
                <span style={{ width: 44, textAlign: "right", fontSize: "var(--text-sm)", fontWeight: 800, color: "var(--ds-text)" }}>{c.band != null ? formatBand(c.band) : "–"}</span>
              </div>
            );
          })}
        </div>
        <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("mock.report.disclaimer")}</div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: 16 }}>
        {PARTS.map((part) => {
          const steps = plan.map((s, i) => ({ s, i })).filter(({ s }) => s.part === part);
          const sum = report.parts[part];
          const answered = steps.filter(({ i }) => answers[i]?.status === "sent").length;
          return (
            <section key={part} className="ds-card" style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 6 }} aria-label={t(PART_INFO[part].title)}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                <h3 style={{ margin: 0, font: "700 var(--text-base)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t(PART_INFO[part].title)}</h3>
                <span style={{ font: "800 var(--text-lg)/1.2 var(--font-display)", color: sum.band != null ? bandColor(sum.band) : "var(--ds-text-muted)" }}>
                  {sum.band != null ? formatBand(sum.band) : "–"}
                </span>
              </div>
              <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", marginBottom: 4 }}>{t("mock.report.answered", { n: answered, total: steps.length })}</div>
              <ol style={{ margin: 0, padding: 0, listStyle: "none" }}>
                {steps.map(({ s, i }, n) => (
                  <AnswerRow key={i} step={s} answer={answers[i]} n={n + 1} />
                ))}
              </ol>
            </section>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
        <Link href="/practice" className="ds-btn ds-btn-outline">
          <Icon name="back" />
          <span>{t("nav.backTo")} {t("nav.practice")}</span>
        </Link>
        <button onClick={onNew} className="ds-btn">
          <Icon name="refresh" />
          <span>{t("mock.again")}</span>
        </button>
      </div>
    </div>
  );
}
