// What the IELTS results lead with (the mock test report, the Part 1/2/3 practice result and the
// live practice summary): the band in plain words, how far it is from the learner's goal, the
// weakest criterion and one or two next steps with an example from the learner's own answer.
// Pure (no React, no "@/" imports at run time), so scripts/ielts-result.test.mjs checks it in Node:
// npm run test:ielts-result

import type { RubricIssue, RubricResult } from "./pronunciation-api";
import { CRITERIA, criterionBands, roundBand, summarizeBands, type BandSummary, type Bands, type CriterionId } from "./mock-test";
import { isBusy, type Answer } from "./ielts-flow/mock-answers";

// A band from fewer criteria than this is not shown as a band (e.g. Pronunciation alone for a
// too-short answer, or when the AI could not score FC/LR/GRA). The same rule as the rubric panel.
export const MIN_CRITERIA_FOR_BAND = 3;
// From this band on every criterion counts as strong: no "work on this" pick.
export const STRONG_BAND = 8;

export type BandLevel = 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** A real IELTS band: 0.5 steps from 1 to 9 (not 0, which means "nothing assessed"). */
export function isValidBand(b: unknown): b is number {
  return typeof b === "number" && Number.isFinite(b) && b >= 1 && b <= 9 && Number.isInteger(b * 2);
}

/** The level a band belongs to (its whole band; 3 = 3.5 and below). 6.5 is still level 6. */
export function bandLevel(band: number): BandLevel {
  return Math.min(9, Math.max(3, Math.floor(band))) as BandLevel;
}

/** Message keys of the level name and its plain meaning (lib/i18n/messages/{vi,en}/ieltsResult.ts). */
export function bandLevelKeys(band: number): { title: `ielts.result.level.${BandLevel}.title`; text: `ielts.result.level.${BandLevel}.text` } {
  const l = bandLevel(band);
  return { title: `ielts.result.level.${l}.title`, text: `ielts.result.level.${l}.text` };
}

export type GoalProgress = { target: number; reached: boolean; gap: number };

/** The band against the learner's goal: reached, or how many bands to go (in 0.5 steps). Null
 * without a band or without a valid goal. */
export function goalProgress(band: number | null | undefined, target: number | null | undefined): GoalProgress | null {
  if (band == null || !isValidBand(band) || !isValidBand(target)) return null;
  const gap = Math.max(0, Math.round((target - band) * 2) / 2);
  return { target, reached: gap === 0, gap };
}

export type Tier = "high" | "mid" | "low";

/** 7+ high, 5.5–6.5 mid, 5 and below low: which plain sentence describes a criterion band. */
export function criterionTier(band: number): Tier {
  if (band >= 7) return "high";
  if (band >= 5.5) return "mid";
  return "low";
}

export function criterionSentenceKey(id: CriterionId, band: number): `ielts.result.crit.${CriterionId}.${Tier}` {
  return `ielts.result.crit.${id}.${criterionTier(band)}`;
}

// On a tie, the criterion with the most concrete advice comes first: the AI-scored ones quote
// the learner's words; Pronunciation has its own practice screens.
const TIE_ORDER: CriterionId[] = ["grammatical_range_accuracy", "lexical_resource", "fluency_coherence", "pronunciation"];

/**
 * The criterion to work on first: the lowest band; on a tie one with an example from the answer
 * (hasExample), then grammar, vocabulary, fluency, pronunciation. Null when no criterion has a
 * band, or when every band is STRONG_BAND or more.
 */
export function weakestCriterion(bands: Partial<Record<CriterionId, number | null>>, hasExample: (id: CriterionId) => boolean = () => false): CriterionId | null {
  const scored = TIE_ORDER.filter((id) => isValidBand(bands[id] ?? null));
  if (scored.length === 0) return null;
  const low = Math.min(...scored.map((id) => bands[id] as number));
  if (low >= STRONG_BAND) return null;
  const tied = scored.filter((id) => bands[id] === low);
  return tied.find(hasExample) ?? tied[0];
}

