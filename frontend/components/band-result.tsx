"use client";

// The shared pieces of the IELTS results: the mock test report (components/mock-test/report.tsx),
// the Part 1/2/3 practice result (components/ielts-answer-result.tsx) and the live practice
// summary (components/live-practice.tsx). Summary first: the band in plain words and against the
// learner's goal, one or two next steps with an example from their answer, the actions; then the
// four criteria (band + one sentence, details folded), then the rest. The maths and the picks are
// in lib/ielts-result.ts.

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Icon, type IconName } from "@/components/icon";
import { StoredAudio } from "@/components/stored-audio";
import { bandColor, formatBand } from "@/lib/band";
import { sendEvent } from "@/lib/billing-api";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { answerBand, answerUnscoredReason, bandLevelKeys, criterionSentenceKey, goalProgress, type AnswerStatus, type Example, type NextStep, type NoScoreReason, type ShownBand, type UnscoredReason } from "@/lib/ielts-result";
import { answerBands, type Answer } from "@/lib/ielts-flow/mock-answers";
import type { CriterionId } from "@/lib/mock-test";
import { useSessionStore } from "@/lib/session-store";

const FADE_MS = 340; // .fade in globals.css (0.32s)

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// The last input was a key (not a pointer): only then does the focused summary heading show a
// focus ring (data-ring, globals.css .br-summary). Browsers decide :focus-visible for script focus
// on their own (a fresh page load counts as keyboard), so a tap could end on a ringed heading.
let keyboardLast = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    if (!e.metaKey && !e.ctrlKey && !e.altKey) keyboardLast = true;
  }, true);
  window.addEventListener("pointerdown", () => {
    keyboardLast = false;
  }, true);
}

/** On arrival: focus the summary heading (keyboard and screen-reader users land on it; the button
 * they pressed is gone) and bring the summary into view after the fade-in. Once per mount. */
export function useArrivalFocus(headingRef: RefObject<HTMLElement | null>, sectionRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const h = headingRef.current;
    if (h) {
      h.dataset.ring = keyboardLast ? "on" : "off";
      h.focus({ preventScroll: true });
    }
    const reduced = prefersReducedMotion();
    const timer = setTimeout(() => {
      const el = sectionRef.current;
      if (!el) return;
      // Only scroll when the summary's top is out of view (no jump when it is already there).
      const top = el.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight * 0.6) el.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    }, reduced ? 0 : FADE_MS);
    return () => clearTimeout(timer);
  }, [headingRef, sectionRef]);
}

/** The learner's band goal (Settings), or null. */
export function useTargetBand(): number | null {
  return useSessionStore((s) => s.user?.targetBand ?? null);
}

export function criterionName(t: ReturnType<typeof useI18n>["t"], id: string): string {
  return t(`rubric.criterion.${id}` as MessageKey);
}

/** What the summary says when there is no band (yet): a title, a sentence and an icon. */
export type NoBand = { title: string; text: string; icon: IconName; spin?: boolean };

type T = ReturnType<typeof useI18n>["t"];

/** The no-band title and sentence of a summary (mock test, live practice): nothing answered; none
 * of the answers scored; or Pronunciation only / too few scores. Each with the reason all answers
 * share, or "each answer below says why". */
export function noBandSummary(t: T, { answered, withBands, pronOnly, reason }: { answered: number; withBands: number; pronOnly: boolean; reason: NoScoreReason | null }): { title: string; text: string } {
  if (answered === 0) return { title: t("mock.report.noBand"), text: t("ielts.result.noAnswers") };
  const why = reason ? t(`ielts.result.why.${reason}`) : t("ielts.result.mixedNote");
  if (withBands === 0) return { title: t("ielts.result.noneScored"), text: why };
  return { title: t("ielts.result.noBandTitle"), text: `${pronOnly ? t("ielts.result.pronOnlyNote") : t("ielts.result.fewNote")} ${why}` };
}

/** Why one answer has no AI scores, in a sentence (an answer row that folds out). `pronOnly`: it
 * still has a Pronunciation band. */
