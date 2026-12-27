"use client";

// The mock test's flow (components/mock-test.tsx shows it): the plan, the stage and phase, and
// every step from the examiner's question to the next one. The flow runs in timers and promises:
// they read the step from refs, not from a render, and go on only while their request token is
// current (lib/ielts-flow/use-examiner-turn.ts).

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { fetchFollowup } from "@/lib/ielts-api";
import { ApiError, postJSON, setMockTestId } from "@/lib/http";
import { useLiveTurn } from "@/lib/use-live-turn";
import { type PronunciationAttempt } from "@/lib/pronunciation-api";
import { prefetchTts } from "@/lib/listening-api";
import { speakNaturalDone } from "@/lib/text-to-speech";
import { splitForTts } from "@/lib/voice-pick";
import { MAX_ANSWER_SECONDS, useRecorder } from "@/lib/use-recorder";
import { AudioStartError } from "@/lib/wav-recorder";
import { PART2_TALK_SECONDS, PREP_SECONDS, examinerLine, followupAfter, roundOffQuestion, withFollowup, type MockStep } from "@/lib/mock-test";
import { followupQuestion } from "@/lib/ielts-flow/flow";
import { isBusy, withAnswer } from "@/lib/ielts-flow/mock-answers";
import { stopVoice, useExaminerTurn } from "@/lib/ielts-flow/use-examiner-turn";
import { useI18n } from "@/lib/i18n";
import { loadPlan, type Phase, type Stage } from "./shared";
import { useLeaveGuard } from "./use-leave-guard";
import { useMockAnswers } from "./use-mock-answers";

export type MockTestFlow = ReturnType<typeof useMockTest>;

