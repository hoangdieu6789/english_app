"use client";

// IELTS Speaking mock test: Part 1 (4 questions), Part 2 (1 minute to prepare, then up to 2
// minutes), Part 3 (3 questions on the Part 2 topic), one question at a time like the real test.
// Every answer is graded with the same calls as Practice (POST /pronunciation/attempts, then
// polling while the AI grades) and saved to History. No AI follow-up questions here: they use
// the free LLM quota. The band maths is in lib/mock-test.ts.
//
// Part 2 and the 55 s Azure limit: the talk is ONE recording (up to 2 minutes) that is cut
// afterwards into pieces of at most 55 s at pauses (lib/wav-split.ts); each piece is graded on
// its own and the bands are combined by length. The learner talks without a break, and no word
// is lost while a new microphone opens.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Waveform } from "@/components/charts/waveform";
import { Icon } from "@/components/icon";
import { PART_INFO, cueCardText, fetchNextQuestionSet, type QuestionSet } from "@/lib/ielts-api";
import { fetchPronunciationAttempt, submitPronunciationAttempt, type PronunciationAttempt } from "@/lib/pronunciation-api";
import { prefetchTts, stopTts } from "@/lib/listening-api";
import { interruptSpeech } from "@/lib/chunk-player";
import { speakNatural, stopSpeaking } from "@/lib/text-to-speech";
import { splitForTts } from "@/lib/voice-pick";
import { MAX_ANSWER_SECONDS, formatSecs, useRecorder } from "@/lib/use-recorder";
import { splitWav } from "@/lib/wav-split";
import { AudioStartError, unlockAudioContext } from "@/lib/wav-recorder";
import {
  CRITERIA,
  PART2_MIN_TALK_SECONDS,
  PART2_TALK_SECONDS,
  PREP_SECONDS,
  buildPlan,
  combineSegments,
  criterionBands,
  examinerLine,
  formatBand,
  missingQuestions,
  mockReport,
  stepInPart,
  summarizeBands,
  type Bands,
  type MockPart,
  type MockStep,
} from "@/lib/mock-test";
import { SCORE_AMBER, SCORE_GREEN, SCORE_RED } from "@/lib/score-color";
import { useI18n, type MessageKey } from "@/lib/i18n";

// done: sent; `at` is when, `stale` = still pending after POLL_LIMIT_MS (polling stopped).
// failed: not sent; `quota` = the daily AI limit is used up (HTTP 429).
type Piece = { seconds: number } & (
  | { state: "sending" }
  | { state: "done"; attempt: PronunciationAttempt; at: number; stale?: boolean }
  | { state: "failed"; error: string; quota?: boolean }
);
type Answer = { status: "skipped" } | { status: "sent"; pieces: Piece[] };
type Stage = "intro" | "test" | "report";
// asking: the examiner reads the question; ready: waiting for the learner to answer;
// prep: Part 2 preparation; starting: the mic is opening; recording: answering;
// sent: answer sent, waiting for "Next".
type Phase = "asking" | "ready" | "prep" | "starting" | "recording" | "sent";

// An answer the AI is still scoring is polled for at most this long; after that the row says
// "not scored yet, see History" (the score still lands in History when it is done).
const POLL_LIMIT_MS = 3 * 60 * 1000;
// About how many free AI scorings one learner gets per day (the free LLM quota).
const FREE_SCORINGS_PER_DAY = 50;

const PARTS: MockPart[] = ["part1", "part2", "part3"];
const PART_SHORT: Record<MockPart, MessageKey> = { part1: "mock.part.part1", part2: "mock.part.part2", part3: "mock.part.part3" };

/** Four Part 1 questions (one or two sets), a cue card, and Part 3 questions (the card's own first). */
async function loadPlan(): Promise<MockStep[]> {
  const [first, card] = await Promise.all([fetchNextQuestionSet("part1"), fetchNextQuestionSet("part2")]);
  const part1: QuestionSet[] = [first.set];
  if (missingQuestions("part1", part1) > 0) part1.push((await fetchNextQuestionSet("part1", first.set.id)).set);
  const part3: QuestionSet[] = [];
  if (missingQuestions("part3", [card.set]) > 0) part3.push((await fetchNextQuestionSet("part3", card.set.id)).set);
  return buildPlan(part1, card.set, part3);
}

function withAnswer(list: (Answer | undefined)[], i: number, a: Answer): (Answer | undefined)[] {
  const next = [...list];
  next[i] = a;
  return next;
}

