"use client";

// Live mode of Part 1 / Part 3 practice (hands-free): the examiner reads each question of the
// set aloud, the mic opens by itself when the voice has ended, and the turn ends when the learner
// has spoken and then stays quiet (useLiveTurn, lib/turn-taking.ts). Each answer is scored in
// the background (the same calls as normal practice) while the examiner goes on; at the end a
// list of the answers with their bands. Optional (off by default, it uses the free LLM quota):
// one AI follow-up question after each answer, with the existing followup endpoint.
// The steps it shares with the mock test (tokens, voice, polling, follow-up) are in
// lib/ielts-flow/.

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { Waveform } from "@/components/charts/waveform";
import { Icon } from "@/components/icon";
import { HeadphonesHint, HoldTip, LiveStatus, LiveTurnPanel, NoSpeechPanel, Toggle } from "@/components/live-turn";
import { ExaminerSpeaking, ExaminerThinking, GradingLine, HistoryLink, MicStartingButton, bigBtn } from "@/components/examiner-ui";
import { AnswerStatusText, LockedUpgrade, ResultActions, ResultSummary, noBandSummary } from "@/components/band-result";
import { fetchFollowup, type QuestionSet } from "@/lib/ielts-api";
import { CRITERIA, criterionBands, summarizeBands } from "@/lib/mock-test";
import { answerStatus, answerUnscoredReason, lockedAnswers, nextSteps, noBandIcon, sharedNoScoreReason, shownBand } from "@/lib/ielts-result";
import type { Answer } from "@/lib/ielts-flow/mock-answers";
import { submitPronunciationAttempt, type PronunciationAttempt } from "@/lib/pronunciation-api";
import { speakNatural, speakNaturalDone } from "@/lib/text-to-speech";
import { useLiveTurn } from "@/lib/use-live-turn";
import { failedAnswer, followupQuestion, isBusyAnswer, pendingAttempts, settleAnswer, type ScoredAnswer } from "@/lib/ielts-flow/flow";
import { stopVoice, useExaminerTurn } from "@/lib/ielts-flow/use-examiner-turn";
import { usePollAttempts } from "@/lib/ielts-flow/use-poll-attempts";
import { useI18n } from "@/lib/i18n";

type Item = { question: string; followup: boolean; answer: ScoredAnswer };
type Turn = { qi: number; question: string; followup: boolean };
type Phase = "asking" | "starting" | "recording" | "ready" | "nospeech" | "thinking";

const chip: React.CSSProperties = { fontSize: "var(--text-xs)", fontWeight: 600, padding: "2px 8px", borderRadius: 99, background: "var(--ds-primary-50)", color: "var(--ds-primary)" };