export function useMockTest() {
  const { t } = useI18n();
  const [round, setRound] = useState(0);
  const planQuery = useQuery({
    queryKey: queryKeys.mockTestPlan(round),
    queryFn: loadPlan,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const plan = planQuery.data;

  const [stage, setStage] = useState<Stage>("intro");
  const [idx, setIdx] = useState(0);
  const [phase, setPhase] = useState<Phase>("asking");
  const [prepLeft, setPrepLeft] = useState(PREP_SECONDS);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [autoNext, setAutoNext] = useState(true);
  const [autoRecord, setAutoRecord] = useState(false);
  const [live, setLive] = useState(false);
  const [followups, setFollowups] = useState(true);
  // The steps of the running test: the plan, plus the AI follow-ups added in live mode.
  const [steps, setSteps] = useState<MockStep[]>([]);
  const stepsRef = useRef<MockStep[]>([]);
  // The rounding-off question after the Part 2 talk (live mode), while it is asked and answered.
  const [roundOff, setRoundOff] = useState<string | null>(null);
  const roundOffRef = useRef<string | null>(null);
  const autoNx = autoNext || live;
  const autoRec = autoRecord || live;

  // The flow runs in timers and promises: they read the step from refs, not from a render.
  const idxRef = useRef(0);
  const prepTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const prepEndsAt = useRef(0);
  // True while a recording starts (the mic opens): a second start (a tap during an automatic
  // start) is ignored.
  const startingRef = useRef(false);

  // The recorders call back into the flow functions below through this (set after them).
  type Handlers = { recorded: (wav: Blob) => void; recordError: (err: Error) => void; liveAnswer: (wav: Blob) => void; noSpeech: () => void };
  const handlers = useRef<Handlers | null>(null);
  const onRecorded = (wav: Blob) => handlers.current?.recorded(wav);
  const onRecordError = (err: Error) => handlers.current?.recordError(err);
  const answerRec = useRecorder(MAX_ANSWER_SECONDS, onRecorded, onRecordError);
  const talkRec = useRecorder(PART2_TALK_SECONDS, onRecorded, onRecordError);
  // Live mode, Part 1 / Part 3 and the rounding-off question: the turn ends by itself.
  const liveRec = useLiveTurn({
    onAnswer: (wav) => handlers.current?.liveAnswer(wav),
    onError: onRecordError,
    onNoSpeech: () => handlers.current?.noSpeech(),
  });
  // Tokens (every user action takes a new one), the run (one per test), the voice, the audio
  // context made in the "Start the test" click, and the live status line. On unmount the Part 2
  // countdown stops first, then the voice, then the audio context closes.
  const voice = useExaminerTurn({
    onUnmount: () => {
      if (prepTimer.current) clearInterval(prepTimer.current);
    },
  });
  const { tokenRef, runRef, status, setStatus, say, closeAudio } = voice;
  /** The steps of the running test (read by timers and promises: never a stale render). */
  const cur = () => stepsRef.current;

  function clearPrep() {
    if (prepTimer.current) clearInterval(prepTimer.current);
    prepTimer.current = null;
  }

  // The first question's voice is made while the learner reads the intro.
  useEffect(() => {
    if (plan?.length) prefetchTts(splitForTts(examinerLine(plan, 0)));
  }, [plan]);

  const { answers, setAnswers, sendAnswer } = useMockAnswers(runRef, cur);

  // Leaving mid-test (or while answers are still uploading) loses them: ask first.
  const sending = answers.some((a) => isBusy(a, "sending"));
  useLeaveGuard(stage === "test" || sending, t("mock.leaveConfirm"));

  // The mock-test id stops covering calls once the report shows and the last answer is in,
  // and when the learner leaves the page (SUB-001 P2 review b).
  useEffect(() => {
    if (stage === "report" && !sending) setMockTestId(null);
  }, [stage, sending]);
  useEffect(() => () => setMockTestId(null), []);

  function goTo(i: number) {
    const token = ++tokenRef.current;
    clearPrep();
    stopVoice();
    setError(null);
    roundOffRef.current = null;
    setRoundOff(null);
    idxRef.current = i;
    const list = cur();
    if (i >= list.length) {
      closeAudio();
      setStatus("");
      setStage("report");
      return;
    }
    setIdx(i);
    setPhase("asking");
    if (live) say(t("live.examinerAsking"));
    setNotes("");
    setPrepLeft(PREP_SECONDS);
    if (i + 1 < list.length) prefetchTts(splitForTts(examinerLine(list, i + 1)));
    const part = list[i].part;
    // The mic opens only after the voice has ended (it must not hear the examiner).
    void speakNaturalDone(examinerLine(list, i)).then(() => {
      if (tokenRef.current !== token) return; // the learner moved on, or started to answer
      if (part === "part2") startPrep();
      else if (autoRec) void startAnswer(true);
      else setPhase("ready");
    });
  }

  /** Live mode, after the Part 2 talk: one short question to round off (not scored). */
  function startRoundOff(i: number) {
    const token = ++tokenRef.current;
    const q = roundOffQuestion(round);
    idxRef.current = i;
    roundOffRef.current = q;
    setRoundOff(q);
    setError(null);
    setPhase("asking");
    say(t("live.examinerAsking"));
    void speakNaturalDone(q).then(() => {
      if (tokenRef.current === token) void startAnswer(true);
    });
  }

  /** Live mode, after the last Part 1 / Part 3 question: the AI examiner asks one more question
   * about the answer (its transcript comes back with the upload). On any failure or after
   * FOLLOWUP_WAIT_MS the test simply goes on. */
  async function askFollowup(i: number, sent: Promise<PronunciationAttempt | null>) {
    const token = ++tokenRef.current;
    const step = cur()[i];
    setPhase("thinking");
    say(t("live.thinking"));
    let question: string | null = null;
    if (step && step.part !== "part2") question = await followupQuestion({ part: step.part, topic: step.topic, question: step.question, sent, fetchFollowup });
    if (tokenRef.current !== token) return; // skipped or ended meanwhile
    if (question) {
      stepsRef.current = withFollowup(cur(), i, question);
      setSteps(stepsRef.current);
    }
    goTo(i + 1);
  }

  function start() {
    runRef.current++;
    const run = runRef.current;
    setAnswers([]);
    stepsRef.current = [...(plan ?? [])];
    setSteps(stepsRef.current);
    setStage("test");
    // Inside the click: the audio context made here is allowed to run, and every recording of
    // the test (also the automatic ones, started by a timer) uses it.
    voice.newAudioContext();
    goTo(0); // also unlocks audio for iOS before the first question is spoken
    // SUB-001 P2: the test takes one mock_tests unit; its answers and follow-ups then carry the
    // session id (lib/http.ts) and use no other limit. Over the plan's limit the paywall opens
    // (lib/http.ts fires the quota event) and the test goes back to the intro.
    setMockTestId(null);
    postJSON<{ id: string }>("/ielts/mock-tests")
      .then((s) => {
        if (runRef.current === run) setMockTestId(s.id);
      })
      .catch((err) => {
        if (runRef.current !== run || !(err instanceof ApiError) || err.code !== "quota_exceeded") return;
        runRef.current++;
        tokenRef.current++;
        answerRec.cancel();
        talkRec.cancel();
        liveRec.cancel();
        setStatus("");
        clearPrep();
        stopVoice();
        closeAudio();
        setAnswers([]);
        setStage("intro");
      });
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
      if (auto && autoRec && tokenRef.current === token) void startAnswer(true);
    }, 250);
  }

  /** After a recording could not start or could not be used: back to the record button with the
   * message. In Part 2, preparation time that was left keeps counting down (no automatic start at
   * its end, so a mic that failed is not tried again by itself). */
  function backToAnswer(message: string, prepLeftMs: number) {
    setError(message);
    if (roundOffRef.current || cur()[idxRef.current]?.part !== "part2") {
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
    const step = cur()[idxRef.current];
    if (!step) return;
    const token = auto ? tokenRef.current : ++tokenRef.current;
    const prepLeftMs = step.part === "part2" && prepTimer.current ? prepEndsAt.current - Date.now() : 0;
    const useLive = live && (roundOffRef.current != null || step.part !== "part2");
    stopVoice(); // the microphone must not hear the examiner
    clearPrep();
    setError(null);
    setPhase("starting");
    if (live) setStatus("");
    startingRef.current = true;
    // A tap (the fallback when the mic could not open by itself): this click may start audio.
    voice.unlockOnTap(auto);
    const rec = step.part === "part2" ? talkRec : answerRec;
    let started: boolean;
    try {
      started = useLive ? await liveRec.start(voice.audioContext()) : await rec.start({ context: voice.audioContext() });
    } catch (err) {
      startingRef.current = false;
      if (tokenRef.current !== token) return; // skipped or ended meanwhile
      backToAnswer(useLive ? voice.liveMicError(err) : err instanceof AudioStartError ? err.message : t("common.micDenied"), prepLeftMs);
      return;
    }
    startingRef.current = false;
    if (tokenRef.current !== token) {
      if (useLive) liveRec.cancel();
      else rec.cancel(); // skipped while the microphone was opening
      return;
    }
    if (!started) {
      backToAnswer(t("common.micDenied"), prepLeftMs);
      return;
    }
    if (live) setStatus(t("live.yourTurn"));
    setPhase("recording");
  }

  function finishAnswer() {
    tokenRef.current++;
    const i = idxRef.current;
    const part2 = cur()[i]?.part === "part2";
    let wav: Blob | null;
    try {
      wav = (part2 ? talkRec : answerRec).stop();
    } catch (err) {
      // e.g. a silent microphone: say so and let the learner answer again or skip
      backToAnswer(err instanceof Error ? err.message : t("common.noAudio"), 0);
      return;
    }
    if (!wav) return;
    afterAnswer(i, sendAnswer(i, wav));
  }

  function afterAnswer(i: number, sent: Promise<PronunciationAttempt | null>) {
    const list = cur();
    if (live && list[i]?.part === "part2") startRoundOff(i);
    else if (live && followups && followupAfter(list, i)) void askFollowup(i, sent);
    else if (autoNx) goTo(i + 1);
    else setPhase("sent");
  }

  function skip() {
    // Skipping in the middle of the Part 2 talk throws the talk away: ask first.
    const i = idxRef.current;
    // The answer is already sent (waiting for the follow-up, or the rounding-off question): go on.
    if (phase === "thinking" || roundOffRef.current) {
      tokenRef.current++;
      liveRec.cancel();
      goTo(i + 1);
      return;
    }
    if (phase === "recording" && cur()[i]?.part === "part2" && !window.confirm(t("mock.skipTalkConfirm"))) return;
    tokenRef.current++;
    answerRec.cancel();
    talkRec.cancel();
    liveRec.cancel();
    setAnswers((list) => withAnswer(list, i, { status: "skipped" }));
    goTo(i + 1);
  }

  function endTest() {
    const recording = phase === "recording";
    if (!window.confirm(t(recording ? "mock.endRecordingConfirm" : "mock.endConfirm"))) return;
    tokenRef.current++;
    if (recording && !roundOffRef.current) {
      // What was said so far is sent for scoring, like "Done".
      const i = idxRef.current;
      const part2 = cur()[i]?.part === "part2";
      try {
        const wav = live && !part2 ? liveRec.stop() : (part2 ? talkRec : answerRec).stop();
        if (wav) void sendAnswer(i, wav);
      } catch {
        // silent or empty: nothing to send
      }
    }
    answerRec.cancel();
    talkRec.cancel();
    liveRec.cancel();
    setStatus("");
    clearPrep();
    stopVoice();
    closeAudio();
    setStage("report");
  }

  function newTest() {
    runRef.current++; // uploads of the old test that end now are dropped
    setMockTestId(null);
    setAnswers([]);
    stepsRef.current = [];
    setSteps([]);
    setStage("intro");
    setRound((r) => r + 1); // new sets: the ones just done count as done now
  }

  useEffect(() => {
    handlers.current = {
      recorded: (wav) => {
        tokenRef.current++;
        const i = idxRef.current;
        afterAnswer(i, sendAnswer(i, wav));
      },
      recordError: (err) => backToAnswer(err.message, 0),
      liveAnswer: (wav) => {
        tokenRef.current++;
        const i = idxRef.current;
        voice.sayGotIt();
        if (roundOffRef.current) goTo(i + 1); // the rounding-off answer is not scored
        else afterAnswer(i, sendAnswer(i, wav));
      },
      noSpeech: () => {
        tokenRef.current++;
        setStatus("");
        setPhase("nospeech");
      },
    };
  });

  return {
    planQuery,
    plan,
    stage,
    idx,
    phase,
    answers,
    steps,
    roundOff,
    prepLeft,
    notes,
    setNotes,
    error,
    status,
    options: { autoNext, autoRecord, live, followups, setAutoNext, setAutoRecord, setLive, setFollowups },
    answerRec,
    talkRec,
    liveRec,
    start,
    goTo,
    startAnswer,
    finishAnswer,
    skip,
    endTest,
    newTest,
  };
}
