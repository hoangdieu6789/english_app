"use client";

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ProgressRing } from "@/components/charts/progress-ring";
import { Icon, type IconName } from "@/components/icon";
import { PhrasingMarks, pauseIssueCount } from "@/components/phrasing-marks";
import { RubricPanel } from "@/components/rubric-panel";
import { ShadowCompare } from "@/components/shadow-compare";
import { SoundHelpButton } from "@/components/sound-help-button";
import { WordTips } from "@/components/word-tips";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { phonemeToIpa } from "@/lib/phonemes";
import {
  distinctSounds,
  errorKind,
  escapeAction,
  goodButSlow,
  nextStep,
  notSaid,
  resultBand,
  soundsWeakestFirst,
  wordStatus,
  SOUNDS_SHOWN,
  WEAK_SOUND,
  type NextStep,
  type ResultBand,
  type WordStatus,
} from "@/lib/practice-result";
import { resolveAudioUrl, type PronunciationAttempt, type WordScore } from "@/lib/pronunciation-api";
import { scoreColor, scoreColorSoft } from "@/lib/score-color";
import { StoredAudio } from "@/components/stored-audio";

const BAND: Record<ResultBand, { title: MessageKey; text: MessageKey; icon: IconName }> = {
  great: { title: "practice.result.great.title", text: "practice.result.great.text", icon: "best" },
  good: { title: "practice.result.good.title", text: "practice.result.good.text", icon: "band" },
  keep: { title: "practice.result.keep.title", text: "practice.result.keep.text", icon: "trendUp" },
  unclear: { title: "practice.result.unclear.title", text: "practice.result.unclear.text", icon: "record" },
};

const STATUS_LABEL: Record<WordStatus, MessageKey> = { good: "practice.good", fair: "practice.fair", needsWork: "practice.needsWork" };

// The cue that is not colour: no line = good, dotted underline = fair, wavy underline = needs work.
const STATUS_LINE: Record<WordStatus, CSSProperties> = {
  good: { textDecorationLine: "none" },
  fair: { textDecorationLine: "underline", textDecorationStyle: "dotted" },
  needsWork: { textDecorationLine: "underline", textDecorationStyle: "wavy" },
};
const LINE_BASE: CSSProperties = { textDecorationColor: "currentColor", textDecorationThickness: "0.08em", textUnderlineOffset: "0.22em" };

const FADE_MS = 340; // .fade in globals.css (0.32s)

const STATUS_SCORE: Record<WordStatus, number> = { good: 100, fair: 75, needsWork: 0 }; // legend colours

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** No animation to watch: reduced motion, or a hidden tab (requestAnimationFrame is paused there). */
function skipAnimation(): boolean {
  return prefersReducedMotion() || (typeof document !== "undefined" && document.hidden);
}