export function LivePractice({ part, set, onNextSet }: { part: "part1" | "part3"; set: QuestionSet; onNextSet: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const questions = set.questions.filter((q) => q.trim());
  const [stage, setStage] = useState<"intro" | "run" | "summary">("intro");
  const [followups, setFollowups] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [turn, setTurn] = useState<Turn | null>(null);
  const [phase, setPhase] = useState<Phase>("asking");
  const [error, setError] = useState<string | null>(null);

  const turnRef = useRef<Turn | null>(null);
  const countRef = useRef(0); // answers in this run (the index of the next one)

  type Handlers = { answer: (wav: Blob) => void; error: (err: Error) => void; noSpeech: () => void };
  const handlers = useRef<Handlers | null>(null);
  const rec = useLiveTurn({
    onAnswer: (wav) => handlers.current?.answer(wav),
    onError: (err) => handlers.current?.error(err),
    onNoSpeech: () => handlers.current?.noSpeech(),
  });
  // As in the mock test: every action takes a new token, and a speech or request that ends
  // later only goes on when nothing happened in between. runRef: uploads of an earlier run.
  const voice = useExaminerTurn({ invalidateOnUnmount: true });
  const { tokenRef, runRef, status, setStatus, say, closeAudio } = voice;

  function ask(next: Turn) {
    const token = ++tokenRef.current;
    turnRef.current = next;
    setTurn(next);
    setError(null);
    setPhase("asking");
    say(t("live.examinerAsking"));
    // The mic opens only after the voice has ended (it must not hear the examiner).
    void speakNaturalDone(next.question).then(() => {
      if (tokenRef.current === token) void listen(true);
    });
  }

  function start() {
    runRef.current++;
    countRef.current = 0;
    setItems([]);
    setStage("run");
    // Inside the click: this context may run, and every automatic mic start reuses it.
    voice.newAudioContext();
    ask({ qi: 0, question: questions[0] ?? "", followup: false });
  }

  async function listen(auto: boolean) {
    const token = auto ? tokenRef.current : ++tokenRef.current;
    stopVoice();
    setError(null);
    setPhase("starting");
    setStatus("");
    voice.unlockOnTap(auto); // a tap may start audio
    let started: boolean;
    try {
      started = await rec.start(voice.audioContext());
    } catch (err) {
      if (tokenRef.current !== token) return;
      setError(voice.liveMicError(err));
      setPhase("ready");
      return;
    }
    if (tokenRef.current !== token) {
      rec.cancel();
      return;
    }
    if (!started) {
      setError(t("common.micDenied"));
      setPhase("ready");
      return;
    }
    setStatus(t("live.yourTurn"));
    setPhase("recording");
  }

  function finish() {
    tokenRef.current++;
    rec.cancel();
    stopVoice();
    closeAudio();
    setStatus("");
    setStage("summary");
  }

  /** The next question of the set, or the summary after the last. */
  function advance(from: Turn) {
    if (from.qi + 1 < questions.length) ask({ qi: from.qi + 1, question: questions[from.qi + 1], followup: false });
    else finish();
  }

  async function afterAnswer(from: Turn, sent: Promise<PronunciationAttempt | null>) {
    if (!followups || from.followup) {
      advance(from);
      return;
    }
    const token = ++tokenRef.current;
    setPhase("thinking");
    say(t("live.thinking"));
    const question = await followupQuestion({ part, topic: set.topic, question: from.question, sent, fetchFollowup });
    if (tokenRef.current !== token) return;
    if (question) ask({ qi: from.qi, question, followup: true });
    else advance(from);
  }

  async function submit(k: number, from: Turn, wav: Blob): Promise<PronunciationAttempt | null> {
    const run = runRef.current;
    const setAnswer = (answer: ScoredAnswer) => {
      if (runRef.current === run) setItems((list) => list.map((it, j) => (j === k ? { ...it, answer } : it)));
    };
    try {
      const attempt = await submitPronunciationAttempt(wav, "", { type: part, prompt: from.question, questionSetId: set.id });
      setAnswer({ state: "done", attempt, at: Date.now() });
      return attempt;
    } catch (err) {
      setAnswer(failedAnswer(err, t("common.scoringFailed")));
      return null;
    } finally {
      queryClient.invalidateQueries({ queryKey: queryKeys.ieltsSetsByPart(part) });
      queryClient.invalidateQueries({ queryKey: queryKeys.progressSummary() });
      queryClient.invalidateQueries({ queryKey: queryKeys.review() });
    }
  }

  function skip() {
    const from = turnRef.current;
    tokenRef.current++;
    rec.cancel();
    stopVoice();
    if (from) advance(from);
  }

  useEffect(() => {
    handlers.current = {
      answer: (wav) => {
        tokenRef.current++;
        const from = turnRef.current;
        if (!from) return;
        voice.sayGotIt();
        const k = countRef.current++;
        setItems((list) => [...list, { question: from.question, followup: from.followup, answer: { state: "sending" } }]);
        void afterAnswer(from, submit(k, from, wav));
      },
      error: (err) => {
        setError(err.message);
        setPhase("ready");
      },
      noSpeech: () => {
        tokenRef.current++;
        setStatus("");
        setPhase("nospeech");
      },
    };
  });

  // Poll the answers the AI is still grading; after POLL_LIMIT_MS an answer is marked stale.
  usePollAttempts(pendingAttempts(items.map((it) => it.answer)), queryKeys.liveAttempt, (id, attempt, stale) =>
    setItems((list) =>
      list.map((it) => {
        const answer = settleAnswer(it.answer, id, attempt, stale);
        return answer === it.answer ? it : { ...it, answer };
      }),
    ),
  );

  if (stage === "intro") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ fontSize: "var(--text-base)", color: "var(--ds-text)", textAlign: "center" }}>{t("live.intro", { n: questions.length, topic: set.topic })}</div>
        <HeadphonesHint />
        <HoldTip />
        <Toggle checked={followups} onChange={setFollowups} label={t("live.followups")} hint={t("live.followupsPracticeHint")} />
        <div style={{ display: "flex", justifyContent: "center" }}>
          <button onClick={start} disabled={questions.length === 0} className="ds-btn ds-btn-lg" style={bigBtn}>
            <Icon name="play" size="lg" />
            <span>{t("live.start")}</span>
          </button>
        </div>
      </div>
    );
  }

  if (stage === "summary") {
    const gradedItems = items.flatMap((it) => (it.answer.state === "done" && it.answer.attempt.gradingStatus !== "pending" && it.answer.attempt.rubric ? [{ rubric: it.answer.attempt.rubric, question: it.question, text: it.answer.attempt.recognizedText }] : []));
    const summary = summarizeBands(items.map((it) => ({ part, bands: it.answer.state === "done" && it.answer.attempt.gradingStatus !== "pending" ? criterionBands(it.answer.attempt.rubric) : {} })));
    const shown = shownBand(summary);
    const bands = Object.fromEntries(CRITERIA.map((id) => [id, summary.criteria[id].band]));
    const grading = items.filter((it) => isBusyAnswer(it.answer, "grading")).length;
    const asAnswers = items.map((it): Answer => ({ status: "sent", pieces: [{ seconds: 0, ...it.answer }] }));
    const noScore = sharedNoScoreReason(asAnswers);
    const locked = lockedAnswers(asAnswers) > 0;
    const actions = (
      <ResultActions label={t("practice.result.actions")}>
        <button onClick={onNextSet} className="ds-btn">
          <span>{t("ielts.nextSet")}</span>
          <Icon name="next" />
        </button>
        <button onClick={start} className="ds-btn ds-btn-outline">
          <Icon name="refresh" />
          <span>{t("live.again")}</span>
        </button>
      </ResultActions>
    );
    return (
      <div className="fade" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <ResultSummary
          bare
          kicker={t("ielts.result.kicker.live")}
          shown={shown}
          noBand={
            grading > 0
              ? { title: t("mock.report.waiting"), text: t("mock.report.grading", { n: grading }), icon: "loading", spin: true }
              : { ...noBandSummary(t, { ...noScore, withBands: summary.answers, pronOnly: CRITERIA.every((id) => id === "pronunciation" || summary.criteria[id].band == null) }), icon: noBandIcon(noScore.reason) }
          }
          basis={summary.answers > 0 ? <p className="ds-hint">{t("ielts.result.basis", { n: summary.answers, total: items.length })} {t("mock.report.disclaimer")}</p> : undefined}
          status={
            <>
              {grading > 0 && shown.band != null && (
                <p style={{ margin: 0, display: "flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
                  <Icon name="loading" spin />
                  {t("mock.report.grading", { n: grading })}
                </p>
              )}
              {locked && <LockedUpgrade />}
            </>
          }
          steps={shown.band != null ? nextSteps(gradedItems, bands) : []}
          allGood
          actions={actions}
        />
        {items.length > 0 && (
          <>
            <div style={{ borderTop: "1px solid var(--ds-border-subtle)", paddingTop: 12 }}>
              <h3 style={{ margin: 0, font: "700 var(--text-base)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t("live.summaryTitle")}</h3>
              <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("live.summaryHint")}</div>
            </div>
            <ol style={{ margin: 0, padding: 0, listStyle: "none" }}>
              {items.map((it, k) => (
                <SummaryRow key={k} item={it} />
              ))}
            </ol>
          </>
        )}
      </div>
    );
  }

  const sending = items.filter((it) => isBusyAnswer(it.answer, "grading")).length;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, alignItems: "center" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "center", fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
        <span>{t("live.questionOf", { n: (turn?.qi ?? 0) + 1, total: questions.length })}</span>
        {turn?.followup && <span style={chip}>{t("ielts.followup.badge")}</span>}
      </div>
      <div aria-live="polite" aria-atomic="true" style={{ font: "600 var(--text-2xl)/1.4 var(--font-display)", color: "var(--ds-text)", textAlign: "center" }}>
        {turn?.question}
      </div>
      {phase === "asking" ? (
        <ExaminerSpeaking />
      ) : phase === "thinking" ? (
        <ExaminerThinking />
      ) : (
        phase !== "recording" &&
        phase !== "starting" && (
          <button onClick={() => void speakNatural(turn?.question ?? "")} className="ds-btn ds-btn-outline ds-btn-sm">
            <Icon name="listen" />
            <span>{t("ielts.listenQuestion")}</span>
          </button>
        )
      )}
      <div style={{ width: "100%", maxWidth: 520, height: 64, display: "grid", placeItems: "center", overflow: "hidden" }}>
        <Waveform active={phase === "recording"} />
      </div>
      <LiveStatus text={status} />
      {phase === "recording" ? (
        <LiveTurnPanel turn={rec} holdTip={turn?.qi === 0 && !turn.followup} />
      ) : phase === "nospeech" ? (
        <NoSpeechPanel onRetry={() => void listen(false)} />
      ) : phase === "starting" ? (
        <MicStartingButton />
      ) : phase === "ready" ? (
        <>
          <button onClick={() => void listen(false)} className="ds-btn ds-btn-lg" style={bigBtn}>
            <Icon name="record" size="lg" />
            <span>{t("ielts.tapToAnswer")}</span>
          </button>
          {error && (
            <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)", textAlign: "center", maxWidth: 460 }}>
              {error}
            </div>
          )}
        </>
      ) : null}
      <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
        <button onClick={skip} className="ds-btn ds-btn-text ds-btn-sm">
          <Icon name="skip" />
          <span>{t("mock.skip")}</span>
        </button>
        <button onClick={finish} className="ds-btn ds-btn-text ds-btn-sm">
          <Icon name="stop" />
          <span>{t("live.stop")}</span>
        </button>
      </div>
      {items.length > 0 && <GradingLine sent={items.length} grading={sending} />}
    </div>
  );
}

