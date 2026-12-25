// IELTS Speaking mock test (app/mock-test): the plan of questions and the band maths of the
// report. No React and no "@/" imports, so scripts/mock-test.test.mjs can check it in Node.

export type MockPart = "part1" | "part2" | "part3";

export const PART1_QUESTIONS = 4;
export const PART3_QUESTIONS = 3;
export const PREP_SECONDS = 60; // Part 2 preparation, as in the real test
export const PART2_TALK_SECONDS = 120; // the examiner stops the long turn at 2 minutes
export const PART2_MIN_TALK_SECONDS = 60; // the learner should speak at least 1 minute

// A question set as the backend sends it (lib/ielts-api.ts QuestionSet, the fields used here).
export type PlanSet = { id: string; topic: string; prompt: string; points: string[]; questions: string[] };

export type MockStep =
  | { part: "part1" | "part3"; setId: string; topic: string; question: string; prompt: string; followup?: boolean }
  | { part: "part2"; setId: string; topic: string; question: string; prompt: string; points: string[] };

/**
 * The steps of one test: PART1_QUESTIONS Part 1 questions (from the first Part 1 set, then the
 * next ones), the cue card, and PART3_QUESTIONS Part 3 questions: the cue card's own (linked to
 * the Part 2 topic) first, then the questions of the extra sets. `prompt` of a Part 3 step is the
 * cue card it follows (shown as "linked to Part 2").
 */
export function buildPlan(part1Sets: PlanSet[], card: PlanSet, part3Sets: PlanSet[] = []): MockStep[] {
  const part1: MockStep[] = [];
  for (const set of part1Sets) {
    for (const question of set.questions) {
      if (part1.length >= PART1_QUESTIONS) break;
      if (question.trim()) part1.push({ part: "part1", setId: set.id, topic: set.topic, question, prompt: "" });
    }
  }
  const part3: MockStep[] = [];
  for (const set of [card, ...part3Sets]) {
    for (const question of set.questions) {
      if (part3.length >= PART3_QUESTIONS) break;
      if (question.trim()) part3.push({ part: "part3", setId: set.id, topic: set.topic, question, prompt: set.prompt });
    }
  }
  const part2: MockStep = { part: "part2", setId: card.id, topic: card.topic, question: card.prompt, prompt: card.prompt, points: card.points };
  return [...part1, part2, ...part3];
}

/** Questions still missing from a plan built from these sets (0 = enough). */
export function missingQuestions(part: "part1" | "part3", sets: PlanSet[]): number {
  const want = part === "part1" ? PART1_QUESTIONS : PART3_QUESTIONS;
  const have = sets.reduce((n, s) => n + s.questions.filter((q) => q.trim()).length, 0);
  return Math.max(0, want - have);
}

/** Position of a step in its part: "Part 1 · question n of total". */
export function stepInPart(plan: MockStep[], index: number): { n: number; total: number } {
  const part = plan[index]?.part;
  const same = plan.filter((s) => s.part === part);
  const n = plan.slice(0, index + 1).filter((s) => s.part === part).length;
  return { n, total: same.length };
}

/**
 * What the examiner says for a step (in English, read aloud): a Part 1 question, with
 * "Let's talk about …" when a new topic starts; the cue card with its points; a Part 3 question.
 */
export function examinerLine(plan: MockStep[], index: number): string {
  const step = plan[index];
  if (!step) return "";
  if (step.part === "part2") {
    const points = step.points.filter((p) => p.trim());
    return points.length ? `${step.prompt} You should say: ${points.join("; ")}.` : step.prompt;
  }
  const prev = plan[index - 1];
  if (step.part === "part1" && step.topic && (!prev || prev.part !== "part1" || prev.setId !== step.setId)) {
    return `Let's talk about ${step.topic.toLowerCase()}. ${step.question}`;
  }
  return step.question;
}

// ---- Live examiner ----

// Short rounding-off questions after the Part 2 talk when the cue card has no Part 3 question
// left (no AI). Neutral, so they fit any card.
export const ROUND_OFF_QUESTIONS = [
  "Thank you. Is this something you think about often?",
  "Thank you. Would you like to talk about this again in the future?",
  "Thank you. Do your friends feel the same way about it?",
  "Thank you. Would you recommend it to other people?",
];

/**
 * The one short question the examiner asks after the Part 2 talk in live mode: a question of
 * the cue card set that the plan does not use yet, else one of ROUND_OFF_QUESTIONS (`seed`
 * picks which, e.g. the round number).
 */
export function roundOffQuestion(plan: MockStep[], cardQuestions: string[], seed = 0): string {
  const used = new Set(plan.map((s) => s.question.trim().toLowerCase()));
  const unused = cardQuestions.map((q) => q.trim()).filter((q) => q && !used.has(q.toLowerCase()));
  if (unused.length) return unused[unused.length - 1];
  const n = ROUND_OFF_QUESTIONS.length;
  return ROUND_OFF_QUESTIONS[((Math.floor(seed) % n) + n) % n];
}

/**
 * Whether the examiner may add an AI follow-up after step `index` (live mode): the step is the
 * last Part 1 or Part 3 question of the plan so far, and its part has no follow-up yet (at most
 * one per part).
 */
export function followupAfter(plan: MockStep[], index: number): boolean {
  const step = plan[index];
  if (!step || step.part === "part2" || step.followup) return false;
  if (plan[index + 1]?.part === step.part) return false;
  return !plan.some((s) => s.part === step.part && "followup" in s && s.followup === true);
}