export type Example = { quote: string; correction: string; explanation: string; question: string | null };

// The answers a result is built from: the rubric of each graded answer and its question.
export type GradedAnswer = { rubric: RubricResult | null | undefined; question?: string | null };

function usable(is: RubricIssue): boolean {
  const q = is.quote?.trim() ?? "";
  const c = is.correction?.trim() ?? "";
  return q.length > 0 && c.length > 0 && q.toLowerCase() !== c.toLowerCase();
}

/**
 * The best example of a criterion's mistake from the learner's answers: a quote with its
 * correction, high-confidence first, then the ones that hurt understanding (impact "global"),
 * then the shortest quote (easiest to read). Null when no answer has one.
 */
export function bestExample(answers: GradedAnswer[], id: CriterionId): Example | null {
  if (id === "pronunciation") return null;
  const all = answers.flatMap((a) =>
    (a.rubric?.criteria ?? [])
      .filter((c) => c.id === id)
      .flatMap((c) => (c.issues ?? []).filter(usable).map((is) => ({ is, question: a.question ?? null }))),
  );
  if (all.length === 0) return null;
  const rank = (x: (typeof all)[number]) => (x.is.confidence === "high" ? 0 : 2) + (x.is.impact === "global" ? 0 : 1);
  const best = all
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x) - rank(b.x) || a.x.is.quote.length - b.x.is.quote.length || a.i - b.i)[0].x;
  return { quote: best.is.quote.trim(), correction: best.is.correction.trim(), explanation: (best.is.explanation ?? "").trim(), question: best.question };
}

/** The word said least clearly across the answers (most often listed as mispronounced; on a tie
 * the first one). Null when none. */
export function hardestWord(answers: GradedAnswer[]): string | null {
  const count = new Map<string, number>();
  for (const a of answers) for (const w of a.rubric?.pronunciation?.mispronounced_words ?? []) if (w.trim()) count.set(w.trim(), (count.get(w.trim()) ?? 0) + 1);
  let best: string | null = null;
  let n = 0;
  for (const [w, c] of count) if (c > n) [best, n] = [w, c];
  return best;
}

/** The grader's own next step for a criterion (written in the learner's language), from the answer
 * where that criterion scored lowest. Null when no answer has one. */
export function graderAdvice(answers: GradedAnswer[], id: CriterionId): string | null {
  let best: { text: string; band: number } | null = null;
  for (const a of answers) {
    for (const c of a.rubric?.criteria ?? []) {
      const text = c.next_step?.trim();
      if (c.id !== id || !text) continue;
      if (!best || c.band < best.band) best = { text, band: c.band };
    }
  }
  return best?.text ?? null;
}

export type NextStep = {
  criterion: CriterionId;
  band: number;
  tip: `ielts.result.tip.${CriterionId}`;
  example: Example | null; // FC / LR / GRA: a mistake from the learner's answer and its fix
  word: string | null; // Pronunciation: a word to practise
  advice: string | null; // the grader's own next step (learner's language)
};

/**
 * One or two next steps: the weakest criterion (with an example from the answers when there is
 * one), then the second weakest when it is also below 7 and the answers have an example for it.
 * Empty when there are no bands or every criterion is strong.
 */
export function nextSteps(answers: GradedAnswer[], bands: Partial<Record<CriterionId, number | null>>): NextStep[] {
  const examples = new Map(CRITERIA.map((id) => [id, bestExample(answers, id)] as const));
  const step = (id: CriterionId): NextStep => ({
    criterion: id,
    band: bands[id] as number,
    tip: `ielts.result.tip.${id}`,
    example: examples.get(id) ?? null,
    word: id === "pronunciation" ? hardestWord(answers) : null,
    advice: graderAdvice(answers, id),
  });
  const first = weakestCriterion(bands, (id) => examples.get(id) != null);
  if (!first) return [];
  const rest: Partial<Record<CriterionId, number | null>> = { ...bands, [first]: null };
  const second = weakestCriterion(rest, (id) => examples.get(id) != null);
  const out = [step(first)];
  if (second && (bands[second] as number) < 7 && examples.get(second)) out.push(step(second));
  return out;
}