/** Counts up to target once (about 0.7s); with reduced motion or a hidden tab it shows the target at once. */
function useCountUp(target: number, ms = 700): number {
  const [value, setValue] = useState(() => (skipAnimation() ? target : 0));
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const skip = skipAnimation();
    const step = (now: number) => {
      const k = skip || document.hidden ? 1 : Math.min(1, (now - start) / ms);
      setValue(Math.round(target * (1 - (1 - k) ** 3)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

function nextStepText(t: ReturnType<typeof useI18n>["t"], step: NextStep): string {
  switch (step.kind) {
    case "sound": {
      const sound = step.word
        ? t("practice.result.next.sound", { sound: phonemeToIpa(step.phoneme), word: step.word })
        : t("practice.result.next.soundOnly", { sound: phonemeToIpa(step.phoneme) });
      return step.missed ? `${sound} ${t("practice.result.next.alsoMissed", { word: step.missed })}` : sound;
    }
    case "word":
      return t("practice.result.next.word", { word: step.word });
    case "missed":
      return t("practice.result.next.missed", { word: step.word });
    case "fluency":
      return t("practice.result.next.fluency");
    case "nextSentence":
      return t("practice.result.next.nextSentence");
  }
}

function Actions({ onRetry, onNext, retryFirst }: { onRetry: () => void; onNext: () => void; retryFirst: boolean }) {
  const { t } = useI18n();
  return (
    <div role="group" aria-label={t("practice.result.actions")} style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
      <button type="button" onClick={onRetry} className={retryFirst ? "ds-btn" : "ds-btn ds-btn-outline"} style={{ flex: "1 1 140px", whiteSpace: "nowrap" }}>
        <Icon name="refresh" />
        <span>{t("common.retry")}</span>
      </button>
      <button type="button" onClick={onNext} className={retryFirst ? "ds-btn ds-btn-outline" : "ds-btn"} style={{ flex: "1 1 140px", whiteSpace: "nowrap" }}>
        <span>{t("practice.nextSentence")}</span>
        <Icon name="next" />
      </button>
    </div>
  );
}

function ScoreRing({ score, unclear }: { score: number; unclear: boolean }) {
  const target = unclear ? 0 : Math.round(score);
  const shown = useCountUp(target);
  return (
    // Hidden from screen readers: the heading says the score once, not every count-up step.
    <div aria-hidden="true" style={{ position: "relative", width: 112, height: 112, flex: "none" }}>
      <ProgressRing pct={shown} color={scoreColor(score)} size={112} strokeWidth={10} />
      <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", textAlign: "center" }}>
        <div>
          <div style={{ font: "700 var(--text-3xl)/1.1 var(--font-display)", fontVariantNumeric: "tabular-nums", color: "var(--ds-text)" }}>
            {unclear ? "–" : shown}
          </div>
          {!unclear && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>/100</div>}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, score, help }: { label: string; score: number; help: string }) {
  const s = Math.round(score);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span style={{ fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--ds-text-secondary)" }}>{label}</span>
        <span style={{ font: "700 var(--text-lg)/1.2 var(--font-display)", color: scoreColor(score), fontVariantNumeric: "tabular-nums" }}>{s}</span>
      </div>
      <div aria-hidden="true" style={{ height: 8, background: "var(--ds-surface-muted)", borderRadius: "var(--ds-radius-full)", overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${Math.max(0, Math.min(100, score))}%`, background: scoreColor(score), borderRadius: "var(--ds-radius-full)" }} />
      </div>
      <p className="ds-hint">{help}</p>
    </div>
  );
}

function WordDetail({ w }: { w: WordScore }) {
  const { t } = useI18n();
  const status = wordStatus(w);
  const score = Math.round(w.accuracyScore);
  // A missed or extra word's sounds are not real scores (all 0): no sounds, no "How to say it".
  const sounds = notSaid(w) ? [] : (w.phonemes ?? []);
  const weakest = soundsWeakestFirst(sounds).find((p) => p.score < WEAK_SOUND);
  const kind = errorKind(w);
  const error =
    kind === "mispronunciation"
      ? t("practice.result.word.mispronunciation")
      : kind === "omission"
        ? t("practice.result.word.omission")
        : kind === "insertion"
          ? t("practice.result.word.insertion")
          : null;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        padding: "12px 14px",
        borderRadius: "var(--ds-radius-lg)",
        background: "var(--ds-surface-subtle)",
        border: "1px solid var(--ds-border-subtle)",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 10px" }}>
        <b style={{ font: "700 var(--text-lg)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{w.word}</b>
        {!notSaid(w) && <span style={{ fontWeight: 700, color: scoreColor(w.accuracyScore) }}>{score}/100</span>}
        {!notSaid(w) && <span style={{ color: "var(--ds-text-secondary)" }}>· {t(STATUS_LABEL[status])}</span>}
      </div>
      {error && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{error}</div>}
      {sounds.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: "var(--text-sm)" }}>
          <span style={{ color: "var(--ds-text-muted)" }}>{t("practice.result.word.sounds")}</span>
          {sounds.map((p, i) => (
            <span
              key={i}
              style={{ padding: "2px 8px", borderRadius: "var(--ds-radius-sm)", background: "var(--ds-surface)", color: scoreColor(p.score), fontWeight: 700 }}
            >
              {phonemeToIpa(p.phoneme)} {Math.round(p.score)}
            </span>
          ))}
          {weakest && <SoundHelpButton phoneme={weakest.phoneme} withSound />}
        </div>
      )}
    </div>
  );
}

function WordsCard({ result }: { result: PronunciationAttempt }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<number | null>(null);
  // The word buttons, so Escape can put focus back on the selected word when the detail
  // (which may hold the focused "How to say" button) unmounts.
  const wordRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const titleId = useId();
  const detailId = useId();
  const words = result.wordScores;
  const pick = selected != null ? words[selected] : null;
  const detailRef = useRef<HTMLDivElement>(null);
  // Escape closes the open word detail (the word buttons are aria-pressed toggles). Where focus
  // goes, and why an Escape inside the sound guide <dialog> is left alone: lib/practice-result.ts
  // escapeAction (tested in scripts/practice-result.test.mjs).
  const onEscape = (target: EventTarget | null): boolean => {
    if (selected == null) return false;
    const el = target instanceof Element ? target : null;
    const action = escapeAction({
      inDialog: !!el?.closest("dialog"),
      inDetail: !!el && !!detailRef.current?.contains(el),
      onBody: !el || el === document.body || el === document.documentElement,
    });
    if (action === "ignore") return false;
    if (action === "closeAndFocus") wordRefs.current[selected]?.focus();
    setSelected(null);
    return true;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (onEscape(e.target)) e.stopPropagation();
  };
  // Focus on <body> (a click on plain text in the detail): the key never reaches the card.
  const escapeRef = useRef(onEscape);
  useEffect(() => {
    escapeRef.current = onEscape;
  });
  useEffect(() => {
    if (selected == null) return;
    const onDocKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const a = document.activeElement;
      if (a && a !== document.body && a !== document.documentElement) return;
      escapeRef.current(a);
    };
    document.addEventListener("keydown", onDocKey);
    return () => document.removeEventListener("keydown", onDocKey);
  }, [selected]);
  return (
    <section className="ds-card ds-section" aria-labelledby={titleId} style={{ minWidth: 0 }}>
      <h3 id={titleId} className="ds-section-title">
        {t("practice.result.words.title")}
      </h3>
      <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", overflowWrap: "anywhere" }}>
        <span style={{ color: "var(--ds-text-muted)" }}>{t("practice.result.heard")}</span>{" "}
        <span style={{ color: "var(--ds-text)", fontWeight: 600 }}>{result.recognizedText || t("common.notRecognized")}</span>
      </p>
      <StoredAudio controls src={resolveAudioUrl(result.audioUrl)} aria-label={t("practice.result.playMine")} style={{ width: "100%", maxWidth: 360, height: 40 }} />
      {words.length > 0 && (
        <div onKeyDown={onKeyDown} style={{ display: "contents" }}>
          <p className="ds-hint">{t("practice.result.words.hint")}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {words.map((w, i) => {
              const status = wordStatus(w);
              const score = Math.round(w.accuracyScore);
              const on = selected === i;
              return (
                <button
                  key={i}
                  ref={(el) => {
                    wordRefs.current[i] = el;
                  }}
                  type="button"
                  aria-pressed={on}
                  aria-controls={detailId}
                  aria-label={
                    notSaid(w)
                      ? `${w.word}: ${t(errorKind(w) === "omission" ? "practice.result.word.omission" : "practice.result.word.insertion")}`
                      : t("practice.result.word.aria", { word: w.word, score, status: t(STATUS_LABEL[status]) })
                  }
                  onClick={() => setSelected(on ? null : i)}
                  style={{
                    ...LINE_BASE,
                    ...STATUS_LINE[status],
                    font: "600 var(--text-xl)/1.4 var(--font-display)",
                    minHeight: 44,
                    minWidth: 44,
                    // Pressed: a 2 px frame as a border (not an inset box-shadow): forced-colors /
                    // Windows high-contrast mode drops shadows but paints borders, so the pressed
                    // word stays marked there. The padding shrinks by the border: same box size.
                    padding: on ? "0 6px" : "2px 8px",
                    border: on ? "2px solid currentColor" : "none",
                    borderRadius: "var(--ds-radius-md)",
                    cursor: "pointer",
                    color: scoreColor(w.accuracyScore),
                    background: scoreColorSoft(w.accuracyScore),
                    maxWidth: "100%",
                    overflowWrap: "anywhere",
                  }}
                >
                  {w.word}
                </button>
              );
            })}
          </div>
          <div id={detailId} ref={detailRef} aria-live="polite">
            {pick && <WordDetail w={pick} />}
          </div>
          <div
            role="list"
            aria-label={t("practice.result.words.legend")}
            style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px", paddingTop: 12, borderTop: "1px solid var(--ds-border-subtle)", fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}
          >
            {(Object.keys(STATUS_LABEL) as WordStatus[]).map((s) => (
              <span role="listitem" key={s} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span
                  aria-hidden="true"
                  style={{
                    ...LINE_BASE,
                    ...STATUS_LINE[s],
                    fontWeight: 700,
                    padding: "0 6px",
                    borderRadius: "var(--ds-radius-sm)",
                    color: scoreColor(STATUS_SCORE[s]),
                    background: scoreColorSoft(STATUS_SCORE[s]),
                  }}
                >
                  abc
                </span>
                {t(STATUS_LABEL[s])}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function SoundsCard({ result }: { result: PronunciationAttempt }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const titleId = useId();
  const listId = useId();
  // One row per sound that was really said (missed and extra words left out), with the lowest
  // score and the word it came from.
  const sorted = distinctSounds(result.wordScores, result.phonemeScores);
  const shown = all ? sorted : sorted.slice(0, SOUNDS_SHOWN);
  // One slot width for the whole list (also the hidden rows), so bars stay the same length.
  const anyWeak = sorted.some((p) => p.score < WEAK_SOUND);
  const cols = `minmax(3.4em, 5.5em) minmax(0, 1fr) 2.4em${anyWeak ? " 44px" : ""}`;
  return (
    <section className="ds-card ds-section" aria-labelledby={titleId} style={{ minWidth: 0 }}>
      <h3 id={titleId} className="ds-section-title">
        {t("practice.result.sounds.title")}
      </h3>
      {sorted.length === 0 ? (
        <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("practice.noPhonemes")}</p>
      ) : (
        <>
          <ul id={listId} style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column" }}>
            {shown.map((p) => {
              const s = Math.round(p.score);
              return (
                <li key={p.phoneme} className="ds-keep-cols" style={{ display: "grid", gridTemplateColumns: cols, alignItems: "center", gap: 10, minHeight: 44 }}>
                  <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                    <span style={{ font: "700 var(--text-base)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{phonemeToIpa(p.phoneme)}</span>
                    {p.word && (
                      <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        <span className="ds-sr-only">{t("practice.result.sounds.inWord")} </span>
                        {p.word}
                      </span>
                    )}
                  </span>
                  <span aria-hidden="true" style={{ height: 8, background: "var(--ds-surface-muted)", borderRadius: "var(--ds-radius-full)", overflow: "hidden" }}>
                    <span style={{ display: "block", height: "100%", borderRadius: "var(--ds-radius-full)", background: scoreColor(p.score), width: `${s}%` }} />
                  </span>
                  <span style={{ fontSize: "var(--text-sm)", fontWeight: 700, textAlign: "right", color: scoreColor(p.score), fontVariantNumeric: "tabular-nums" }}>
                    {s}
                    <span className="ds-sr-only"> / 100</span>
                  </span>
                  {anyWeak && <span style={{ width: 44, display: "inline-flex" }}>{p.score < WEAK_SOUND && <SoundHelpButton phoneme={p.phoneme} compact />}</span>}
                </li>
              );
            })}
          </ul>
          {sorted.length > SOUNDS_SHOWN && (
            <button type="button" className="ds-btn ds-btn-text ds-btn-sm" aria-expanded={all} aria-controls={listId} onClick={() => setAll(!all)} style={{ alignSelf: "flex-start" }}>
              <span>{all ? t("practice.result.sounds.showFewer") : t("practice.result.sounds.showAll", { n: sorted.length })}</span>
              <Icon name={all ? "chevronUp" : "chevronDown"} />
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** "More feedback": the longer panels, closed at first. They mount on first open (the pitch chart
 * measures its width) and stay mounted after, so closing and opening keeps their state. */
function MoreFeedback({ result, recording }: { result: PronunciationAttempt; recording: PracticeRecording | null }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  const [open, setOpen] = useState(false);
  const parts = [
    recording ? t("practice.compare.title") : null,
    pauseIssueCount(result.wordScores) > 0 ? t("chunk.marks.title") : null,
    result.rubric ? t("rubric.title") : null,
  ].filter((x): x is string => !!x);
  if (parts.length === 0) return null;
  return (
    <details
      className="pr-more"
      onToggle={(e) => {
        const now = e.currentTarget.open;
        setOpen(now);
        if (now) setOpened(true);
      }}
    >
      <summary className="ds-card" style={{ padding: "var(--ds-card-pad-sm) var(--ds-card-pad)", display: "flex", alignItems: "center", gap: 12, minHeight: 44 }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", font: "700 var(--text-base)/1.3 var(--font-display)", color: "var(--ds-text)" }}>{t("practice.result.more.title")}</span>
          <span style={{ display: "block", fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{parts.join(" · ")}</span>
        </span>
        <span className="pr-chev" style={{ display: "inline-flex", color: "var(--ds-text-muted)" }}>
          <Icon name="chevronDown" size="md" />
        </span>
      </summary>
      {opened && (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)", marginTop: "var(--ds-page-gap)" }}>
          {recording && <ShadowCompare text={recording.text} recordingBlob={recording.blob} recordingUrl={recording.url} active={open} />}
          <PhrasingMarks words={result.wordScores} />
          {result.rubric && <RubricPanel rubric={result.rubric} grader={result.grader} fluency={result.fluency} />}
        </div>
      )}
    </details>
  );
}

export type PracticeRecording = { blob: Blob; url: string; text: string };

/**
 * The Practice (shadowing) result: one summary first (score, a friendly message by band, the one
 * most useful next step, Try again / Next sentence), then word by word and the sounds, the word
 * tips, and the longer panels in "More feedback". Mount it with key={result.id}: the summary
 * takes focus (screen readers hear it) and the score counts up once per result.
 */
export function PracticeResult({
  result,
  recording,
  onRetry,
  onNext,
}: {
  result: PronunciationAttempt;
  recording: PracticeRecording | null;
  onRetry: () => void;
  onNext: () => void;
}) {
  const { t } = useI18n();
  const band = resultBand(result.overallScore, result.recognizedText, result.wordScores);
  const step = nextStep(result);
  const unclear = band === "unclear";
  const retryFirst = band === "keep" || unclear;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const ids = { title: useId(), text: useId(), step: useId() };

  useEffect(() => {
    // The record button is gone now: give focus to the summary, so keyboard and screen-reader
    // users land on it, and bring it into view.
    // Scroll after the fade-in (it moves the block up 10px), so it lands below the top bar.
    headingRef.current?.focus({ preventScroll: true });
    const reduced = prefersReducedMotion();
    const timer = setTimeout(() => sectionRef.current?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" }), reduced ? 0 : FADE_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="fade" style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)", minWidth: 0 }}>
      <section
        ref={sectionRef}
        className="ds-card"
        aria-labelledby={ids.title}
        style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 16, scrollMarginTop: 84, minWidth: 0 }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "16px 20px" }}>
          <ScoreRing score={result.overallScore} unclear={unclear} />
          <div style={{ flex: "1 1 150px", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            <div aria-hidden="true" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--ds-text-muted)" }}>
              <Icon name={BAND[band].icon} />
              {t("practice.result.title")}
            </div>
            <h2
              id={ids.title}
              ref={headingRef}
              tabIndex={-1}
              className="pr-headline"
              aria-describedby={step ? `${ids.text} ${ids.step}` : ids.text}
              style={{ outlineOffset: 4 }}
            >
              <span className="ds-sr-only">
                {t("practice.result.title")}: {unclear ? t("practice.result.noScore") : t("practice.result.scoreOutOf", { score: Math.round(result.overallScore) })}.{" "}
              </span>
              {t(BAND[band].title)}
            </h2>
            <p id={ids.text} style={{ margin: 0, fontSize: "var(--text-base)", color: "var(--ds-text-secondary)" }}>
              {t(goodButSlow(band, result.fluencyScore) ? "practice.result.good.textFluency" : BAND[band].text)}
            </p>
          </div>
        </div>

        {step && (
          <div
            id={ids.step}
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: "8px 12px",
              padding: "12px 14px",
              borderRadius: "var(--ds-radius-lg)",
              background: "var(--ds-primary-50)",
              color: "var(--ds-text)",
            }}
          >
            <span style={{ display: "inline-flex", gap: 8, alignItems: "baseline", flex: "1 1 220px", minWidth: 0 }}>
              <span style={{ color: "var(--ds-primary)" }}>
                <Icon name="tip" />
              </span>
              <span>
                <b>{t("practice.result.nextLabel")}</b> {nextStepText(t, step)}
              </span>
            </span>
            {step.kind === "sound" && <SoundHelpButton phoneme={step.phoneme} withSound />}
          </div>
        )}

        <Actions onRetry={onRetry} onNext={onNext} retryFirst={retryFirst} />

        {!unclear && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
              gap: "12px 24px",
              paddingTop: 14,
              borderTop: "1px solid var(--ds-border-subtle)",
            }}
          >
            <Stat label={t("common.accuracy")} score={result.overallScore} help={t("practice.result.accuracyHelp")} />
            <Stat label={t("common.fluency")} score={result.fluencyScore} help={t("practice.result.fluencyHelp")} />
          </div>
        )}
      </section>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: "var(--ds-page-gap)", alignItems: "start" }}>
        <WordsCard result={result} />
        <SoundsCard result={result} />
      </div>

      {/* Nothing heard: every word would be listed as missed, which does not help. */}
      {!unclear && <WordTips words={result.wordScores} />}

      <MoreFeedback result={result} recording={recording} />

      <div style={{ display: "flex", justifyContent: "center" }}>
        <div style={{ width: "100%", maxWidth: 420 }}>
          <Actions onRetry={onRetry} onNext={onNext} retryFirst={retryFirst} />
        </div>
      </div>
    </div>
  );
}
