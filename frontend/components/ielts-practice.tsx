"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { Waveform } from "@/components/charts/waveform";
import { SampleAnswerBox } from "@/components/answer-coach";
import { IeltsAnswerResult } from "@/components/ielts-answer-result";
import {
  PART_INFO,
  cueCardText,
  fetchFollowup,
  fetchNextQuestionSet,
  listQuestionSets,
  type Followup,
  type IeltsPart,
  type QuestionSet,
} from "@/lib/ielts-api";
import { MAX_FOLLOWUP_TURNS, answerSummary, canAskFollowup, createRequestGuard, followupTurns, type FollowupTurn } from "@/lib/examiner";
import { fetchPronunciationAttempt, submitPronunciationAttempt, type PronunciationAttempt } from "@/lib/pronunciation-api";
import { speakEnglish } from "@/lib/text-to-speech";
import { MAX_ANSWER_SECONDS, formatSecs, useRecorder } from "@/lib/use-recorder";
import { useI18n } from "@/lib/i18n";
import { ApiError } from "@/lib/http";
import { Icon } from "@/components/icon";
import { ErrorState } from "@/components/error-state";
import { queryView } from "@/lib/query-state";
import { Loading, Skeleton, SkeletonCard } from "@/components/skeleton";
import { LivePractice } from "@/components/live-practice";
import { Toggle } from "@/components/live-turn";

const PREP_SECONDS = 60; // Part 2 preparation time, as in the real test

type Phase = "ready" | "prep" | "recording" | "processing" | "result" | "error";

/** Class homework (CLS-002): the set is fixed to the assignment's frozen items of this part;
 * no other topic, done sets, live mode or AI follow-ups. Each answer carries the assignment id
 * and the item's position (the server checks both and keeps the band for the teacher). */
export type HomeworkMode = {
  assignmentId: string;
  set: QuestionSet;
  /** The item position of each question (Part 2: one). */
  positions: number[];
  /** Graded tries left per question (same order as positions), when the part opened; the
   * screen counts down itself after each graded answer. 0: no "Answer again". */
  triesLeft: number[];
  startIndex: number;
  badge: string;
  finishLabel: string;
  onFinish: () => void;
  onAnswered: () => void;
};

