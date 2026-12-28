"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { AppShell } from "@/components/app-shell";
import { ChunkedText } from "@/components/chunked-text";
import { Waveform } from "@/components/charts/waveform";
import { IeltsPracticeSlot, prefetchIeltsPractice } from "@/components/ielts-practice-slot";
import { HomeworkPractice } from "@/components/homework/homework-practice";
import { homeworkFromSearch } from "@/lib/homework";
import { PracticeResult } from "@/components/practice-result";
import type { IeltsPart } from "@/lib/ielts-api";
import { fetchNextSentence, type PracticeSentence } from "@/lib/practice-api";
import { submitPronunciationAttempt, type PronunciationAttempt } from "@/lib/pronunciation-api";
import { WavRecorder } from "@/lib/wav-recorder";
import { prefetchNatural, speakNatural } from "@/lib/text-to-speech";
import { useSessionStore } from "@/lib/session-store";
import { splitForTts } from "@/lib/voice-pick";
import { getLang, translate, useI18n, type MessageKey } from "@/lib/i18n";
import { useTabs } from "@/lib/use-tabs";
import { Loading, Skeleton } from "@/components/skeleton";
import { Icon, IconTile } from "@/components/icon";

type RecState = "idle" | "recording" | "processing" | "result" | "error";
type Mode = "shadowing" | IeltsPart;

// Short tab labels, so all four fit on a 390px phone without a hidden sideways scroll.
const MODES: { id: Mode; label: MessageKey }[] = [
  { id: "shadowing", label: "practice.tab.shadowing" },
  { id: "part1", label: "practice.tab.part1" },
  { id: "part2", label: "practice.tab.part2" },
  { id: "part3", label: "practice.tab.part3" },
];
const MODE_IDS = MODES.map((m) => m.id);

// CLS-002: /practice?assignment=<id> is class homework: the IELTS screen with the set fixed.
const noSubscribe = () => () => {};
export default function PracticePage() {
  const search = useSyncExternalStore(noSubscribe, () => window.location.search, () => "");
  const homework = homeworkFromSearch(search);
  if (!homework) return <RegularPractice />;
  return (
    <AppShell width={940}>
      <div className="fade" style={{ maxWidth: 940 }}>
        <HomeworkPractice assignmentId={homework.id} item={homework.item} />
      </div>
    </AppShell>
  );
}