/** The bands of one answer; empty while it is sent or graded, when skipped or failed. */
function answerBands(a: Answer | undefined): Bands {
  if (!a || a.status !== "sent") return {};
  const graded = a.pieces.flatMap((p) => (p.state === "done" && p.attempt.gradingStatus !== "pending" ? [{ bands: criterionBands(p.attempt.rubric), seconds: p.seconds }] : []));
  return graded.length === 1 ? graded[0].bands : combineSegments(graded);
}

/** A piece the AI is still scoring and that is still polled. */
function isPending(p: Piece): p is Piece & { state: "done" } {
  return p.state === "done" && p.attempt.gradingStatus === "pending" && !p.stale;
}

function isBusy(a: Answer | undefined, what: "sending" | "grading"): boolean {
  if (!a || a.status !== "sent") return false;
  return a.pieces.some((p) => (what === "sending" ? p.state === "sending" : p.state === "sending" || isPending(p)));
}

/** The backend's "daily AI limit used up" message, when an answer of the test got it. */
function quotaMessage(answers: (Answer | undefined)[]): string | null {
  for (const a of answers) {
    if (a?.status !== "sent") continue;
    const p = a.pieces.find((x) => x.state === "failed" && x.quota);
    if (p?.state === "failed") return p.error;
  }
  return null;
}

/** How many AI scorings a full test uses: one per answer, and one per piece of the Part 2 talk. */
function scoringsPerTest(plan: MockStep[]): number {
  const talkPieces = Math.ceil(PART2_TALK_SECONDS / MAX_ANSWER_SECONDS);
  return plan.reduce((n, s) => n + (s.part === "part2" ? talkPieces : 1), 0);
}

function bandColor(band: number) {
  if (band >= 7) return SCORE_GREEN;
  if (band >= 5) return SCORE_AMBER;
  return SCORE_RED;
}

function stopVoice() {
  interruptSpeech();
  stopTts();
  stopSpeaking();
}

const chip: React.CSSProperties = { fontSize: "var(--text-xs)", fontWeight: 600, padding: "3px 10px", borderRadius: 99, whiteSpace: "nowrap" };
const bigBtn: React.CSSProperties = { borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 };