/** The plan with a follow-up question added right after step `index` (same part, set and topic). */
export function withFollowup(plan: MockStep[], index: number, question: string): MockStep[] {
  const step = plan[index];
  if (!step || step.part === "part2") return plan;
  const next: MockStep = { part: step.part, setId: step.setId, topic: step.topic, question, prompt: step.prompt, followup: true };
  return [...plan.slice(0, index + 1), next, ...plan.slice(index + 1)];
}

// ---- Bands ----

export const CRITERIA = ["fluency_coherence", "lexical_resource", "grammatical_range_accuracy", "pronunciation"] as const;
export type CriterionId = (typeof CRITERIA)[number];
export type Bands = Partial<Record<CriterionId, number>>;

// The parts of a rubric result (lib/pronunciation-api.ts RubricResult) the report reads.
export type RubricLike = {
  criteria?: { id: string; band: number }[] | null;
  pronunciation?: { assessed: boolean; band?: number } | null;
} | null;

function isBand(b: unknown): b is number {
  return typeof b === "number" && Number.isFinite(b) && b > 0 && b <= 9;
}

/** The criterion bands of one graded answer (a criterion that was not assessed is left out). */
export function criterionBands(rubric: RubricLike): Bands {
  const out: Bands = {};
  if (!rubric) return out;
  for (const c of rubric.criteria ?? []) {
    if ((CRITERIA as readonly string[]).includes(c.id) && c.id !== "pronunciation" && isBand(c.band)) out[c.id as CriterionId] = c.band;
  }
  if (rubric.pronunciation?.assessed && isBand(rubric.pronunciation.band)) out.pronunciation = rubric.pronunciation.band;
  return out;
}

/**
 * One Part 2 answer from its recordings (the talk is sent in pieces of at most 55 s, each graded
 * on its own): per criterion, the mean of the pieces that have it, weighted by their length, so a
 * short last piece counts less. Pieces with no bands (failed, still grading) are left out.
 */
export function combineSegments(segments: { bands: Bands; seconds: number }[]): Bands {
  const out: Bands = {};
  for (const id of CRITERIA) {
    let sum = 0;
    let weight = 0;
    for (const s of segments) {
      const b = s.bands[id];
      if (!isBand(b)) continue;
      const w = s.seconds > 0 ? s.seconds : 1;
      sum += b * w;
      weight += w;
    }
    if (weight > 0) out[id] = sum / weight;
  }
  return out;
}

/**
 * Rounds to the IELTS half band: a mean ending in .25 goes up to .5 and one ending in .75 goes up
 * to the next whole band (6.25 → 6.5, 6.75 → 7, 6.2 → 6, 6.7 → 6.5). Kept within 0–9.
 */
export function roundBand(mean: number): number {
  // The small nudge keeps 6.25 at 6.25 when floating point gives 6.2499999.
  const r = Math.floor(mean * 2 + 0.5 + 1e-9) / 2;
  return Math.min(9, Math.max(0, r));
}

export type MockAnswer = { part: MockPart; bands: Bands };

export type BandSummary = {
  band: number | null; // rounded; null: no graded answer
  mean: number | null; // the mean of the rounded criterion bands, before the last rounding
  criteria: Record<CriterionId, { band: number | null; mean: number | null; answers: number }>;
  missing: CriterionId[]; // criteria no answer has (the band is then from fewer than four)
  answers: number; // answers with at least one band
};

/**
 * The estimated band of a set of answers: for each criterion the mean over the answers that
 * have it, rounded with roundBand (the criterion band the report shows); then the mean of those
 * shown criterion bands, rounded with roundBand again, so the numbers on screen agree with the
 * rule. Answers that were skipped, failed or are still grading have no bands and are left out;
 * no graded answer = no band.
 */
export function summarizeBands(answers: MockAnswer[]): BandSummary {
  const graded = answers.filter((a) => CRITERIA.some((id) => isBand(a.bands[id])));
  const criteria = {} as BandSummary["criteria"];
  const shown: number[] = [];
  const missing: CriterionId[] = [];
  for (const id of CRITERIA) {
    const vals = graded.map((a) => a.bands[id]).filter(isBand);
    if (vals.length === 0) {
      criteria[id] = { band: null, mean: null, answers: 0 };
      missing.push(id);
      continue;
    }
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const band = roundBand(mean);
    criteria[id] = { band, mean, answers: vals.length };
    shown.push(band);
  }
  const mean = shown.length ? shown.reduce((s, v) => s + v, 0) / shown.length : null;
  return { band: mean == null ? null : roundBand(mean), mean, criteria, missing: mean == null ? [] : missing, answers: graded.length };
}

/** The whole test and each part on its own. */
export function mockReport(answers: MockAnswer[]): { overall: BandSummary; parts: Record<MockPart, BandSummary> } {
  return {
    overall: summarizeBands(answers),
    parts: {
      part1: summarizeBands(answers.filter((a) => a.part === "part1")),
      part2: summarizeBands(answers.filter((a) => a.part === "part2")),
      part3: summarizeBands(answers.filter((a) => a.part === "part3")),
    },
  };
}

/** A band as IELTS writes it: 6 → "6.0", 6.5 → "6.5". */
export function formatBand(band: number): string {
  return band.toFixed(1);
}
