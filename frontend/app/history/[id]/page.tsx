"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { AppShell } from "@/components/app-shell";
import { ImprovedAnswerBox, SampleAnswerBox } from "@/components/answer-coach";
import { PhrasingMarks } from "@/components/phrasing-marks";
import { RubricPanel } from "@/components/rubric-panel";
import { WordTips } from "@/components/word-tips";
import { fetchPronunciationAttempt, resolveAudioUrl } from "@/lib/pronunciation-api";
import { scoreColor } from "@/lib/score-color";
import { useI18n } from "@/lib/i18n";
import { formatDateTime, taskLabel } from "@/lib/task-labels";
import { Icon } from "@/components/icon";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { ErrorState } from "@/components/error-state";
import { isClientError, queryView } from "@/lib/query-state";
import { StoredAudio } from "@/components/stored-audio";

const IELTS = ["part1", "part2", "part3"];

// One attempt from the history: the recording, transcript, scores, rubric, pronunciation
// tips, and the model / improved answers.
export default function AttemptPage() {
  const { t, locale } = useI18n();
  const { id } = useParams<{ id: string }>();
  const q = useQuery({
    queryKey: queryKeys.attempt(id),
    queryFn: () => fetchPronunciationAttempt(id),
    refetchInterval: (s) => (s.state.data?.gradingStatus === "pending" ? 3000 : false),
    // A 4xx (deleted attempt, bad id) will not change: don't refetch it behind the learner's back.
    refetchOnWindowFocus: (query) => !isClientError(query.state.error),
    refetchOnReconnect: (query) => !isClientError(query.state.error),
  });
  const a = q.data;
  const view = queryView(q);
  const ielts = a ? IELTS.includes(a.taskType) : false;

  return (
    <AppShell width={860}>
      <div className="fade" style={{ maxWidth: 860, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <Link href="/history" className="ds-back">
          <Icon name="back" />
          <span>{t("history.back")}</span>
        </Link>
        {view.loading && (
          <Loading style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <SkeletonCard lines={2} height={150} />
            <SkeletonCard lines={3} height={170} />
          </Loading>
        )}
        {view.failed && (
          <div className="ds-card">
            {/* 404 or a bad id (400 "invalid attempt id"): retrying cannot help. */}
            {isClientError(q.error) ? (
              <ErrorState title={t("history.notFound")} message={t("history.notFoundBody")} />
            ) : (
              <ErrorState message={t("history.err.loadAttempt")} onRetry={() => void q.refetch()} retrying={view.retrying} />
            )}
          </div>
        )}
        {a && (
          <>
            <div className="ds-card ds-section">
              <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
                <span style={{ padding: "1px 8px", borderRadius: 99, background: "var(--ds-primary-50)", color: "var(--ds-primary)", fontWeight: 600 }}>
                  {taskLabel(t, a.taskType)}
                </span>
                <span>{formatDateTime(a.createdAt, locale)}</span>
              </div>
              <div style={{ font: "600 var(--text-lg)/1.45 var(--font-display)", whiteSpace: "pre-line" }}>
                {a.taskType === "shadowing" ? a.referenceText : a.taskPrompt}
              </div>
              {ielts && a.taskPrompt && (
                <div>
                  <SampleAnswerBox taskType={a.taskType} question={a.taskPrompt} />
                </div>
              )}
            </div>

            <div className="ds-card ds-section">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <h2 className="ds-section-title">{t("common.youSaid")}</h2>
                <StoredAudio controls src={resolveAudioUrl(a.audioUrl)} style={{ height: 32 }} />
              </div>
              <div style={{ fontSize: "var(--text-base)", lineHeight: 1.7 }}>{a.recognizedText || t("common.notRecognized")}</div>
              <div style={{ display: "flex", gap: 18, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", flexWrap: "wrap" }}>
                <span>
                  {t("common.accuracy")} <b style={{ color: scoreColor(a.overallScore) }}>{Math.round(a.overallScore)}</b>
                </span>
                <span>
                  {t("common.fluency")} <b style={{ color: scoreColor(a.fluencyScore) }}>{Math.round(a.fluencyScore)}</b>
                </span>
                {a.prosodyScore != null && (
                  <span>
                    {t("common.prosody")} <b style={{ color: scoreColor(a.prosodyScore) }}>{Math.round(a.prosodyScore)}</b>
                  </span>
                )}
                <span>{t("common.azureScale")}</span>
              </div>
            </div>

            <PhrasingMarks words={a.wordScores} />
            {a.rubric && <RubricPanel rubric={a.rubric} grader={a.grader} pendingSecs={a.gradingStatus === "pending" ? 0 : undefined} fluency={a.fluency} />}
            <WordTips words={a.wordScores} />
            {ielts && (a.recognizedText ?? "").split(/\s+/).length >= 3 && <ImprovedAnswerBox attemptId={a.id} initial={a.improvedAnswer} />}
          </>
        )}
      </div>
    </AppShell>
  );
}