export type ShownBand = { band: number | null; provisional: boolean; missing: CriterionId[]; criteria: number };

/** The band a set of answers may show: only from MIN_CRITERIA_FOR_BAND criteria or more
 * (provisional when one is missing). */
export function shownBand(summary: BandSummary): ShownBand {
  const criteria = CRITERIA.filter((id) => summary.criteria[id].band != null).length;
  const missing = CRITERIA.filter((id) => summary.criteria[id].band == null);
  if (summary.band == null || criteria < MIN_CRITERIA_FOR_BAND) return { band: null, provisional: false, missing, criteria };
  return { band: summary.band, provisional: missing.length > 0, missing, criteria };
}

/** The band of one answer from its criterion bands (null below MIN_CRITERIA_FOR_BAND criteria). */
export function answerBand(bands: Bands): number | null {
  return shownBand(summarizeBands([{ part: "part1", bands }])).band;
}

/**
 * The band of one practice answer, as the server worked it out (rubric.overall.band, already a
 * half band), with the same rule as the rubric panel: not from fewer than MIN_CRITERIA_FOR_BAND
 * criteria. Null while the AI grades, when it failed, or for a too-short answer.
 */
export function practiceBand(rubric: RubricResult | null | undefined): ShownBand {
  const bands = criterionBands(rubric ?? null);
  const criteria = CRITERIA.filter((id) => bands[id] != null).length;
  const missing = CRITERIA.filter((id) => bands[id] == null);
  const band = rubric?.overall?.band;
  if (!rubric || !isValidBand(band) || criteria < MIN_CRITERIA_FOR_BAND) return { band: null, provisional: false, missing, criteria };
  // Defensive: a server band that is not a half band is rounded the IELTS way.
  return { band: roundBand(band), provisional: missing.length > 0, missing, criteria };
}

export type AnswerStatus =
  | "notAnswered" // the test ended before this question
  | "skipped"
  | "sending"
  | "grading" // the AI is still scoring (polled)
  | "stale" // still not scored after the poll limit: see History later
  | "quota" // not scored: the daily AI limit is used up
  | "failed" // not sent or not scored
  | "empty" // sent, but nothing was heard
  | "partial" // scored, but from fewer than MIN_CRITERIA_FOR_BAND criteria (no AI scores)
  | "graded";

/** What a mock-test answer row says about its answer (in this order of importance). */
export function answerStatus(a: Answer | undefined): AnswerStatus {
  if (!a) return "notAnswered";
  if (a.status === "skipped") return "skipped";
  if (a.pieces.some((p) => p.state === "sending")) return "sending";
  if (isBusy(a, "grading")) return "grading";
  const done = a.pieces.flatMap((p) => (p.state === "done" ? [p] : []));
  if (done.length === 0) return a.pieces.some((p) => p.state === "failed" && p.quota) ? "quota" : "failed";
  const graded = done.filter((p) => p.attempt.gradingStatus !== "pending");
  if (graded.length === 0) return "stale";
  if (done.every((p) => !(p.attempt.recognizedText ?? "").trim())) return "empty";
  const bands = graded.map((p) => criterionBands(p.attempt.rubric));
  const criteria = CRITERIA.filter((id) => bands.some((b) => b[id] != null)).length;
  if (criteria === 0) return a.pieces.some((p) => p.state === "failed" && p.quota) ? "quota" : "failed";
  return criteria < MIN_CRITERIA_FOR_BAND ? "partial" : "graded";
}

/** The rubrics of the graded pieces of a set of answers, with their questions (for nextSteps). */
export function gradedAnswers(list: { answer: Answer | undefined; question: string }[]): GradedAnswer[] {
  return list.flatMap(({ answer, question }) =>
    answer?.status === "sent" ? answer.pieces.flatMap((p) => (p.state === "done" && p.attempt.gradingStatus !== "pending" && p.attempt.rubric ? [{ rubric: p.attempt.rubric, question }] : [])) : [],
  );
}