export function IeltsPractice({ part, homework }: { part: IeltsPart; homework?: HomeworkMode }) {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  // Each request asks the backend for a set this learner has not done (exclude = set on screen).
  const [request, setRequest] = useState<{ n: number; exclude?: string }>({ n: 0 });
  const [picked, setPicked] = useState<QuestionSet | null>(null); // a done set chosen to redo
  const [showDone, setShowDone] = useState(false);
  const next = useQuery({
    queryKey: queryKeys.ieltsNext(part, request),
    queryFn: () => fetchNextQuestionSet(part, request.exclude),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    enabled: !homework,
  });
  const doneSets = useQuery({
    queryKey: queryKeys.ieltsSetsByPart(part),
    queryFn: () => listQuestionSets(part),
    enabled: showDone,
  });
  const set = homework ? homework.set : (picked ?? next.data?.set ?? null);
  const [qIndex, setQIndex] = useState(homework?.startIndex ?? 0);
  const [phase, setPhase] = useState<Phase>("ready");
  const [prepLeft, setPrepLeft] = useState(PREP_SECONDS);
  const [notes, setNotes] = useState("");
  const [waitSecs, setWaitSecs] = useState(0);
  const [result, setResult] = useState<PronunciationAttempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Homework: graded tries left per question, and the result shown before "Answer again" (kept
  // on screen when the server says no try is left).
  const [hwTries, setHwTries] = useState<number[]>(() => homework?.triesLeft ?? []);
  const lastResultRef = useRef<PronunciationAttempt | null>(null);
  // Focus after "Answer again" (the Record button) and after a refused try (the alert, scrolled
  // into view: it sits above the result the view is scrolled to).
  const recordBtnRef = useRef<HTMLButtonElement>(null);
  const refusalRef = useRef<HTMLDivElement>(null);
  const noTriesRef = useRef<HTMLParagraphElement>(null);
  const [focusTarget, setFocusTarget] = useState<"record" | "refusal" | null>(null);
  const refusalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hwIndex = part === "part2" ? 0 : qIndex;
  const triesHere = homework ? (hwTries[hwIndex] ?? 0) : Infinity;
  const prepRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const waitRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Examiner mode (Part 1 / 3): earlier turns of the conversation and the follow-up on screen.
  const [thread, setThread] = useState<FollowupTurn[]>([]);
  const [followup, setFollowup] = useState<Followup | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  // A follow-up reply that comes back after the learner moved on is dropped (see askFollowup).
  const [askGuard] = useState(createRequestGuard);
  // Live mode (Part 1 / 3): the hands-free examiner goes through the set (components/live-practice.tsx).
  const [live, setLive] = useState(false);
  const liveOn = live && part !== "part2" && !homework;
  const setQuestion = !set ? "" : part === "part2" ? set.prompt : (set.questions[qIndex] ?? "");
  const question = followup?.question ?? setQuestion;
  const taskPrompt = set && part === "part2" ? cueCardText(set) : question;

  const recorder = useRecorder(
    MAX_ANSWER_SECONDS,
    (wav) => submit(wav),
    (err) => {
      setError(err.message);
      setPhase("error");
    },
  );

  function clearTimers() {
    if (prepRef.current) clearInterval(prepRef.current);
    if (waitRef.current) clearInterval(waitRef.current);
    prepRef.current = waitRef.current = null;
  }
  useEffect(() => () => clearTimers(), []);

  function reset() {
    askGuard.cancel();
    clearTimers();
    recorder.cancel();
    setPhase("ready");
    setResult(null);
    setError(null);
    setAskError(null);
    setPrepLeft(PREP_SECONDS);
    setNotes("");
  }

  function startPrep() {
    setPhase("prep");
    setPrepLeft(PREP_SECONDS);
    prepRef.current = setInterval(() => {
      setPrepLeft((s) => {
        if (s <= 1) {
          if (prepRef.current) clearInterval(prepRef.current);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
  }

  async function startRecording() {
    clearTimers();
    setError(null);
    try {
      await recorder.start();
      setPhase("recording");
    } catch {
      setError(t("common.micDenied"));
      setPhase("error");
    }
  }

  async function submit(wav: Blob) {
    setPhase("processing");
    setWaitSecs(0);
    const startedAt = Date.now();
    waitRef.current = setInterval(() => setWaitSecs(Math.floor((Date.now() - startedAt) / 1000)), 500);
    try {
      const index = part === "part2" ? 0 : qIndex;
      const position = homework ? homework.positions[index] : undefined;
      const attempt = await submitPronunciationAttempt(wav, "", {
        type: part,
        prompt: taskPrompt,
        questionSetId: set?.id,
        ...(homework && position !== undefined ? { assignmentId: homework.assignmentId, position } : {}),
      });
      if (homework) {
        spendTry(index);
        homework.onAnswered();
      }
      lastResultRef.current = null;
      setResult(attempt);
      setPhase("result");
      queryClient.invalidateQueries({ queryKey: queryKeys.ieltsSetsByPart(part) });
      queryClient.invalidateQueries({ queryKey: queryKeys.progressSummary() });
      queryClient.invalidateQueries({ queryKey: queryKeys.review() }); // new weak words
      // The AI grades FC/LR/GRA in the background: keep the timer running until it is done.
      if (attempt.gradingStatus !== "pending") stopWaitTimer();
    } catch (err) {
      stopWaitTimer();
      const code = err instanceof ApiError ? err.code : "";
      const status = err instanceof ApiError ? err.status : 0;
      if (homework && status === 422) spendTry(part === "part2" ? 0 : qIndex); // Azure answered: the try is used
      if (homework && code === "assignment_no_tries") {
        // No graded try left (e.g. used in another tab): keep the last result and go on.
        setHwTries((tries) => tries.map((n, i) => (i === (part === "part2" ? 0 : qIndex) ? 0 : n)));
        setError(err instanceof Error ? err.message : t("common.scoringFailed"));
        setFocusTarget("refusal");
        if (lastResultRef.current) {
          setResult(lastResultRef.current);
          setPhase("result");
          return;
        }
      }
      setError(err instanceof Error ? err.message : t("common.scoringFailed"));
      setPhase("error");
    }
  }

  useEffect(() => {
    if (!focusTarget) return;
    if (focusTarget === "record") {
      if (phase !== "ready") return;
      recordBtnRef.current?.focus();
    } else {
      const el = phase === "result" ? refusalRef.current : noTriesRef.current;
      if (!el) return;
      // After the kept result's arrival focus and scroll (band-result FADE_MS), so the alert
      // above it ends up in view and focused.
      if (refusalTimer.current) clearTimeout(refusalTimer.current);
      refusalTimer.current = setTimeout(() => {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        el.focus({ preventScroll: true });
      }, 400);
    }
    setFocusTarget(null);
  }, [focusTarget, phase]);
  useEffect(
    () => () => {
      if (refusalTimer.current) clearTimeout(refusalTimer.current);
    },
    [],
  );

  function spendTry(index: number) {
    setHwTries((tries) => tries.map((n, i) => (i === index ? Math.max(0, n - 1) : n)));
  }

  function stopWaitTimer() {
    if (waitRef.current) clearInterval(waitRef.current);
    waitRef.current = null;
  }

  // Poll the attempt while the AI is still grading; the panel fills in when it is done.
  const graded = useQuery({
    queryKey: queryKeys.attempt(result?.id),
    queryFn: async () => {
      const a = await fetchPronunciationAttempt(result!.id);
      if (a.gradingStatus !== "pending") {
        stopWaitTimer();
        queryClient.invalidateQueries({ queryKey: queryKeys.progressSummary() });
        queryClient.invalidateQueries({ queryKey: queryKeys.ieltsSetsByPart(part) });
      }
      return a;
    },
    enabled: result?.gradingStatus === "pending",
    refetchInterval: (q) => (q.state.data && q.state.data.gradingStatus !== "pending" ? false : 2000),
    gcTime: 0,
  });
  const shown = result && graded.data?.id === result.id ? graded.data : result;
  const pendingSecs = shown?.gradingStatus === "pending" ? waitSecs : undefined;

  function stopRecording() {
    try {
      const wav = recorder.stop();
      if (wav) submit(wav);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.noAudio"));
      setPhase("error");
    }
  }

  function exitFollowup() {
    askGuard.cancel();
    setAsking(false);
    setThread([]);
    setFollowup(null);
    setAskError(null);
  }

  // A new set (from the query or a redo) or another part: a reply in flight is for the old one.
  // Leaving the page (unmount) also drops it.
  const setId = set?.id;
  useEffect(() => {
    askGuard.cancel();
    return () => askGuard.cancel();
  }, [askGuard, part, setId]);

  // Ask the AI examiner for a question that builds on the answer on screen.
  async function askFollowup() {
    if (!set || (part !== "part1" && part !== "part3") || !shown?.recognizedText) return;
    const turns = followupTurns(thread, question, shown.recognizedText);
    const id = askGuard.begin();
    setAsking(true);
    setAskError(null);
    try {
      const next = await fetchFollowup(part, set.topic, turns);
      // The learner moved on while the examiner was thinking: this question is for an old set.
      if (!askGuard.isCurrent(id)) return;
      reset();
      setThread(turns);
      setFollowup(next);
    } catch (err) {
      if (!askGuard.isCurrent(id)) return;
      setAskError(err instanceof Error ? err.message : t("ielts.followup.failed"));
    } finally {
      if (askGuard.isLatest(id)) setAsking(false);
    }
  }

  function newSet() {
    reset();
    exitFollowup();
    setPicked(null);
    setQIndex(0);
    setRequest((r) => ({ n: r.n + 1, exclude: set?.id }));
  }

  function nextQuestion() {
    if (homework && (part === "part2" || !set || qIndex + 1 >= set.questions.length)) {
      reset();
      homework.onFinish();
      return;
    }
    if (set && part !== "part2" && qIndex + 1 < set.questions.length) {
      reset();
      exitFollowup();
      setQIndex(qIndex + 1);
    } else newSet();
  }

  function redo(s: QuestionSet) {
    reset();
    exitFollowup();
    setPicked(s);
    setQIndex(0);
    setShowDone(false);
  }

  const busy = phase === "recording" || phase === "processing";
  const info = PART_INFO[part];
  const done = (doneSets.data ?? []).filter((s) => s.attemptCount > 0);
  const doneView = queryView(doneSets);

  if (!set) {
    const nextView = queryView(next);
    return nextView.failed ? (
      <div className="ds-card">
        <ErrorState message={t("ielts.loadFailed")} onRetry={() => void next.refetch()} retrying={nextView.retrying} />
      </div>
    ) : (
      // The shape of the question card while a set is found (it can take a few seconds).
      <Loading label={t("ielts.loadingSet")}>
        <SkeletonCard lines={4} height={260} />
      </Loading>
    );
  }

  const badge = homework
    ? { text: homework.badge, bg: "var(--ds-primary-50)", fg: "var(--ds-primary)" }
    : picked
    ? { text: t("ielts.badge.redo"), bg: "var(--ds-warning-bg)", fg: "var(--ds-warning)" }
    : next.data?.seen
      ? { text: t("ielts.badge.review"), bg: "var(--ds-warning-bg)", fg: "var(--ds-warning)" }
      : set.source === "generated"
        ? { text: t("ielts.badge.new"), bg: "var(--ds-success-bg)", fg: "var(--ds-success)" }
        : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div className="ds-card" style={{ padding: "var(--ds-card-pad)" }}>
        {/* The question card's name for heading navigation (the question is the visible focus). */}
        <h2 className="ds-sr-only">{t(info.title)}</h2>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18, gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span
              style={{
                fontSize: "var(--text-xs)",
                fontWeight: 600,
                padding: "3px 10px",
                borderRadius: 99,
                background: "var(--ds-info-bg)",
                color: "var(--ds-info)",
              }}
            >
              {t(info.title)}
            </span>
            <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
              {t("ielts.topic", { topic: set.topic })}
              {part !== "part2" &&
                (followup
                  ? t("ielts.followup.n", { n: thread.length })
                  : t("ielts.questionOf", { n: qIndex + 1, total: set.questions.length }))}
            </span>
            {followup && (
              <span style={{ fontSize: "var(--text-xs)", fontWeight: 600, padding: "2px 8px", borderRadius: 99, background: "var(--ds-primary-50)", color: "var(--ds-primary)" }}>
                {t("ielts.followup.badge")}
              </span>
            )}
            {badge && (
              <span style={{ fontSize: "var(--text-xs)", fontWeight: 600, padding: "2px 8px", borderRadius: 99, background: badge.bg, color: badge.fg }}>
                {badge.text}
              </span>
            )}
          </div>
          {!homework && <div style={{ display: "flex", gap: 4 }}>
            <button onClick={() => setShowDone((v) => !v)} disabled={busy || asking} className="ds-btn ds-btn-text ds-btn-sm" aria-expanded={showDone}>
              <Icon name="history" />
              <span>{t("ielts.doneSets")}</span>
            </button>
            <button onClick={newSet} disabled={busy || asking} className="ds-btn ds-btn-text ds-btn-sm">
              <span>{t("ielts.otherTopic")}</span>
              <Icon name="refresh" />
            </button>
          </div>}
        </div>

        {next.data && !picked && !homework && (
          <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", marginTop: -10, marginBottom: 14 }}>
            {next.data.seen
              ? t("ielts.findingMore")
              : t("ielts.unseenLeft", { n: next.data.unseenCount, part: t(info.title).split(" · ")[0] })}
          </div>
        )}

        {showDone && (
          <div
            style={{
              marginBottom: 18,
              padding: 12,
              borderRadius: "var(--ds-radius-md)",
              background: "var(--ds-surface-subtle)",
              border: "1px solid var(--ds-border-subtle)",
              maxHeight: 260,
              overflowY: "auto",
            }}
          >
            {doneView.loading ? (
              <Loading style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} w="100%" h={36} r="var(--ds-radius-md)" />
                ))}
              </Loading>
            ) : doneView.failed ? (
              <ErrorState compact message={t("ielts.loadFailed")} onRetry={() => void doneSets.refetch()} retrying={doneView.retrying} />
            ) : done.length === 0 ? (
              <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("ielts.noDoneSets")}</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {done.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => redo(s)}
                    disabled={busy || asking}
                    className="ds-btn ds-btn-text ds-btn-sm"
                    style={{ justifyContent: "space-between", width: "100%", textAlign: "left" }}
                  >
                    <span>{s.topic}</span>
                    <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", whiteSpace: "nowrap" }}>
                      {t("ielts.attempts", { n: s.attemptCount })}
                      {s.bestBand != null && t("ielts.best", { band: s.bestBand })}
                      {s.lastAttemptAt && ` · ${new Date(s.lastAttemptAt).toLocaleDateString(locale)}`}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {part !== "part2" && !homework && (
          <div style={{ marginBottom: 14 }}>
            <Toggle
              checked={live}
              disabled={busy || asking}
              onChange={(v) => {
                reset();
                exitFollowup();
                setLive(v);
              }}
              label={t("live.practiceMode")}
              hint={t("live.practiceModeHint")}
            />
          </div>
        )}

        {liveOn && (part === "part1" || part === "part3") ? (
          <LivePractice key={`${part}-${set.id}`} part={part} set={set} onNextSet={newSet} />
        ) : (
        <>
        {thread.length > 0 && (
          <div
            role="region"
            aria-label={t("ielts.followup.thread")}
            style={{
              marginBottom: 18,
              padding: 12,
              borderRadius: "var(--ds-radius-md)",
              background: "var(--ds-surface-subtle)",
              border: "1px solid var(--ds-border-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
              fontSize: "var(--text-sm)",
            }}
          >
            <div style={{ fontSize: "var(--text-xs)", fontWeight: 600, color: "var(--ds-text-muted)" }}>{t("ielts.followup.thread")}</div>
            {thread.map((turn, i) => (
              <div key={i} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{ color: "var(--ds-text)" }}>
                  <b>{t("ielts.followup.examiner")}:</b> {turn.question}
                </div>
                <div style={{ color: "var(--ds-text-secondary)" }}>
                  <b>{t("ielts.followup.you")}:</b> {answerSummary(turn.answer)}
                </div>
              </div>
            ))}
          </div>
        )}

        <div style={{ textAlign: "center", padding: "4px 0" }}>
          <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginBottom: 8 }}>{t(info.hint)}</div>
          {/* Screen readers announce the new examiner question (and why) when it comes in. */}
          <div aria-live="polite" aria-atomic="true">
            <div style={{ font: "600 var(--text-2xl)/1.4 var(--font-display)", color: "var(--ds-text)" }}>{question}</div>
            {followup?.why && (
              <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginTop: 8 }}>
                <Icon name="ai" style={{ marginRight: 6 }} />
                {followup.why}
              </div>
            )}
          </div>
          {part === "part2" && (
            <div style={{ display: "inline-block", textAlign: "left", marginTop: 12, fontSize: "var(--text-base)", color: "var(--ds-text-secondary)" }}>
              {/* Real cue-card wording stays in English; a translation hint follows (empty in English). */}
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                You should say:
                {t("ielts.cueHint") && (
                  <span style={{ fontWeight: 400, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginLeft: 8 }}>
                    ({t("ielts.cueHint")})
                  </span>
                )}
              </div>
              <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.7, listStyle: "disc" }}>
                {set.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}
          {part === "part3" && (
            <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginTop: 8 }}>{t("ielts.relatedPart2", { prompt: set.prompt })}</div>
          )}
          <div>
            <button onClick={() => speakEnglish(question)} className="ds-btn ds-btn-outline ds-btn-sm" style={{ marginTop: 14 }}>
              <Icon name="listen" />
              <span>{t("ielts.listenQuestion")}</span>
            </button>
          </div>
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
            <SampleAnswerBox key={taskPrompt} taskType={part} question={taskPrompt} />
          </div>
        </div>

        {phase === "prep" && (
          <div style={{ marginTop: 18, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: prepLeft > 0 ? "var(--ds-text-secondary)" : "var(--ds-primary)" }}>
              {prepLeft > 0 ? t("ielts.prepTime", { time: formatSecs(prepLeft) }) : t("ielts.prepOver")}
            </div>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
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
                resize: "vertical",
              }}
            />
          </div>
        )}

        <div
          style={{
            marginTop: 20,
            paddingTop: 20,
            borderTop: "1px solid var(--ds-border-subtle)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 14,
          }}
        >
          <div style={{ width: "100%", maxWidth: 520, height: 64, display: "grid", placeItems: "center" }}>
            <Waveform active={phase === "recording"} />
          </div>

          {(phase === "ready" || phase === "error") && homework && triesHere <= 0 && (
            // Homework: no graded try left for this question (the last result is kept).
            <>
              <p ref={noTriesRef} tabIndex={-1} role="status" style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", textAlign: "center", maxWidth: 460 }}>
                {t("hw.noTriesQuestion")}
              </p>
              <button onClick={nextQuestion} className="ds-btn ds-btn-lg" style={{ borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 }}>
                <span>{part === "part2" || !set || qIndex + 1 >= set.questions.length ? homework.finishLabel : t("ielts.nextQuestion")}</span>
                <Icon name="next" />
              </button>
            </>
          )}
          {(phase === "ready" || phase === "error") && !(homework && triesHere <= 0) && (
            <>
              <div style={{ display: "flex", gap: 10 }}>
                {part === "part2" && (
                  <button onClick={startPrep} className="ds-btn ds-btn-outline ds-btn-lg" style={{ borderRadius: "var(--ds-radius-full)", height: 56 }}>
                    <Icon name="timer" />
                    <span>{t("ielts.prepOneMinute")}</span>
                  </button>
                )}
                <button ref={recordBtnRef} onClick={startRecording} className="ds-btn ds-btn-lg" style={{ borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 }}>
                  <Icon name="record" size="lg" />
                  <span>{t("ielts.tapToAnswer")}</span>
                </button>
              </div>
              {error ? (
                <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
                  {error}
                </div>
              ) : (
                <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("ielts.maxSeconds", { s: MAX_ANSWER_SECONDS })}</div>
              )}
            </>
          )}
          {phase === "prep" && (
            <button onClick={startRecording} className="ds-btn ds-btn-lg" style={{ borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 }}>
              <Icon name="record" size="lg" />
              <span>{prepLeft > 0 ? t("ielts.startNow") : t("ielts.start")}</span>
            </button>
          )}
          {phase === "recording" && (
            <>
              <button
                onClick={stopRecording}
                className="ds-btn ds-btn-lg"
                style={{ borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56, animation: "recpulse 1.6s infinite" }}
              >
                <Icon name="stop" size="lg" />
                <span>{t("ielts.recordingStop", { time: formatSecs(recorder.secs), max: formatSecs(MAX_ANSWER_SECONDS) })}</span>
              </button>
              <div style={{ width: 220, height: 6, borderRadius: 99, background: "var(--ds-surface-muted)", overflow: "hidden" }} title={t("ielts.micLevel")}>
                <div
                  style={{
                    height: "100%",
                    width: `${Math.min(100, Math.round(recorder.level * 400))}%`,
                    background: recorder.quiet ? "var(--ds-danger)" : "var(--ds-success)",
                    transition: "width .2s",
                  }}
                />
              </div>
              {recorder.quiet ? (
                <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)", fontWeight: 600, textAlign: "center", maxWidth: 460 }}>
                  {t("ielts.quiet")}
                </div>
              ) : (
                <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-primary)", fontWeight: 600 }}>
                  {recorder.secs >= MAX_ANSWER_SECONDS - 10 ? t("ielts.almostOver") : t("practice.listening")}
                </div>
              )}
            </>
          )}
          {phase === "processing" && (
            <>
              <button disabled className="ds-btn ds-btn-lg" style={{ borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 }}>
                <Icon name="loading" size="lg" spin />
                <span>{t("ielts.scoringSecs", { s: waitSecs })}</span>
              </button>
              <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
                {t("ielts.scoringHint")}
              </div>
            </>
          )}
        </div>
        </>
        )}
      </div>

      {!liveOn && phase === "result" && shown && (() => {
        const inConversation = followup !== null;
        const canAsk = !homework && canAskFollowup(part, thread, shown.recognizedText);
        const atLimit = inConversation && !canAsk && (part === "part1" || part === "part3") && thread.length + 1 >= MAX_FOLLOWUP_TURNS;
        // In a conversation "Next" ends it and goes on with the set: the next set question after
        // the one that started it, or a new set after the last one.
        const nextLabel = inConversation
          ? qIndex + 1 >= set.questions.length
            ? t("ielts.followup.continueSet")
            : t("ielts.followup.continueQuestion")
          : part === "part2" || qIndex + 1 >= set.questions.length
            ? homework
              ? homework.finishLabel
              : t("ielts.nextSet")
            : t("ielts.nextQuestion");
        return (
          <>
          {homework && error && (
            <div ref={refusalRef} tabIndex={-1} role="alert" className="ds-card" style={{ padding: "var(--ds-card-pad-sm) var(--ds-card-pad)", fontSize: "var(--text-sm)", color: "var(--ds-danger)", scrollMarginTop: 80 }}>
              {error}
            </div>
          )}
          <IeltsAnswerResult
            key={shown.id}
            attempt={shown}
            pendingSecs={pendingSecs}
            onAgain={
              homework && triesHere <= 0
                ? undefined
                : () => {
                    lastResultRef.current = shown;
                    reset();
                    setFocusTarget("record");
                  }
            }
            onNext={nextQuestion}
            nextLabel={nextLabel}
            disabled={asking}
            followup={
              (canAsk || atLimit) && (
                <div className="ds-card ds-section" style={{ alignItems: "center", textAlign: "center" }}>
                  {canAsk && (
                    <>
                      <button onClick={askFollowup} disabled={asking} className="ds-btn ds-btn-outline">
                        <Icon name={asking ? "loading" : "ai"} spin={asking} />
                        <span>{asking ? t("ielts.followup.asking") : t("ielts.followup.ask")}</span>
                      </button>
                      {askError ? (
                        <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
                          {askError}
                        </div>
                      ) : (
                        !inConversation && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("ielts.followup.hint")}</div>
                      )}
                    </>
                  )}
                  {atLimit && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("ielts.followup.limit", { n: MAX_FOLLOWUP_TURNS })}</div>}
                </div>
              )
            }
          />
          </>
        );
      })()}
    </div>
  );
}