export function unscoredText(t: T, reason: UnscoredReason, pronOnly: boolean): string {
  if (reason === "short") return t("ielts.result.tooShort.text");
  if (reason === "offTopic") return t("ielts.result.offTopic.text");
  if (reason === "memorised") return t("ielts.result.memorised.text");
  if (reason === "locked") return t("ielts.result.why.locked");
  if (reason === "classPool") return t("ielts.result.why.classPool");
  if (reason === "classDaily") return t("ielts.result.why.classDaily");
  if (reason === "retry") return t("ielts.result.why.retry");
  return pronOnly ? t("mock.noAiScore") : t("ielts.result.why.unavailable");
}

// One paywall_shown event per browser session for locked results (shared with the rubric panel's
// locked card, components/rubric-panel.tsx).
const LOCKED_EVENT_KEY = "speakup.paywall.report";

/** The /upgrade link of a result whose AI criteria are locked by the plan limit (not_assessed
 * reason plan_limit): the practice result, the live summary and the mock report. */
export function LockedUpgrade() {
  const { t } = useI18n();
  useEffect(() => {
    try {
      if (sessionStorage.getItem(LOCKED_EVENT_KEY)) return;
      sessionStorage.setItem(LOCKED_EVENT_KEY, "1");
    } catch {
      // storage blocked: send it (at worst a few extra events)
    }
    sendEvent("paywall_shown", { metric: "ielts_grading", place: "report" });
  }, []);
  return (
    <Link href="/upgrade" className="ds-btn ds-btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => sendEvent("upgrade_clicked", { from: "report" })}>
      <Icon name="premium" />
      <span>{t("ielts.result.locked.cta")}</span>
    </Link>
  );
}

function BandTile({ band }: { band: number }) {
  const { t } = useI18n();
  return (
    // The heading says the band for screen readers; this is the visual.
    <div aria-hidden="true" className="br-tile">
      <span style={{ font: "800 var(--text-4xl)/1 var(--font-display)", fontVariantNumeric: "tabular-nums", color: bandColor(band) }}>{formatBand(band)}</span>
      <span style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--ds-text-muted)" }}>{t("ielts.result.of9")}</span>
    </div>
  );
}