function RegularPractice() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<Mode>("shadowing");
  const [sentence, setSentence] = useState<PracticeSentence | null>(null);
  const [sentenceLoading, setSentenceLoading] = useState(true);
  const [sentenceError, setSentenceError] = useState<string | null>(null);
  const [rec, setRec] = useState<RecState>("idle");
  const [recSecs, setRecSecs] = useState(0);
  const [result, setResult] = useState<PronunciationAttempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The WAV that was graded and the sentence it was graded against, for "Compare with the
  // sample" (played and measured in the browser). The text is the one sent for grading, not the
  // sentence on screen, so the sample always matches the recording.
  const [recording, setRecording] = useState<{ blob: Blob; url: string; text: string } | null>(null);
  // The object URL also lives in a ref, so it is revoked when a new one replaces it and when the
  // page unmounts (leaving Practice with a result on screen).
  const recordingUrlRef = useRef<string | null>(null);

  const recorderRef = useRef<WavRecorder | null>(null);

  // False after unmount: a take still being scored when the learner leaves must not make a new
  // object URL (nothing would revoke it).
  const mountedRef = useRef(true);
  function keepRecording(next: { blob: Blob; text: string } | null) {
    if (recordingUrlRef.current) URL.revokeObjectURL(recordingUrlRef.current);
    const url = next && mountedRef.current ? URL.createObjectURL(next.blob) : null;
    recordingUrlRef.current = url;
    setRecording(next && url ? { ...next, url } : null);
  }
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recordingUrlRef.current) URL.revokeObjectURL(recordingUrlRef.current);
      recordingUrlRef.current = null;
    };
  }, []);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Try again / Next sentence on the result: the result (and the pressed button) goes away, so
  // move focus to the record button instead of leaving it on <body>.
  const recordBtnRef = useRef<HTMLButtonElement>(null);
  const focusRecordRef = useRef(false);
  useEffect(() => {
    const btn = recordBtnRef.current;
    if (!focusRecordRef.current || rec !== "idle" || !btn || btn.disabled) return;
    focusRecordRef.current = false;
    btn.focus();
  }, [rec, sentence, sentenceLoading]);

  // Load the natural-voice clip of each new sentence in the background, so "Listen" plays at once
  // (the backend makes it once with Azure and caches it).
  // In the learner's sample voice: a new voice in Settings loads the clips again.
  // Only the normal speed: "Listen slowly" is its own Azure clip, and loading it too would double
  // the Azure calls for every sentence (free tier: 20 a minute) for a button used less often.
  const sentenceText = sentence?.text;
  const sampleVoice = useSessionStore((s) => s.user?.sampleVoice);
  useEffect(() => {
    if (sentenceText) prefetchNatural(splitForTts(sentenceText)); // the same pieces (and voice) speakNatural plays
  }, [sentenceText, sampleVoice]);

  async function loadNextSentence() {
    setSentenceLoading(true);
    setSentenceError(null);
    try {
      const next = await fetchNextSentence();
      setSentence(next);
    } catch (err) {
      setSentenceError(err instanceof Error ? err.message : t("practice.sentenceFailed"));
    } finally {
      setSentenceLoading(false);
    }
  }

  // First sentence: sentenceLoading starts true, so the effect only sets state when the
  // request settles (no synchronous setState inside the effect).
  useEffect(() => {
    let cancelled = false;
    fetchNextSentence()
      .then((next) => {
        if (!cancelled) setSentence(next);
      })
      .catch((err) => {
        if (!cancelled) setSentenceError(err instanceof Error ? err.message : translate(getLang(), "practice.sentenceFailed"));
      })
      .finally(() => {
        if (!cancelled) setSentenceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function startRecording() {
    setError(null);
    try {
      const recorder = new WavRecorder();
      await recorder.start();
      recorderRef.current = recorder;
      setRec("recording");
      setRecSecs(0);
      timerRef.current = setInterval(() => setRecSecs((s) => s + 1), 1000);
    } catch {
      setError(t("common.micDenied"));
      setRec("error");
    }
  }

  async function stopRecording() {
    if (timerRef.current) clearInterval(timerRef.current);
    const recorder = recorderRef.current;
    if (!recorder || !sentence) return;

    setRec("processing");
    const gradedText = sentence.text;
    try {
      const wavBlob = recorder.stop();
      const attempt = await submitPronunciationAttempt(wavBlob, gradedText);
      keepRecording({ blob: wavBlob, text: gradedText });
      setResult(attempt);
      setRec("result");
      queryClient.invalidateQueries({ queryKey: queryKeys.progressSummary() });
      queryClient.invalidateQueries({ queryKey: queryKeys.review() }); // new weak words
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.scoringFailed"));
      setRec("error");
    }
  }

  function toggleRecord() {
    if (rec === "idle" || rec === "error") startRecording();
    else if (rec === "recording") stopRecording();
  }

  function retryRecord() {
    if (timerRef.current) clearInterval(timerRef.current);
    setRec("idle");
    setRecSecs(0);
    setResult(null);
    keepRecording(null);
    setError(null);
  }

  function nextSentence() {
    if (timerRef.current) clearInterval(timerRef.current);
    setRec("idle");
    setRecSecs(0);
    setResult(null);
    keepRecording(null);
    setError(null);
    loadNextSentence();
  }

  const segBtnBase: React.CSSProperties = {
    border: "none",
    cursor: "pointer",
    fontSize: "var(--text-xs)",
    fontWeight: 600,
    padding: "6px 14px",
    borderRadius: 99,
    fontFamily: "inherit",
  };

  // Manual activation: the arrows only move the focus, Enter / Space opens the tab. Opening a
  // Part tab loads the IELTS chunk and a fresh question set (and a new part starts over), so
  // arrowing across the row must not open every part on the way. Focus still prefetches the chunk.
  const busy = rec === "recording" || rec === "processing";
  const modeTabs = useTabs({ tabs: MODE_IDS, selected: mode, onSelect: setMode, label: t("practice.tabs"), activation: "manual", isDisabled: () => busy });

  return (
    <AppShell width={940}>
      <div className="fade" style={{ maxWidth: 940, display: "flex", flexDirection: "column", gap: 20 }}>
        <div style={{ display: "flex", justifyContent: "safe center", minWidth: 0 }}>
          <div {...modeTabs.listProps} className="ds-tabs" style={{ display: "inline-flex", background: "var(--ds-surface-muted)", borderRadius: "var(--ds-radius-full)", padding: 3 }}>
            {MODES.map((m) => (
              <button
                key={m.id}
                {...modeTabs.tabProps(m.id)}
                disabled={busy}
                onClick={() => setMode(m.id)}
                onPointerEnter={m.id === "shadowing" ? undefined : prefetchIeltsPractice}
                onFocus={m.id === "shadowing" ? undefined : prefetchIeltsPractice}
                style={{
                  ...segBtnBase,
                  fontSize: "var(--text-sm)",
                  padding: "8px 14px",
                  minHeight: 44,
                  whiteSpace: "nowrap",
                  background: mode === m.id ? "var(--ds-surface)" : "transparent",
                  color: mode === m.id ? "var(--ds-primary)" : "var(--ds-text-muted)",
                  boxShadow: mode === m.id ? "var(--ds-shadow-xs)" : "none",
                }}
              >
                {t(m.label)}
              </button>
            ))}
          </div>
        </div>

        {/* One panel for the selected tab; same column and gap as before (the wrapper only adds the role). */}
        <div {...modeTabs.panelProps} style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          {mode !== "shadowing" ? (
            <>
              {/* key: switching part remounts the component, so it starts fresh. The IELTS code is
                  its own chunk, loaded when a Part tab is first opened (components/ielts-practice-slot.tsx). */}
              <IeltsPracticeSlot key={mode} part={mode} />
              <div
                className="ds-card"
                style={{ padding: "var(--ds-card-pad-sm) var(--ds-card-pad)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: "1 1 240px" }}>
                  <IconTile name="mockTest" />
                  <div>
                    <h2 className="ds-section-title">{t("mock.practiceLink.title")}</h2>
                    <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("mock.practiceLink.text")}</div>
                  </div>
                </div>
                <Link href="/mock-test" className="ds-btn ds-btn-outline">
                  <span>{t("mock.practiceLink.cta")}</span>
                  <Icon name="chevronRight" />
                </Link>
              </div>
            </>
          ) : (
            <>
              <section className="ds-card" style={{ padding: "var(--ds-card-pad)" }} aria-labelledby="practice-sentence-title">
                {/* The card's name for heading navigation (the sentence itself is the visible focus). */}
                <h2 id="practice-sentence-title" className="ds-sr-only">
                  {t("practice.sentenceTitle")}
                </h2>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", columnGap: 12, rowGap: 4, marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 10, rowGap: 4, minWidth: 0 }}>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        whiteSpace: "nowrap",
                        fontSize: "var(--text-xs)",
                        fontWeight: 600,
                        padding: "3px 10px",
                        borderRadius: 99,
                        background: "var(--ds-info-bg)",
                        color: "var(--ds-info)",
                      }}
                    >
                      <Icon name="ai" />
                      {t("practice.aiSentence")}
                    </span>
                    <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("practice.topicDaily")}</span>
                  </div>
                  <button onClick={nextSentence} disabled={sentenceLoading || rec === "processing"} className="ds-btn ds-btn-text ds-btn-sm">
                    <span>{t("practice.otherSentence")}</span>
                    <Icon name="refresh" />
                  </button>
                </div>

                <div style={{ textAlign: "center", padding: "8px 0 4px" }}>
                  {sentenceLoading && (
                    // The sentence's shape while the AI writes it (screen readers hear "Writing a sentence").
                    <Loading label={t("practice.generating")} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: "8px 0 12px" }}>
                      <Skeleton w={220} h={14} />
                      <Skeleton w="min(560px, 92%)" h={34} r="var(--ds-radius-md)" />
                      <Skeleton w="min(420px, 70%)" h={34} r="var(--ds-radius-md)" />
                      <Skeleton w={180} h={16} />
                      <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                        <Skeleton w={96} h={44} r="var(--ds-radius-lg)" />
                        <Skeleton w={140} h={44} r="var(--ds-radius-lg)" />
                      </div>
                    </Loading>
                  )}
                  {sentenceError && (
                    <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)", padding: "20px 0" }}>{sentenceError}</div>
                  )}
                  {sentence && !sentenceLoading && !sentenceError && (
                    <>
                      <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", marginBottom: 8 }}>{t("practice.listenThenRead")}</div>
                      <ChunkedText
                        key={sentence.text}
                        text={sentence.text}
                        size="display"
                        guideLink
                        extra={
                          <>
                            <button onClick={() => void speakNatural(sentence.text)} className="ds-btn ds-btn-outline ds-btn-sm">
                              <Icon name="listen" />
                              <span>{t("common.listenSample")}</span>
                            </button>
                            <button onClick={() => void speakNatural(sentence.text, { slow: true })} className="ds-btn ds-btn-outline ds-btn-sm">
                              <Icon name="listen" />
                              <span>{t("common.listenSlow")}</span>
                            </button>
                          </>
                        }
                      >
                        <div>
                          <div style={{ fontSize: "var(--text-base)", color: "var(--ds-text-muted)" }}>{sentence.phonetic}</div>
                          {sentence.gloss && (
                            <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", marginTop: 6, fontStyle: "italic" }}>
                              {sentence.gloss}
                            </div>
                          )}
                        </div>
                      </ChunkedText>
                    </>
                  )}
                </div>

                <div
                  style={{
                    marginTop: 20,
                    paddingTop: 20,
                    borderTop: "1px solid var(--ds-border-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                  }}
                >
                  <div style={{ width: "100%", maxWidth: 520, height: 64, display: "grid", placeItems: "center" }}>
                    <Waveform active={rec === "recording"} />
                  </div>
                </div>

                {/* The record button (with a mic or scoring error) is a direct child of the card, so on
                    phones it can stick to the bottom of the screen above the tab bar while the card is
                    on screen (.pr-recbar in globals.css). Wide screens: in place, as before. One button,
                    the same state and handlers on every screen size. */}
                {rec !== "result" && (
                  <div className="pr-recbar">
                    {(rec === "idle" || rec === "error") && (
                      <>
                        <button
                          ref={recordBtnRef}
                          onClick={toggleRecord}
                          disabled={!sentence}
                          className="ds-btn ds-btn-lg"
                          style={{ borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 }}
                        >
                          <Icon name="record" size="lg" />
                          <span>{t("practice.tapToSpeak")}</span>
                        </button>
                        {error && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>{error}</div>}
                      </>
                    )}
                    {rec === "recording" && (
                      <button
                        onClick={toggleRecord}
                        className="ds-btn ds-btn-lg"
                        style={{ borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56, animation: "recpulse 1.6s infinite" }}
                      >
                        <Icon name="stop" size="lg" />
                        <span>{t("practice.recordingStop", { time: `0:${String(recSecs).padStart(2, "0")}` })}</span>
                      </button>
                    )}
                    {rec === "processing" && (
                      <button
                        disabled
                        className="ds-btn ds-btn-lg"
                        style={{ borderRadius: "var(--ds-radius-full)", padding: "0 30px", height: 56 }}
                      >
                        <Icon name="loading" size="lg" spin />
                        <span>{t("practice.scoring")}</span>
                      </button>
                    )}
                  </div>
                )}
                {/* The line under the button stays in the page (not in the sticky bar), so the bar is short. */}
                {((rec === "idle" && !error) || rec === "recording" || rec === "processing") && (
                  <div className="pr-rechint">
                    {rec === "idle" && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("practice.relax")}</div>}
                    {rec === "recording" && (
                      <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-primary)", fontWeight: 600 }}>{t("practice.listening")}</div>
                    )}
                    {rec === "processing" && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("practice.sendingAzure")}</div>}
                  </div>
                )}
              </section>

              {rec === "result" && result && (
                <PracticeResult
                  key={result.id}
                  result={result}
                  recording={recording}
                  onRetry={() => {
                    focusRecordRef.current = true;
                    retryRecord();
                  }}
                  onNext={() => {
                    focusRecordRef.current = true;
                    nextSentence();
                  }}
                />
              )}
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}