export function MockTest() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [round, setRound] = useState(0);
  const planQuery = useQuery({
    queryKey: ["mock-test-plan", round],
    queryFn: loadPlan,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: 1,
  });
  const plan = planQuery.data;

  const [stage, setStage] = useState<Stage>("intro");
  const [idx, setIdx] = useState(0);
  const [phase, setPhase] = useState<Phase>("asking");
  const [answers, setAnswers] = useState<(Answer | undefined)[]>([]);
  const [prepLeft, setPrepLeft] = useState(PREP_SECONDS);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [autoNext, setAutoNext] = useState(true);
  const [autoRecord, setAutoRecord] = useState(false);

  // The flow runs in timers and promises: they read the step from refs, not from a render.
  const idxRef = useRef(0);
  // Every user action takes a new token; a speech or timer that ends later only goes on with
  // the flow when nothing else happened in between.
  const tokenRef = useRef(0);
  // One per test: an upload of an earlier test that ends late must not write into this one.
  const runRef = useRef(0);
  const prepTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const prepEndsAt = useRef(0);
  // True while a recording starts (the mic opens): a second start (a tap during an automatic
  // start) is ignored.
  const startingRef = useRef(false);
  // Made and resumed in the "Start the test" click and used for every recording: browsers that
  // only start audio in a click (Safari) then also let the automatic starts record.
  const audioCtx = useRef<AudioContext | null>(null);

  const onRecorded = (wav: Blob) => {
    tokenRef.current++;
    const i = idxRef.current;
    void sendAnswer(i, wav);
    afterAnswer(i);
  };
  const onRecordError = (err: Error) => backToAnswer(err.message, 0);
  const answerRec = useRecorder(MAX_ANSWER_SECONDS, onRecorded, onRecordError);
  const talkRec = useRecorder(PART2_TALK_SECONDS, onRecorded, onRecordError);

  function clearPrep() {
    if (prepTimer.current) clearInterval(prepTimer.current);
    prepTimer.current = null;
  }
  function closeAudio() {
    void audioCtx.current?.close().catch(() => undefined);
    audioCtx.current = null;
  }
  useEffect(
    () => () => {
      if (prepTimer.current) clearInterval(prepTimer.current);
      stopVoice();
      void audioCtx.current?.close().catch(() => undefined);
    },
    [],
  );

  // The first question's voice is made while the learner reads the intro.
  useEffect(() => {
    if (plan?.length) prefetchTts(splitForTts(examinerLine(plan, 0)));
  }, [plan]);

  // Leaving mid-test (or while answers are still uploading) loses them: ask first.
  const sending = answers.some((a) => isBusy(a, "sending"));
  const guard = stage === "test" || sending;
  const leaveMsg = t("mock.leaveConfirm");
  useEffect(() => {
    if (!guard) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // older browsers need it to show the prompt
    };
    // In-app links (sidebar, tabs) do not fire beforeunload.
    const onClick = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(a instanceof HTMLAnchorElement) || a.target === "_blank" || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      // A link to a place on this same page (#…) does not leave the test.
      if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return;
      if (!window.confirm(leaveMsg)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [guard, leaveMsg]);

  // Poll the answers the AI is still grading (the same call as Practice); each one is put back
  // into its answer when it is done, which stops its polling. After POLL_LIMIT_MS a piece is
  // marked stale and no longer polled. No polling while the tab is in the background: it goes
  // on when the learner comes back.
  const pending = answers.flatMap((a) => (a?.status === "sent" ? a.pieces.flatMap((p) => (isPending(p) ? [{ id: p.attempt.id, at: p.at, last: p.attempt }] : [])) : []));
  useQueries({
    queries: pending.map(({ id, at, last }) => ({
      queryKey: ["mock-attempt", id],
      queryFn: async () => {
        const expired = Date.now() - at > POLL_LIMIT_MS;
        let attempt: PronunciationAttempt;
        try {
          attempt = await fetchPronunciationAttempt(id);
        } catch (err) {
          if (!expired) throw err;
          attempt = last; // cannot reach the server: stop anyway, with what is known
        }
        if (attempt.gradingStatus !== "pending" || expired) {
          const stale = attempt.gradingStatus === "pending";
          setAnswers((list) =>
            list.map((ans) =>
              ans?.status === "sent"
                ? { ...ans, pieces: ans.pieces.map((p) => (p.state === "done" && p.attempt.id === id ? { ...p, attempt, stale } : p)) }
                : ans,
            ),
          );
          if (!stale) queryClient.invalidateQueries({ queryKey: ["progress-summary"] });
        }
        return attempt;
      },
      refetchInterval: 3000,
      refetchIntervalInBackground: false,
      gcTime: 0,
    })),
  });

  function goTo(i: number) {
    const token = ++tokenRef.current;
    clearPrep();
    stopVoice();
    setError(null);
    idxRef.current = i;
    if (!plan || i >= plan.length) {
      closeAudio();
      setStage("report");
      return;
    }
    setIdx(i);
    setPhase("asking");
    setNotes("");
    setPrepLeft(PREP_SECONDS);
    if (i + 1 < plan.length) prefetchTts(splitForTts(examinerLine(plan, i + 1)));
    const part = plan[i].part;
    void speakNatural(examinerLine(plan, i)).then(() => {
      if (tokenRef.current !== token) return; // the learner moved on, or started to answer
      if (part === "part2") startPrep();
      else if (autoRecord) void startAnswer(true);
      else setPhase("ready");
    });
  }

  function start() {
    runRef.current++;
    setAnswers([]);
    setStage("test");
    // Inside the click: the audio context made here is allowed to run, and every recording of
    // the test (also the automatic ones, started by a timer) uses it.
    closeAudio();
    audioCtx.current = unlockAudioContext();
    goTo(0); // also unlocks audio for iOS before the first question is spoken
  }

  /** Part 2 preparation: a countdown of `seconds`; at the end the talk starts by itself when
   * auto-record is on (and `auto` allows it). */
  function startPrep(seconds = PREP_SECONDS, auto = true) {
    clearPrep();
    const token = tokenRef.current;
    const endsAt = Date.now() + seconds * 1000;
    prepEndsAt.current = endsAt;
    setPhase("prep");
    setPrepLeft(seconds);
    prepTimer.current = setInterval(() => {
      const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      setPrepLeft(left);
      if (left > 0) return;
      clearPrep();
      if (auto && autoRecord && tokenRef.current === token) void startAnswer(true);
    }, 250);
  }

  /** After a recording could not start or could not be used: back to the record button with the
   * message. In Part 2, preparation time that was left keeps counting down (no automatic start at
   * its end, so a mic that failed is not tried again by itself). */
  function backToAnswer(message: string, prepLeftMs: number) {
    setError(message);
    if (plan?.[idxRef.current]?.part !== "part2") {
      setPhase("ready");
      return;
    }
    const left = Math.ceil(prepLeftMs / 1000);
    if (left > 1) {
      startPrep(left, false);
    } else {
      setPhase("prep");
      setPrepLeft(0);
    }
  }

  async function startAnswer(auto = false) {
    if (startingRef.current) return; // the mic is already opening (a tap during an automatic start)
    const step = plan?.[idxRef.current];
    if (!step) return;
    const token = auto ? tokenRef.current : ++tokenRef.current;
    const prepLeftMs = step.part === "part2" && prepTimer.current ? prepEndsAt.current - Date.now() : 0;
    stopVoice(); // the microphone must not hear the examiner
    clearPrep();
    setError(null);
    setPhase("starting");
    startingRef.current = true;
    const rec = step.part === "part2" ? talkRec : answerRec;
    let started: boolean;
    try {
      started = await rec.start({ context: audioCtx.current });
    } catch (err) {
      startingRef.current = false;
      if (tokenRef.current !== token) return; // skipped or ended meanwhile
      backToAnswer(err instanceof AudioStartError ? err.message : t("common.micDenied"), prepLeftMs);
      return;
    }
    startingRef.current = false;
    if (tokenRef.current !== token) {
      rec.cancel(); // skipped while the microphone was opening
      return;
    }
    if (!started) {
      backToAnswer(t("common.micDenied"), prepLeftMs);
      return;
    }
    setPhase("recording");
  }

  function finishAnswer() {
    tokenRef.current++;
    const i = idxRef.current;
    const part2 = plan?.[i]?.part === "part2";
    let wav: Blob | null;
    try {
      wav = (part2 ? talkRec : answerRec).stop();
    } catch (err) {
      // e.g. a silent microphone: say so and let the learner answer again or skip
      backToAnswer(err instanceof Error ? err.message : t("common.noAudio"), 0);
      return;
    }
    if (!wav) return;
    void sendAnswer(i, wav);
    afterAnswer(i);
  }

  function afterAnswer(i: number) {
    if (autoNext) goTo(i + 1);
    else setPhase("sent");
  }

  function skip() {
    // Skipping in the middle of the Part 2 talk throws the talk away: ask first.
    if (phase === "recording" && plan?.[idxRef.current]?.part === "part2" && !window.confirm(t("mock.skipTalkConfirm"))) return;
    tokenRef.current++;
    answerRec.cancel();
    talkRec.cancel();
    const i = idxRef.current;
    setAnswers((list) => withAnswer(list, i, { status: "skipped" }));
    goTo(i + 1);
  }

  function endTest() {
    const recording = phase === "recording";
    if (!window.confirm(t(recording ? "mock.endRecordingConfirm" : "mock.endConfirm"))) return;
    tokenRef.current++;
    if (recording) {
      // What was said so far is sent for scoring, like "Done".
      const i = idxRef.current;
      try {
        const wav = (plan?.[i]?.part === "part2" ? talkRec : answerRec).stop();
        if (wav) void sendAnswer(i, wav);
      } catch {
        // silent or empty: nothing to send
      }
    }
    answerRec.cancel();
    talkRec.cancel();
    clearPrep();
    stopVoice();
    closeAudio();
    setStage("report");
  }

  function newTest() {
    runRef.current++; // uploads of the old test that end now are dropped
    setAnswers([]);
    setStage("intro");
    setRound((r) => r + 1); // new sets: the ones just done count as done now
  }

  async function sendAnswer(i: number, wav: Blob) {
    const step = plan?.[i];
    if (!step) return;
    const run = runRef.current;
    // Only for the test this answer belongs to (not a new test started meanwhile).
    const update = (fn: (list: (Answer | undefined)[]) => (Answer | undefined)[]) => {
      if (runRef.current === run) setAnswers(fn);
    };
    const setPiece = (k: number, p: Piece) =>
      update((list) => {
        const a = list[i];
        if (a?.status !== "sent") return list;
        const pieces = [...a.pieces];
        pieces[k] = p;
        return withAnswer(list, i, { status: "sent", pieces });
      });
    update((list) => withAnswer(list, i, { status: "sent", pieces: [{ state: "sending", seconds: 0 }] }));
    const blobs =
      step.part === "part2"
        ? splitWav(await wav.arrayBuffer(), MAX_ANSWER_SECONDS).map((p) => ({ blob: new Blob([p.wav], { type: "audio/wav" }), seconds: p.seconds }))
        : [{ blob: wav, seconds: 0 }];
    update((list) => withAnswer(list, i, { status: "sent", pieces: blobs.map((b) => ({ state: "sending", seconds: b.seconds })) }));
    const prompt = step.part === "part2" ? cueCardText(step) : step.question;
    await Promise.all(
      blobs.map(async (b, k) => {
        // The grader sees that a piece is part of one talk (so a piece that starts mid-story is fine).
        const taskPrompt = blobs.length > 1 ? `${prompt}\n(Mock test: recording ${k + 1} of ${blobs.length} of one Part 2 talk.)` : prompt;
        try {
          const attempt = await submitPronunciationAttempt(b.blob, "", { type: step.part, prompt: taskPrompt, questionSetId: step.setId });
          setPiece(k, { state: "done", attempt, at: Date.now(), seconds: b.seconds });
        } catch (err) {
          const quota = (err as { status?: number }).status === 429; // the daily AI limit is used up
          setPiece(k, { state: "failed", error: err instanceof Error ? err.message : t("common.scoringFailed"), quota, seconds: b.seconds });
        }
      }),
    );
    queryClient.invalidateQueries({ queryKey: ["progress-summary"] });
    queryClient.invalidateQueries({ queryKey: ["review"] }); // new weak words
    queryClient.invalidateQueries({ queryKey: ["ielts-sets"] });
  }

  if (!plan) {
    return (
      <div className="ds-card" style={{ padding: 26, textAlign: "center", color: "var(--ds-text-muted)" }}>
        {planQuery.isError ? (
          <>
            <div style={{ color: "var(--ds-danger)", marginBottom: 12 }}>{t("ielts.loadFailed", { error: planQuery.error.message })}</div>
            <button onClick={() => planQuery.refetch()} className="ds-btn ds-btn-outline ds-btn-sm">
              <Icon name="refresh" />
              <span>{t("common.retry")}</span>
            </button>
          </>
        ) : (
          <span>
            <Icon name="loading" spin style={{ marginRight: 8 }} />
            {t("mock.loading")}
          </span>
        )}
      </div>
    );
  }

  if (stage === "intro") return <Intro plan={plan} autoNext={autoNext} autoRecord={autoRecord} setAutoNext={setAutoNext} setAutoRecord={setAutoRecord} onStart={start} />;
  if (stage === "report") return <Report plan={plan} answers={answers} onNew={newTest} />;

  const step = plan[idx];
  const pos = stepInPart(plan, idx);
  const part2 = step.part === "part2";
  const rec = part2 ? talkRec : answerRec;
  const maxSecs = part2 ? PART2_TALK_SECONDS : MAX_ANSWER_SECONDS;
  const sentCount = answers.filter((a) => a?.status === "sent").length;
  const gradingCount = answers.filter((a) => isBusy(a, "grading")).length;
  const quota = quotaMessage(answers);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="ds-card" style={{ padding: "clamp(16px, 4vw, 26px)" }}>
        <div style={{ marginBottom: 16 }}>
          <StepIndicator plan={plan} idx={idx} answers={answers} />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 18 }}>
          <span style={{ ...chip, background: "var(--ds-info-bg)", color: "var(--ds-info)" }}>{t(PART_INFO[step.part].title)}</span>
          <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
            {t("ielts.topic", { topic: step.topic })}
            {!part2 && t("ielts.questionOf", { n: pos.n, total: pos.total })}
          </span>
        </div>

        <div style={{ textAlign: "center" }} aria-live="polite" aria-atomic="true">
          <div style={{ font: "600 var(--text-2xl)/1.4 var(--font-display)", color: "var(--ds-text)" }}>{step.question}</div>
          {step.part === "part2" && (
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
          {phase === "asking" && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-primary)", fontWeight: 600 }}>
              <Icon name="listen" />
              {t("mock.examinerSpeaking")}
            </span>
          )}
          {phase !== "recording" && phase !== "asking" && phase !== "starting" && (
            <button onClick={() => void speakNatural(examinerLine(plan, idx))} className="ds-btn ds-btn-outline ds-btn-sm">
              <Icon name="listen" />
              <span>{t("ielts.listenQuestion")}</span>
            </button>
          )}
        </div>

        {part2 && (phase === "prep" || phase === "starting" || phase === "recording") && (
          <div style={{ marginTop: 18, display: "flex", flexDirection: "column", gap: 8 }}>
            {phase === "prep" && (
              <div role="timer" style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: prepLeft > 0 ? "var(--ds-text-secondary)" : "var(--ds-primary)" }}>
                {prepLeft > 0 ? t("ielts.prepTime", { time: formatSecs(prepLeft) }) : t("ielts.prepOver")}
              </div>
            )}
            <label htmlFor="mock-notes" style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
              {t("mock.notes")}
            </label>
            <textarea
              id="mock-notes"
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
                color: "var(--ds-text)",
                resize: "vertical",
              }}
            />
          </div>
        )}

        <div style={{ marginTop: 20, paddingTop: 20, borderTop: "1px solid var(--ds-border-subtle)", display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
          <div style={{ width: "100%", maxWidth: 520, height: 64, display: "grid", placeItems: "center", overflow: "hidden" }}>
            <Waveform active={phase === "recording"} />
          </div>

          {phase === "recording" ? (
            <>
              <button onClick={finishAnswer} className="ds-btn ds-btn-lg" style={{ ...bigBtn, animation: "recpulse 1.6s infinite" }}>
                <Icon name="stop" size="lg" />
                <span>{t("mock.finish", { time: formatSecs(rec.secs), max: formatSecs(maxSecs) })}</span>
              </button>
              <div style={{ width: 220, maxWidth: "100%", height: 6, borderRadius: 99, background: "var(--ds-surface-muted)", overflow: "hidden" }} title={t("ielts.micLevel")}>
                <div
                  style={{
                    height: "100%",
                    width: `${Math.min(100, Math.round(rec.level * 400))}%`,
                    background: rec.quiet ? "var(--ds-danger)" : "var(--ds-success)",
                    transition: "width .2s",
                  }}
                />
              </div>
              <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, textAlign: "center", maxWidth: 460, color: rec.quiet ? "var(--ds-danger)" : "var(--ds-primary)" }}>
                {rec.quiet
                  ? t("ielts.quiet")
                  : rec.secs >= maxSecs - 10
                    ? t("ielts.almostOver")
                    : part2 && rec.secs < PART2_MIN_TALK_SECONDS
                      ? t("mock.keepTalking")
                      : t("practice.listening")}
              </div>
            </>
          ) : phase === "sent" ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-success)", fontWeight: 600, textAlign: "center" }}>
                <Icon name="done" />
                {t("mock.sent")}
              </div>
              <button onClick={() => goTo(idx + 1)} className="ds-btn ds-btn-lg" style={bigBtn}>
                <span>{idx + 1 >= plan.length ? t("mock.toReport") : t("mock.nextQuestion")}</span>
                <Icon name="next" size="lg" />
              </button>
            </>
          ) : phase === "starting" ? (
            <>
              <button disabled aria-busy="true" className="ds-btn ds-btn-lg" style={bigBtn}>
                <Icon name="loading" size="lg" spin />
                <span>{t("mock.micStarting")}</span>
              </button>
              <div role="status" style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", textAlign: "center" }}>
                {t("mock.micStartingHint")}
              </div>
            </>
          ) : (
            <>
              <button onClick={() => void startAnswer()} disabled={rec.starting} className="ds-btn ds-btn-lg" style={bigBtn}>
                <Icon name="record" size="lg" />
                <span>{part2 ? (phase === "prep" && prepLeft > 0 ? t("ielts.startNow") : t("ielts.start")) : t("ielts.tapToAnswer")}</span>
              </button>
              {error ? (
                <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)", textAlign: "center" }}>
                  {error}
                </div>
              ) : (
                <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", textAlign: "center" }}>
                  {part2 ? t("mock.talkLimit", { min: formatSecs(PART2_MIN_TALK_SECONDS), max: formatSecs(PART2_TALK_SECONDS) }) : t("ielts.maxSeconds", { s: MAX_ANSWER_SECONDS })}
                </div>
              )}
            </>
          )}

          <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
            {phase !== "sent" && (
              <button onClick={skip} className="ds-btn ds-btn-text ds-btn-sm">
                <Icon name="skip" />
                <span>{t("mock.skip")}</span>
              </button>
            )}
            <button onClick={endTest} className="ds-btn ds-btn-text ds-btn-sm">
              <Icon name="stop" />
              <span>{t("mock.end")}</span>
            </button>
          </div>
        </div>
      </div>

      {quota && (
        <div role="alert" className="ds-card" style={{ padding: "12px 16px", fontSize: "var(--text-sm)", color: "var(--ds-danger)", textAlign: "center" }}>
          {quota} {t("mock.quotaRest")}
        </div>
      )}
      {sentCount > 0 && (
        <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", textAlign: "center" }}>
          {gradingCount > 0 && <Icon name="loading" spin />}
          {gradingCount > 0 ? t("mock.gradingBackground", { n: sentCount, m: gradingCount }) : t("mock.allGraded", { n: sentCount })}
        </div>
      )}
    </div>
  );
}