function GoalLine({ band, target }: { band: number | null; target: number | null }) {
  const { t } = useI18n();
  const goal = goalProgress(band, target);
  if (band == null) return null;
  if (!goal) {
    return (
      <Link href="/settings" className="ds-tap" style={{ fontSize: "var(--text-sm)", fontWeight: 600 }}>
        <Icon name="accuracy" />
        <span>{t("ielts.result.goal.set")}</span>
      </Link>
    );
  }
  return (
    <p style={{ margin: 0, display: "flex", gap: 8, alignItems: "baseline", fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text)" }}>
      <span style={{ color: goal.reached ? "var(--ds-success)" : "var(--ds-primary)", display: "inline-flex" }}>
        <Icon name={goal.reached ? "best" : "accuracy"} />
      </span>
      <span>{goal.reached ? t("ielts.result.goal.reached", { target: formatBand(goal.target) }) : t("ielts.result.goal.toGo", { target: formatBand(goal.target), gap: formatBand(goal.gap) })}</span>
    </p>
  );
}

function ExampleFix({ example, showQuestion }: { example: Example; showQuestion: boolean }) {
  const { t } = useI18n();
  return (
    <div className="br-example">
      <p style={{ margin: 0 }}>
        <span style={{ fontWeight: 700, color: "var(--ds-danger)", display: "inline-flex", alignItems: "center", gap: 4, verticalAlign: "bottom" }}>
          <Icon name="close" />
          {t("ielts.result.next.youSaid")}
        </span>{" "}
        <q style={{ color: "var(--ds-text)" }}>{example.quote}</q>
      </p>
      <p style={{ margin: 0 }}>
        <span style={{ fontWeight: 700, color: "var(--ds-success)", display: "inline-flex", alignItems: "center", gap: 4, verticalAlign: "bottom" }}>
          <Icon name="check" />
          {t("ielts.result.next.better")}
        </span>{" "}
        <q style={{ color: "var(--ds-text)", fontWeight: 600 }}>{example.correction}</q>
      </p>
      {example.explanation && <p style={{ margin: 0, color: "var(--ds-text-secondary)" }}>{example.explanation}</p>}
      {showQuestion && example.question && <p className="ds-hint">{t("ielts.result.next.inQuestion", { question: example.question })}</p>}
    </div>
  );
}

/** One or two next steps from the weakest criteria, with an example from the learner's answer. */
export function NextSteps({ steps, id, showQuestion = false }: { steps: NextStep[]; id?: string; showQuestion?: boolean }) {
  const { t } = useI18n();
  if (steps.length === 0) return null;
  return (
    <div id={id} className="br-next">
      <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8, font: "700 var(--text-base)/1.3 var(--font-display)", color: "var(--ds-text)" }}>
        <span style={{ color: "var(--ds-primary)", display: "inline-flex" }}>
          <Icon name="tip" />
        </span>
        {t("ielts.result.next.title")}
      </h3>
      <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 14 }}>
        {steps.map((s, i) => (
          <li key={s.criterion} style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 10px", alignItems: "baseline" }}>
              <b style={{ color: "var(--ds-text)" }}>{t("ielts.result.next.lowest", { criterion: criterionName(t, s.criterion), band: formatBand(s.band) })}</b>
              {i === 0 && <span className="br-chip">{t("ielts.result.next.focusLabel")}</span>}
            </div>
            <p style={{ margin: 0, color: "var(--ds-text)" }}>{t(s.tip)}</p>
            {/* The second step stays short (the tip only), so the actions stay close to the band. */}
            {i === 0 && s.example && <ExampleFix example={s.example} showQuestion={showQuestion} />}
            {i === 0 && s.word && <p style={{ margin: 0, color: "var(--ds-text)" }}>{t("ielts.result.next.word", { word: s.word })}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The summary card. `shown` is the band the data supports (lib/ielts-result.ts shownBand /
 * practiceBand); without one, `noBand` says why. The heading takes focus on arrival; when the band
 * comes in or changes later (grading in the background) it is announced once, politely.
 */
export function ResultSummary({
  kicker,
  shown,
  noBand,
  basis,
  status,
  steps,
  allGood,
  allGoodText,
  actions,
  bare = false,
}: {
  bare?: boolean; // inside another card (live practice): no card of its own
  kicker: string;
  shown: ShownBand;
  noBand: NoBand;
  basis?: ReactNode;
  status?: ReactNode;
  steps: NextStep[];
  allGood?: boolean;
  allGoodText?: string; // the "all strong" line for this screen (a provisional band has its own)
  actions: ReactNode;
}) {
  const { t } = useI18n();
  const target = useTargetBand();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const ids = { title: useId(), text: useId(), next: useId() };
  useArrivalFocus(headingRef, sectionRef);

  const band = shown.band;
  const level = band != null ? bandLevelKeys(band) : null;
  // Announce a band that arrives after the first render (the heading already says the first one).
  const [seen, setSeen] = useState(band);
  const [announce, setAnnounce] = useState("");
  if (band !== seen) {
    setSeen(band);
    setAnnounce(band != null && level ? t("ielts.result.announce", { band: formatBand(band), level: t(level.title) }) : "");
  }

  return (
    <section ref={sectionRef} className={bare ? "br-summary br-bare" : "ds-card br-summary"} aria-labelledby={ids.title}>
      <div aria-live="polite" className="ds-sr-only">
        {announce}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "12px 16px" }}>
        {band != null && <BandTile band={band} />}
        <div style={{ flex: "1 1 0", minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          <div aria-hidden="true" style={{ fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--ds-text-muted)" }}>
            {kicker}
          </div>
          <h2 id={ids.title} ref={headingRef} tabIndex={-1} className="pr-headline" aria-describedby={ids.text} style={{ outlineOffset: 4 }}>
            <span className="ds-sr-only">{kicker}: </span>
            {band != null && level ? (
              t("ielts.result.headline", { band: formatBand(band), level: t(level.title) })
            ) : (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                <span style={{ display: "inline-flex", color: "var(--ds-text-muted)" }}>
                  <Icon name={noBand.icon} spin={noBand.spin} size="md" />
                </span>
                {noBand.title}
              </span>
            )}
          </h2>
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
        <p id={ids.text} style={{ margin: 0, fontSize: "var(--text-base)", color: "var(--ds-text-secondary)" }}>
          {band != null && level ? t(level.text) : noBand.text}
        </p>
        {band != null && shown.provisional && (
          <p style={{ margin: 0, display: "flex", gap: 6, alignItems: "baseline", fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
            <span style={{ color: "var(--ds-warning)", display: "inline-flex" }}>
              <Icon name="tip" />
            </span>
            {t("ielts.result.provisional", { missing: shown.missing.map((id) => criterionName(t, id)).join(", ") })}
          </p>
        )}
        <GoalLine band={band} target={target} />
      </div>
      {status}
      {steps.length > 0 ? (
        <NextSteps steps={steps} id={ids.next} showQuestion />
      ) : (
        allGood &&
        band != null && (
          <p className="br-next" style={{ margin: 0, color: "var(--ds-text)" }}>
            <Icon name="best" style={{ marginRight: 8, color: "var(--ds-success)" }} />
            {shown.provisional ? t("ielts.result.next.allGoodSoFar") : (allGoodText ?? t("ielts.result.next.allGood"))}
          </p>
        )
      )}
      {actions}
      {basis}
    </section>
  );
}

/** Try again / next / new test: the same group near the summary and at the end. */
export function ResultActions({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div role="group" aria-label={label} className="br-actions">
      {children}
    </div>
  );
}

export type CriterionRow = { id: CriterionId; band: number | null; pending?: boolean; noScore?: string; details?: ReactNode }; // noScore: why there is no band

/** The four criteria: name, band and one plain sentence each; the details fold out. The criterion
 * to work on first is marked with text (not only colour). */
export function CriteriaBreakdown({ rows, focus }: { rows: CriterionRow[]; focus: CriterionId | null }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <section className="ds-card ds-section" aria-labelledby={titleId} style={{ minWidth: 0 }}>
      <div>
        <h2 id={titleId} className="ds-section-title">
          {t("ielts.result.crit.title")}
        </h2>
        <p className="ds-hint">{t("ielts.result.crit.hint")}</p>
      </div>
      <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
        {rows.map((r) => (
          <li key={r.id} className="br-crit">
            <CriterionLine row={r} focus={focus === r.id} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function CriterionLine({ row, focus }: { row: CriterionRow; focus: boolean }) {
  const { t } = useI18n();
  const { id, band, pending } = row;
  const head = (
    <span className="br-crit-head">
      <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ display: "flex", flexWrap: "wrap", gap: "4px 8px", alignItems: "center" }}>
          <b style={{ color: "var(--ds-text)" }}>{criterionName(t, id)}</b>
          {focus && <span className="br-chip">{t("ielts.result.next.focusLabel")}</span>}
        </span>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
          {band != null ? t(criterionSentenceKey(id, band)) : pending ? t("ielts.result.crit.scoring") : (row.noScore ?? t("ielts.result.crit.notScored"))}
        </span>
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "flex-end" }}>
        {pending && band == null ? (
          <Icon name="loading" spin />
        ) : (
          <span style={{ font: "800 var(--text-lg)/1.2 var(--font-display)", fontVariantNumeric: "tabular-nums", color: "var(--ds-text)", whiteSpace: "nowrap" }}>
            {band != null ? (
              <>
                <span aria-hidden="true">{formatBand(band)}</span>
                <span className="ds-sr-only">{t("ielts.result.outOf9", { band: formatBand(band) })}</span>
              </>
            ) : (
              "–"
            )}
          </span>
        )}
        {row.details && (
          <span className="br-chev" aria-hidden="true">
            <Icon name="chevronDown" />
          </span>
        )}
      </span>
      <span aria-hidden="true" className="br-bar">
        <span style={{ width: `${((band ?? 0) / 9) * 100}%`, background: band != null ? bandColor(band) : "transparent" }} />
      </span>
    </span>
  );
  if (!row.details) return head;
  return (
    <details className="br-fold">
      <summary>{head}</summary>
      <div className="br-fold-body">
        <p className="ds-hint">{t(`ielts.result.crit.what.${id}`)}</p>
        {row.details}
      </div>
    </details>
  );
}

/** A criterion's feedback from one rubric: why, what went well, mistakes with fixes, next step. */
export function CriterionFeedback({ rationale, strengths, issues, advice }: { rationale?: string; strengths?: string[]; issues?: { quote: string; correction: string; explanation: string }[]; advice?: string }) {
  const { t } = useI18n();
  const good = (strengths ?? []).filter((s) => s.trim());
  const fixes = (issues ?? []).filter((i) => i.quote?.trim() && i.correction?.trim());
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: "var(--text-sm)", minWidth: 0 }}>
      {rationale?.trim() && (
        <p style={{ margin: 0, color: "var(--ds-text)" }}>
          <b>{t("ielts.result.crit.why")}:</b> {rationale}
        </p>
      )}
      {good.length > 0 && (
        <div>
          <b style={{ color: "var(--ds-text)" }}>{t("ielts.result.crit.good")}:</b>
          <ul style={{ margin: "2px 0 0", paddingLeft: 18, listStyle: "disc", color: "var(--ds-text-secondary)" }}>
            {good.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </div>
      )}
      {fixes.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <b style={{ color: "var(--ds-text)" }}>{t("ielts.result.crit.fix")}:</b>
          {fixes.map((f, i) => (
            <ExampleFix key={i} example={{ ...f, question: null }} showQuestion={false} />
          ))}
        </div>
      )}
      {advice?.trim() && (
        <p style={{ margin: 0, color: "var(--ds-text-secondary)" }}>
          <b style={{ color: "var(--ds-text)" }}>{t("ielts.result.next.advice")}</b> {advice}
        </p>
      )}
    </div>
  );
}

/** What the learner said: the recording(s) and the transcript. Missing audio and an empty
 * transcript say so; a long answer wraps (never wider than the card). */
export function Transcript({ text, audio, note }: { text: string | null; audio: string[]; note?: ReactNode }) {
  const { t } = useI18n();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      {audio.length > 0 ? (
        audio.map((src, i) => (
          <StoredAudio
            key={src}
            controls
            preload="none"
            src={src}
            aria-label={audio.length > 1 ? t("ielts.result.playPiece", { n: i + 1 }) : t("ielts.result.play")}
            style={{ width: "100%", maxWidth: 420, height: 40 }}
          />
        ))
      ) : (
        <p className="ds-hint" style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <Icon name="mute" />
          {t("ielts.result.noAudio")}
        </p>
      )}
      <p style={{ margin: 0, fontSize: "var(--text-base)", lineHeight: 1.7, color: text?.trim() ? "var(--ds-text)" : "var(--ds-text-muted)", overflowWrap: "anywhere" }}>
        {text?.trim() || t("common.notRecognized")}
      </p>
      {note}
    </div>
  );
}

// The status of an answer row, as text with an icon (never only a colour).
export function AnswerStatusText({ status, answer }: { status: AnswerStatus; answer: Answer | undefined }) {
  const { t } = useI18n();
  const bands = answerBands(answer);
  const band = answerBand(bands);
  const muted = { display: "inline-flex", alignItems: "center", gap: 4, color: "var(--ds-text-muted)" } as const;
  switch (status) {
    case "graded":
      return band != null ? <b style={{ color: "var(--ds-text)" }}>{t("mock.bandShort", { band: formatBand(band) })}</b> : <span style={muted}>{t("mock.notScored")}</span>;
    case "partial":
      return (
        <span style={muted}>
          {bands.pronunciation != null ? t("ielts.result.q.pronOnly", { band: formatBand(bands.pronunciation) }) : t("mock.notScored")}
        </span>
      );
    case "grading":
    case "sending":
      return (
        <span style={muted}>
          <Icon name="loading" spin />
          {status === "sending" ? t("mock.sending") : t("history.pending")}
        </span>
      );
    case "stale":
      return <span style={muted}>{t("mock.notScoredYet")}</span>;
    case "skipped":
      return (
        <span style={muted}>
          <Icon name="skip" />
          {t("mock.row.skipped")}
        </span>
      );
    case "notAnswered":
      return <span style={muted}>{t("mock.row.notAnswered")}</span>;
    case "empty":
      return (
        <span style={muted}>
          <Icon name="mute" />
          {t("ielts.result.q.empty")}
        </span>
      );
    case "unscored": {
      // Sent and graded, but not scored: say why (too short, off topic, memorised, AI down).
      const reason = answerUnscoredReason(answer) ?? "unavailable";
      return (
        <span style={muted}>
          <Icon name={reason === "locked" ? "lock" : reason === "unavailable" ? "loadFailed" : "tip"} />
          {t(`ielts.result.q.unscored.${reason}`)}
        </span>
      );
    }
    case "quota":
    case "failed":
      return (
        <span style={{ ...muted, color: "var(--ds-danger)" }}>
          <Icon name="loadFailed" />
          {status === "quota" ? t("mock.notScored") : t("ielts.result.q.failed")}
        </span>
      );
  }
}
