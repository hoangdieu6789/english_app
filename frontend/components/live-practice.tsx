"use client";

// Live mode of Part 1 / Part 3 practice (hands-free): the examiner reads each question of the
// set aloud, the mic opens by itself when the voice has ended, and the turn ends when the learner
// has spoken and then stays quiet (useLiveTurn, lib/turn-taking.ts). Each answer is scored in
// the background (the same calls as normal practice) while the examiner goes on; at the end a
// list of the answers with their bands. Optional (off by default, it uses the free LLM quota):
// one AI follow-up question after each answer, with the existing followup endpoint.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Waveform } from "@/components/charts/waveform";
import { Icon } from "@/components/icon";
import { HeadphonesHint, HoldTip, LiveStatus, LiveTurnPanel, NoSpeechPanel, Toggle } from "@/components/live-turn";
import { fetchFollowup, type QuestionSet } from "@/lib/ielts-api";
import { canAskFollowup, followupTurns } from "@/lib/examiner";
import { criterionBands, formatBand, summarizeBands } from "@/lib/mock-test";
import { fetchPronunciationAttempt, submitPronunciationAttempt, type PronunciationAttempt } from "@/lib/pronunciation-api";
import { stopTts } from "@/lib/listening-api";
import { interruptSpeech } from "@/lib/chunk-player";
import { speakNatural, speakNaturalDone, stopSpeaking } from "@/lib/text-to-speech";
import { AudioStartError, unlockAudioContext } from "@/lib/wav-recorder";
import { useLiveTurn } from "@/lib/use-live-turn";
import { SCORE_AMBER, SCORE_GREEN, SCORE_RED } from "@/lib/score-color";
import { useI18n } from "@/lib/i18n";

type Answer =
  | { state: "sending" }
  | { state: "done"; attempt: PronunciationAttempt; at: number; stale?: boolean }
  | { state: "failed"; error: string; quota?: boolean };
type Item = { question: string; followup: boolean; answer: Answer };
type Turn = { qi: number; question: string; followup: boolean };
type Phase = "asking" | "starting" | "recording" | "ready" | "nospeech" | "thinking";

const POLL_LIMIT_MS = 3 * 60 * 1000; // as in the mock test
const FOLLOWUP_WAIT_MS = 20000;
const bigBtn: React.CSSProperties = { borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 };
const chip: React.CSSProperties = { fontSize: "var(--text-xs)", fontWeight: 600, padding: "2px 8px", borderRadius: 99, background: "var(--ds-primary-50)", color: "var(--ds-primary)" };

function stopVoice() {
  interruptSpeech();
  stopTts();
  stopSpeaking();
}

function bandColor(band: number) {
  if (band >= 7) return SCORE_GREEN;
  if (band >= 5) return SCORE_AMBER;
  return SCORE_RED;
}

function timeout(ms: number): Promise<null> {
  return new Promise((resolve) => setTimeout(() => resolve(null), ms));
}