function SummaryRow({ item }: { item: Item }) {
  const { t } = useI18n();
  const a = item.answer;
  // The same statuses as a mock-test row (lib/ielts-result.ts answerStatus): text and icon, and
  // no band from Pronunciation alone.
  const answer: Answer = { status: "sent", pieces: [{ seconds: 0, ...a }] };
  const status = answerStatus(answer);
  // Pronunciation only: the row label has the band, this line says why the AI scores are missing.
  const why = status === "partial" ? answerUnscoredReason(answer) : null;
  return (
    <li style={{ display: "flex", flexDirection: "column", gap: 4, padding: "10px 0", borderTop: "1px solid var(--ds-border-subtle)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text)", minWidth: 0, overflowWrap: "anywhere" }}>
          {item.question}
          {item.followup && <span style={{ ...chip, marginLeft: 6 }}>{t("live.followupRow")}</span>}
        </span>
        <span style={{ fontSize: "var(--text-sm)", whiteSpace: "nowrap" }}>
          <AnswerStatusText status={status} answer={answer} />
        </span>
      </div>
      {a.state === "failed" && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-danger)" }}>{a.quota ? t("mock.quotaShort") : a.error}</div>}
      {a.state === "done" && a.stale && <div className="ds-hint">{t("mock.notScoredYetHint")}</div>}
      {why && <div className="ds-hint">{t(`ielts.result.q.unscored.${why}`)}</div>}
      {a.state === "done" && <HistoryLink id={a.attempt.id} label={t("mock.openHistory")} />}
    </li>
  );
}
