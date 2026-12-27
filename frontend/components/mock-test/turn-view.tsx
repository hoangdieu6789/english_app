"use client";

// One step of the running mock test: the step dots, the question (or cue card), the Part 2
// preparation notes, the answer controls, and the background grading line.

import { Icon } from "@/components/icon";
import { ExaminerSpeaking, ExaminerThinking, GradingLine } from "@/components/examiner-ui";
import { PART_INFO } from "@/lib/ielts-api";
import { speakNatural } from "@/lib/text-to-speech";
import { formatSecs } from "@/lib/use-recorder";
import { examinerLine, stepInPart } from "@/lib/mock-test";
import { isBusy, quotaMessage } from "@/lib/ielts-flow/mock-answers";
import { useI18n } from "@/lib/i18n";
import { AnswerControls } from "./answer-controls";
import { StepIndicator } from "./step-indicator";
import { chip } from "./shared";
import type { MockTestFlow } from "./use-mock-test";

export function TurnView({ m }: { m: MockTestFlow }) {
  const { t } = useI18n();
  const { steps: shown, idx, phase, roundOff, answers, prepLeft } = m;
  const step = shown[idx];
  if (!step) return null;
  const pos = stepInPart(shown, idx);
  const part2 = step.part === "part2";
  const isFollowup = step.part !== "part2" && step.followup === true;
  const sentCount = answers.filter((a) => a?.status === "sent").length;
  const gradingCount = answers.filter((a) => isBusy(a, "grading")).length;
  const quota = quotaMessage(answers);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="ds-card" style={{ padding: "var(--ds-card-pad)" }}>
        <div style={{ marginBottom: 16 }}>
          <StepIndicator plan={shown} idx={idx} answers={answers} />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 18 }}>
          <span style={{ ...chip, background: "var(--ds-info-bg)", color: "var(--ds-info)" }}>{t(PART_INFO[step.part].title)}</span>
          <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
            {t("ielts.topic", { topic: step.topic })}
            {!part2 && t("ielts.questionOf", { n: pos.n, total: pos.total })}
          </span>
          {isFollowup && <span style={{ ...chip, background: "var(--ds-primary-50)", color: "var(--ds-primary)" }}>{t("ielts.followup.badge")}</span>}
          {roundOff && <span style={{ ...chip, background: "var(--ds-primary-50)", color: "var(--ds-primary)" }}>{t("live.roundOff")}</span>}
        </div>

        <div style={{ textAlign: "center" }} aria-live="polite" aria-atomic="true">
          <div style={{ font: "600 var(--text-2xl)/1.4 var(--font-display)", color: "var(--ds-text)" }}>{roundOff ?? step.question}</div>
          {roundOff && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginTop: 8 }}>{t("live.roundOffHint")}</div>}
          {step.part === "part2" && !roundOff && (
            <div style={{ display: "inline-block", textAlign: "left", marginTop: 12, fontSize: "var(--text-base)", color: "var(--ds-text-secondary)" }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>You should say:</div>
              <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.7, listStyle: "disc" }}>
                {step.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}
          {step.part === "part3" && step.prompt && (
            <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginTop: 8 }}>{t("ielts.relatedPart2", { prompt: step.prompt })}</div>
          )}
        </div>
        <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
          {phase === "asking" && <ExaminerSpeaking />}
          {phase === "thinking" && <ExaminerThinking />}
          {phase !== "recording" && phase !== "asking" && phase !== "starting" && phase !== "thinking" && (
            <button onClick={() => void speakNatural(roundOff ?? examinerLine(shown, idx))} className="ds-btn ds-btn-outline ds-btn-sm">
              <Icon name="listen" />
              <span>{t("ielts.listenQuestion")}</span>
            </button>
          )}
        </div>

        {part2 && !roundOff && (phase === "prep" || phase === "starting" || phase === "recording") && (
          <div style={{ marginTop: 18, display: "flex", flexDirection: "column", gap: 8 }}>
            {phase === "prep" && (
              <div role="timer" style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: prepLeft > 0 ? "var(--ds-text-secondary)" : "var(--ds-primary)" }}>
                {prepLeft > 0 ? t("ielts.prepTime", { time: formatSecs(prepLeft) }) : t("ielts.prepOver")}
              </div>
            )}
            <label htmlFor="mock-notes" style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
              {t("mock.notes")}
            </label>
            <textarea
              id="mock-notes"
              value={m.notes}
              onChange={(e) => m.setNotes(e.target.value)}
              placeholder={t("ielts.notesPlaceholder")}
              rows={4}
              style={{
                width: "100%",
                padding: 12,
                fontSize: "var(--text-sm)",
                fontFamily: "inherit",
                borderRadius: "var(--ds-radius-md)",
                border: "1px solid var(--ds-border-subtle)",
                background: "var(--ds-surface-subtle)",
                color: "var(--ds-text)",
                resize: "vertical",
              }}
            />
          </div>
        )}

        <AnswerControls m={m} />
      </div>

      {quota && (
        <div role="alert" className="ds-card" style={{ padding: "var(--ds-card-pad-sm) var(--ds-card-pad)", fontSize: "var(--text-sm)", color: "var(--ds-danger)", textAlign: "center" }}>
          {quota} {t("mock.quotaRest")}
        </div>
      )}
      {sentCount > 0 && <GradingLine sent={sentCount} grading={gradingCount} centered />}
    </div>
  );
}