export function LivePractice({ part, set, onNextSet }: { part: "part1" | "part3"; set: QuestionSet; onNextSet: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const questions = set.questions.filter((q) => q.trim());
  const [stage, setStage] = useState<"intro" | "run" | "summary">("intro");
  const [followups, setFollowups] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [turn, setTurn] = useState<Turn | null>(null);
  const [phase, setPhase] = useState<Phase>("asking");
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);

  // As in the mock test: every action takes a new token, and a speech or request that ends
  // later only goes on when nothing happened in between. runRef: uploads of an earlier run.
  const tokenRef = useRef(0);
  const runRef = useRef(0);
  const turnRef = useRef<Turn | null>(null);
  const gotIt = useRef(false); // "Got it" is said together with the next line
  const countRef = useRef(0); // answers in this run (the index of the next one)
  const audioCtx = useRef<AudioContext | null>(null);

  type Handlers = { answer: (wav: Blob) => void; error: (err: Error) => void; noSpeech: () => void };
  const handlers = useRef<Handlers | null>(null);
  const rec = useLiveTurn({
    onAnswer: (wav) => handlers.current?.answer(wav),
    onError: (err) => handlers.current?.error(err),
    onNoSpeech: () => handlers.current?.noSpeech(),
  });

  function closeAudio() {
    void audioCtx.current?.close().catch(() => undefined);
    audioCtx.current = null;
  }
  useEffect(
    () => () => {
      tokenRef.current++;
      stopVoice();
      void audioCtx.current?.close().catch(() => undefined);
    },
    [],
  );

  function say(text: string) {
    const pre = gotIt.current ? `${t("live.gotIt")} ` : "";
    gotIt.current = false;
    setStatus(pre + text);
  }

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
    closeAudio();
    audioCtx.current = unlockAudioContext();
    ask({ qi: 0, question: questions[0] ?? "", followup: false });
  }

  async function listen(auto: boolean) {
    const token = auto ? tokenRef.current : ++tokenRef.current;
    stopVoice();
    setError(null);
    setPhase("starting");
    setStatus("");
    if (!auto && audioCtx.current?.state !== "running") {
      closeAudio();
      audioCtx.current = unlockAudioContext(); // a tap may start audio
    }
    let started: boolean;
    try {
      started = await rec.start(audioCtx.current);
    } catch (err) {
      if (tokenRef.current !== token) return;
      setError(err instanceof AudioStartError ? t("live.blocked") : t("common.micDenied"));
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
    const askAi = async () => {
      const attempt = await sent;
      const text = attempt?.recognizedText ?? "";
      if (!canAskFollowup(part, [], text)) return null;
      const f = await fetchFollowup(part, set.topic, followupTurns([], from.question, text));
      return f.question?.trim() || null;
    };
    const question = await Promise.race([askAi().catch(() => null), timeout(FOLLOWUP_WAIT_MS)]);
    if (tokenRef.current !== token) return;
    if (question) ask({ qi: from.qi, question, followup: true });
    else advance(from);
  }

  async function submit(k: number, from: Turn, wav: Blob): Promise<PronunciationAttempt | null> {
    const run = runRef.current;
    const setAnswer = (answer: Answer) => {
      if (runRef.current === run) setItems((list) => list.map((it, j) => (j === k ? { ...it, answer } : it)));
    };
    try {
      const attempt = await submitPronunciationAttempt(wav, "", { type: part, prompt: from.question, questionSetId: set.id });
      setAnswer({ state: "done", attempt, at: Date.now() });
      return attempt;
    } catch (err) {
      const quota = (err as { status?: number }).status === 429;
      setAnswer({ state: "failed", error: err instanceof Error ? err.message : t("common.scoringFailed"), quota });
      return null;
    } finally {
      queryClient.invalidateQueries({ queryKey: ["ielts-sets", part] });
      queryClient.invalidateQueries({ queryKey: ["progress-summary"] });
      queryClient.invalidateQueries({ queryKey: ["review"] });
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
        gotIt.current = true;
        setStatus(t("live.gotIt"));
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
  const pending = items.flatMap((it) => (it.answer.state === "done" && it.answer.attempt.gradingStatus === "pending" && !it.answer.stale ? [{ id: it.answer.attempt.id, at: it.answer.at, last: it.answer.attempt }] : []));
  useQueries({
    queries: pending.map(({ id, at, last }) => ({
      queryKey: ["live-attempt", id],
      queryFn: async () => {
        const expired = Date.now() - at > POLL_LIMIT_MS;
        let attempt: PronunciationAttempt;
        try {
          attempt = await fetchPronunciationAttempt(id);
        } catch (err) {
          if (!expired) throw err;
          attempt = last;
        }
        if (attempt.gradingStatus !== "pending" || expired) {
          const stale = attempt.gradingStatus === "pending";
          setItems((list) => list.map((it) => (it.answer.state === "done" && it.answer.attempt.id === id ? { ...it, answer: { ...it.answer, attempt, stale } } : it)));
          if (!stale) queryClient.invalidateQueries({ queryKey: ["progress-summary"] });
        }
        return attempt;
      },
      refetchInterval: 3000,
      refetchIntervalInBackground: false,
      gcTime: 0,
    })),
  });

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
    return (
      <div className="fade" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h3 style={{ margin: 0, font: "700 var(--text-lg)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t("live.summaryTitle")}</h3>
        <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("live.summaryHint")}</div>
        <ol style={{ margin: 0, padding: 0, listStyle: "none" }}>
          {items.map((it, k) => (
            <SummaryRow key={k} item={it} />
          ))}
        </ol>
        <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
          <button onClick={start} className="ds-btn ds-btn-outline">
            <Icon name="refresh" />
            <span>{t("live.again")}</span>
          </button>
          <button onClick={onNextSet} className="ds-btn">
            <span>{t("ielts.nextSet")}</span>
            <Icon name="next" />
          </button>
        </div>
      </div>
    );
  }

  const sending = items.filter((it) => it.answer.state === "sending" || (it.answer.state === "done" && it.answer.attempt.gradingStatus === "pending" && !it.answer.stale)).length;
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
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-primary)", fontWeight: 600 }}>
          <Icon name="listen" />
          {t("mock.examinerSpeaking")}
        </span>
      ) : phase === "thinking" ? (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-primary)", fontWeight: 600 }}>
          <Icon name="loading" spin />
        </span>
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
        <button disabled aria-busy="true" className="ds-btn ds-btn-lg" style={bigBtn}>
          <Icon name="loading" size="lg" spin />
          <span>{t("mock.micStarting")}</span>
        </button>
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
      {items.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", textAlign: "center" }}>
          {sending > 0 && <Icon name="loading" spin />}
          {sending > 0 ? t("mock.gradingBackground", { n: items.length, m: sending }) : t("mock.allGraded", { n: items.length })}
        </div>
      )}
    </div>
  );
}

function SummaryRow({ item }: { item: Item }) {
  const { t } = useI18n();
  const a = item.answer;
  const graded = a.state === "done" && a.attempt.gradingStatus !== "pending";
  const band = graded ? summarizeBands([{ part: "part1", bands: criterionBands(a.attempt.rubric) }]).band : null;
  let status: React.ReactNode;
  if (a.state === "sending") status = t("mock.sending");
  else if (a.state === "failed") status = a.quota ? t("mock.quotaShort") : a.error;
  else if (a.attempt.gradingStatus === "pending") status = a.stale ? t("mock.notScoredYet") : t("history.pending");
  else if (band != null) status = <b style={{ color: bandColor(band), fontSize: "var(--text-sm)" }}>{t("mock.bandShort", { band: formatBand(band) })}</b>;
  else status = t("mock.notScored");
  return (
    <li style={{ display: "flex", flexDirection: "column", gap: 4, padding: "10px 0", borderTop: "1px solid var(--ds-border-subtle)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline" }}>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text)", minWidth: 0 }}>
          {item.question}
          {item.followup && <span style={{ ...chip, marginLeft: 6 }}>{t("live.followupRow")}</span>}
        </span>
        <span style={{ fontSize: "var(--text-xs)", color: a.state === "failed" ? "var(--ds-danger)" : "var(--ds-text-muted)", whiteSpace: "nowrap" }}>{status}</span>
      </div>
      {a.state === "done" && (
        <Link href={`/history/${a.attempt.id}`} className="ds-tap" style={{ fontSize: "var(--text-xs)", color: "var(--ds-primary)", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span>{t("mock.openHistory")}</span>
          <Icon name="chevronRight" />
        </Link>
      )}
    </li>
  );
}