/** The parts and their questions as dots: done, skipped, now, still to come. */
function StepIndicator({ plan, idx, answers }: { plan: MockStep[]; idx: number; answers: (Answer | undefined)[] }) {
  const { t } = useI18n();
  return (
    <ol aria-label={t("mock.steps")} style={{ display: "flex", flexWrap: "wrap", gap: "8px 14px", margin: 0, padding: 0, listStyle: "none" }}>
      {PARTS.map((part) => {
        const steps = plan.map((s, i) => ({ s, i })).filter(({ s }) => s.part === part);
        const current = plan[idx]?.part === part;
        return (
          <li key={part} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: "var(--text-xs)", fontWeight: current ? 800 : 600, color: current ? "var(--ds-primary)" : "var(--ds-text-muted)" }}>{t(PART_SHORT[part])}</span>
            <ol style={{ display: "flex", gap: 4, margin: 0, padding: 0, listStyle: "none" }}>
              {steps.map(({ i }, n) => {
                const a = answers[i];
                const state = i === idx ? "now" : a?.status === "sent" ? "done" : a?.status === "skipped" ? "skipped" : i < idx ? "skipped" : "todo";
                const label = t("mock.stepLabel", { part: t(PART_SHORT[part]), n: n + 1, state: t(`mock.state.${state}`) });
                return (
                  <li
                    key={i}
                    aria-label={label}
                    title={label}
                    aria-current={i === idx ? "step" : undefined}
                    style={{
                      width: i === idx ? 20 : 11,
                      height: 11,
                      borderRadius: 99,
                      transition: "width .2s",
                      background:
                        state === "now" ? "var(--ds-primary)" : state === "done" ? "var(--ds-success)" : state === "skipped" ? "transparent" : "var(--ds-surface-muted)",
                      border: state === "skipped" ? "2px solid var(--ds-border-strong)" : "none",
                    }}
                  />
                );
              })}
            </ol>
          </li>
        );
      })}
    </ol>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer", minHeight: 44 }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 20, height: 20, marginTop: 2, flex: "none", accentColor: "var(--ds-primary)" }} />
      <span>
        <span style={{ display: "block", fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text)" }}>{label}</span>
        <span style={{ display: "block", fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{hint}</span>
      </span>
    </label>
  );
}

function Intro(props: {
  plan: MockStep[];
  autoNext: boolean;
  autoRecord: boolean;
  setAutoNext: (v: boolean) => void;
  setAutoRecord: (v: boolean) => void;
  onStart: () => void;
}) {
  const { t } = useI18n();
  const { plan } = props;
  const card = plan.find((s) => s.part === "part2");
  const rows: { part: MockPart; text: string }[] = [
    { part: "part1", text: t("mock.intro.part1", { n: plan.filter((s) => s.part === "part1").length, topics: [...new Set(plan.filter((s) => s.part === "part1").map((s) => s.topic))].join(", ") }) },
    { part: "part2", text: t("mock.intro.part2", { topic: card?.topic ?? "" }) },
    { part: "part3", text: t("mock.intro.part3", { n: plan.filter((s) => s.part === "part3").length }) },
  ];
  return (
    <div className="ds-card" style={{ padding: "clamp(16px, 4vw, 26px)", display: "flex", flexDirection: "column", gap: 18 }}>
      <div>
        <h2 style={{ margin: 0, font: "700 var(--text-xl)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t("mock.intro.title")}</h2>
        <p style={{ margin: "6px 0 0", fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>{t("mock.intro.lead")}</p>
      </div>
      <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 10 }}>
        {rows.map((r) => (
          <li key={r.part} style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
            <span style={{ ...chip, background: "var(--ds-info-bg)", color: "var(--ds-info)" }}>{t(PART_INFO[r.part].title)}</span>
            <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text)", flex: "1 1 220px" }}>{r.text}</span>
          </li>
        ))}
      </ol>
      <fieldset style={{ border: "1px solid var(--ds-border-subtle)", borderRadius: "var(--ds-radius-md)", padding: "10px 14px", margin: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <legend style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--ds-text-muted)", padding: "0 6px" }}>{t("mock.options")}</legend>
        <Toggle checked={props.autoNext} onChange={props.setAutoNext} label={t("mock.autoNext")} hint={t("mock.autoNextHint")} />
        <Toggle checked={props.autoRecord} onChange={props.setAutoRecord} label={t("mock.autoRecord")} hint={t("mock.autoRecordHint")} />
      </fieldset>
      <ul style={{ margin: 0, paddingLeft: 20, fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", lineHeight: 1.7, listStyle: "disc" }}>
        <li>{t("mock.intro.noteRecord", { s: MAX_ANSWER_SECONDS })}</li>
        <li>{t("mock.intro.noteHistory")}</li>
        <li>{t("mock.intro.noteQuota", { n: scoringsPerTest(plan), limit: FREE_SCORINGS_PER_DAY })}</li>
      </ul>
      <div style={{ display: "flex", justifyContent: "center" }}>
        <button onClick={props.onStart} className="ds-btn ds-btn-lg" style={bigBtn}>
          <Icon name="play" size="lg" />
          <span>{t("mock.start")}</span>
        </button>
      </div>
    </div>
  );
}

function AnswerRow({ step, answer, n }: { step: MockStep; answer: Answer | undefined; n: number }) {
  const { t } = useI18n();
  const band = summarizeBands([{ part: step.part, bands: answerBands(answer) }]).band;
  let status: React.ReactNode;
  if (!answer) status = t("mock.row.notAnswered");
  else if (answer.status === "skipped") status = t("mock.row.skipped");
  else if (answer.pieces.some((p) => p.state === "sending")) status = t("mock.sending");
  else if (isBusy(answer, "grading")) status = t("history.pending");
  else if (band != null) status = <b style={{ color: bandColor(band), fontSize: "var(--text-sm)" }}>{t("mock.bandShort", { band: formatBand(band) })}</b>;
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
        </span>
        <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", whiteSpace: "nowrap" }}>{status}</span>
      </div>
      {failed.length > 0 && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-danger)" }}>{failed[0]}</div>}
      {stale && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("mock.notScoredYetHint")}</div>}
      {noAi && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-warning)" }}>{t("mock.noAiScore")}</div>}
      {links.length > 0 && (
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          {links.map((l) => (
            <Link key={l.id} href={`/history/${l.id}`} className="ds-tap" style={{ fontSize: "var(--text-xs)", color: "var(--ds-primary)", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
              <span>{links.length > 1 || (answer?.status === "sent" && answer.pieces.length > 1) ? t("mock.openPiece", { n: l.k + 1 }) : t("mock.openHistory")}</span>
              <Icon name="chevronRight" />
            </Link>
          ))}
        </div>
      )}
    </li>
  );
}

function Report({ plan, answers, onNew }: { plan: MockStep[]; answers: (Answer | undefined)[]; onNew: () => void }) {
  const { t } = useI18n();
  const report = mockReport(plan.map((s, i) => ({ part: s.part, bands: answerBands(answers[i]) })));
  const { overall } = report;
  const grading = answers.filter((a) => isBusy(a, "grading")).length;
  const quota = quotaMessage(answers);
  const criterion = (id: string) => t(`rubric.criterion.${id}` as MessageKey);
  return (
    <div className="fade" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="ds-card" style={{ padding: "clamp(16px, 4vw, 26px)", display: "flex", flexDirection: "column", gap: 16 }}>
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
            <section key={part} className="ds-card" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 6 }} aria-label={t(PART_INFO[part].title)}>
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
          <span>{t("mock.backToPractice")}</span>
        </Link>
        <button onClick={onNew} className="ds-btn">
          <Icon name="refresh" />
          <span>{t("mock.again")}</span>
        </button>
      </div>
    </div>
  );
}
