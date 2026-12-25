// Mock test plan and band maths (lib/mock-test.ts). Run: npm run test:mock-test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PART1_QUESTIONS,
  PART3_QUESTIONS,
  ROUND_OFF_QUESTIONS,
  buildPlan,
  followupAfter,
  roundOffQuestion,
  withFollowup,
  combineSegments,
  criterionBands,
  examinerLine,
  formatBand,
  missingQuestions,
  mockReport,
  roundBand,
  stepInPart,
  summarizeBands,
} from "../lib/mock-test.ts";

const set = (id, questions, extra = {}) => ({ id, topic: `Topic ${id}`, prompt: "", points: [], questions, ...extra });
const card = set("c1", ["P3 a?", "P3 b?", "P3 c?", "P3 d?"], { prompt: "Describe a place you like.", points: ["where", "why"] });

test("IELTS rounding: .25 up to .5, .75 up to the next band", () => {
  assert.equal(roundBand(6.25), 6.5);
  assert.equal(roundBand(6.75), 7);
  assert.equal(roundBand(6.2), 6);
  assert.equal(roundBand(6.24), 6);
  assert.equal(roundBand(6.5), 6.5);
  assert.equal(roundBand(6.7), 6.5);
  assert.equal(roundBand(6.74), 6.5);
  assert.equal(roundBand(6), 6);
  assert.equal(roundBand(5.999), 6);
  // (6 + 6 + 6.5 + 6.5 + 6.5 + 6.5 + 6 + 6) / 8 = 6.25 must not slip to 6 by floating point
  assert.equal(roundBand((6 + 6.5 + 6.5 + 6) / 4), 6.5);
  assert.equal(roundBand(0.1 + 0.15), 0.5);
  assert.equal(roundBand(9.6), 9);
  assert.equal(roundBand(-1), 0);
  assert.equal(formatBand(6), "6.0");
  assert.equal(formatBand(6.5), "6.5");
});

test("criterion bands: the three LLM criteria and an assessed Pronunciation", () => {
  const rubric = {
    criteria: [
      { id: "fluency_coherence", band: 6 },
      { id: "lexical_resource", band: 5 },
      { id: "grammatical_range_accuracy", band: 0 }, // not a band
      { id: "something_else", band: 7 },
    ],
    pronunciation: { assessed: true, band: 6.5 },
  };
  assert.deepEqual(criterionBands(rubric), { fluency_coherence: 6, lexical_resource: 5, pronunciation: 6.5 });
  assert.deepEqual(criterionBands({ criteria: [], pronunciation: { assessed: false, band: 6 } }), {});
  assert.deepEqual(criterionBands(null), {});
});

test("overall: mean of the four shown (rounded) criterion bands, rounded", () => {
  const s = summarizeBands([
    { part: "part1", bands: { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 5, pronunciation: 6 } },
    { part: "part1", bands: { fluency_coherence: 7, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 7 } },
  ]);
  // criteria: 6.5, 6, 5.5, 6.5 -> mean 6.125 -> 6.0
  assert.equal(s.criteria.fluency_coherence.band, 6.5);
  assert.equal(s.criteria.grammatical_range_accuracy.mean, 5.5);
  assert.equal(s.mean, 6.125);
  assert.equal(s.band, 6);
  assert.equal(s.answers, 2);
  assert.deepEqual(s.missing, []);
});

const CRITERIA_MEANS = (s) => ["fluency_coherence", "lexical_resource", "grammatical_range_accuracy", "pronunciation"].map((id) => Math.round(s.criteria[id].mean * 1000) / 1000);
const CRITERIA_BANDS = (s) => ["fluency_coherence", "lexical_resource", "grammatical_range_accuracy", "pronunciation"].map((id) => s.criteria[id].band);

test("the overall band comes from the shown criterion bands, not the raw means", () => {
  // Raw criterion means 6.2, 6.2, 6.2, 6.7 would give 6.325 -> 6.5. The report shows the
  // criteria as 6.0, 6.0, 6.0, 6.5; their mean is 6.125 -> 6.0, which is what must show.
  const answers = [
    { part: "part1", bands: { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 6.5 } },
    { part: "part1", bands: { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 7 } },
    { part: "part1", bands: { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 6.5 } },
    { part: "part1", bands: { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 7 } },
    { part: "part1", bands: { fluency_coherence: 7, lexical_resource: 7, grammatical_range_accuracy: 7, pronunciation: 6.5 } },
  ];
  const s = summarizeBands(answers);
  assert.deepEqual(CRITERIA_MEANS(s), [6.2, 6.2, 6.2, 6.7]);
  assert.deepEqual(CRITERIA_BANDS(s), [6, 6, 6, 6.5]);
  assert.equal(s.mean, 6.125);
  assert.equal(s.band, 6);
  // the other way: shown 6.5, 6.5, 6.5, 6 (raw 6.3, 6.3, 6.3, 6.2 = 6.275 -> 6.5) -> 6.375 -> 6.5
  const t = summarizeBands([{ part: "part3", bands: { fluency_coherence: 6.3, lexical_resource: 6.3, grammatical_range_accuracy: 6.3, pronunciation: 6.2 } }]);
  assert.deepEqual(CRITERIA_BANDS(t), [6.5, 6.5, 6.5, 6]);
  assert.equal(t.band, 6.5);
  // shown 6, 6, 6, 7 -> 6.25 -> 6.5 (raw 6.2, 6.2, 6.2, 6.8 = 6.35 -> 6.5 as well)
  const u = summarizeBands([{ part: "part3", bands: { fluency_coherence: 6.2, lexical_resource: 6.2, grammatical_range_accuracy: 6.2, pronunciation: 6.8 } }]);
  assert.equal(u.mean, 6.25);
  assert.equal(u.band, 6.5);
});

test("criterion means ending in .25 / .75 round up", () => {
  const s = summarizeBands([
    { part: "part3", bands: { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 7 } },
  ]);
  // mean 6.25 -> 6.5
  assert.equal(s.band, 6.5);
  const t = summarizeBands([
    { part: "part3", bands: { fluency_coherence: 7, lexical_resource: 7, grammatical_range_accuracy: 7, pronunciation: 6 } },
  ]);
  // mean 6.75 -> 7
  assert.equal(t.band, 7);
});

test("missing and ungraded answers are left out", () => {
  const s = summarizeBands([
    { part: "part1", bands: {} }, // skipped / failed / still grading
    { part: "part1", bands: { fluency_coherence: 5, lexical_resource: 5, grammatical_range_accuracy: 5 } }, // no Pronunciation
    { part: "part1", bands: { fluency_coherence: 7, lexical_resource: 7, grammatical_range_accuracy: 7, pronunciation: 8 } },
  ]);
  assert.equal(s.answers, 2);
  assert.equal(s.criteria.fluency_coherence.mean, 6);
  assert.equal(s.criteria.pronunciation.mean, 8); // only the answer that has it
  assert.equal(s.criteria.pronunciation.answers, 1);
  assert.equal(s.mean, 6.5);
  assert.equal(s.band, 6.5);
});

test("a criterion no answer has is listed as missing", () => {
  const s = summarizeBands([{ part: "part2", bands: { pronunciation: 6 } }]);
  assert.equal(s.band, 6);
  assert.deepEqual(s.missing, ["fluency_coherence", "lexical_resource", "grammatical_range_accuracy"]);
});

test("no answers -> no band", () => {
  for (const answers of [[], [{ part: "part1", bands: {} }]]) {
    const s = summarizeBands(answers);
    assert.equal(s.band, null);
    assert.equal(s.mean, null);
    assert.equal(s.answers, 0);
    assert.deepEqual(s.missing, []);
    assert.equal(s.criteria.lexical_resource.band, null);
  }
});

test("Part 2 pieces: mean weighted by length, failed pieces left out", () => {
  const bands = combineSegments([
    { bands: { fluency_coherence: 6, pronunciation: 6 }, seconds: 40 },
    { bands: { fluency_coherence: 7 }, seconds: 40 },
    { bands: { fluency_coherence: 4, pronunciation: 8 }, seconds: 20 },
    { bands: {}, seconds: 50 },
  ]);
  assert.equal(bands.fluency_coherence, (6 * 40 + 7 * 40 + 4 * 20) / 100);
  assert.equal(bands.pronunciation, (6 * 40 + 8 * 20) / 60);
  assert.equal(bands.lexical_resource, undefined);
  assert.deepEqual(combineSegments([]), {});
});

test("report: per part and overall; Part 2 counts as one answer", () => {
  const all = { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 6 };
  const r = mockReport([
    { part: "part1", bands: all },
    { part: "part2", bands: combineSegments([{ bands: { ...all, fluency_coherence: 8 }, seconds: 40 }, { bands: { ...all, fluency_coherence: 8 }, seconds: 40 }]) },
    { part: "part3", bands: {} },
  ]);
  assert.equal(r.parts.part1.band, 6);
  assert.equal(r.parts.part2.band, 6.5); // (8 + 6 + 6 + 6) / 4 = 6.5
  assert.equal(r.parts.part3.band, null);
  assert.equal(r.overall.criteria.fluency_coherence.mean, 7);
  assert.equal(r.overall.band, 6.5); // (7 + 6 + 6 + 6) / 4 = 6.25 -> 6.5
});

test("plan: 4 Part 1 questions over two sets, the cue card, 3 linked Part 3 questions", () => {
  const plan = buildPlan([set("a", ["A1?", "A2?", "A3?"]), set("b", ["B1?", "B2?", "B3?"])], card);
  assert.equal(plan.length, PART1_QUESTIONS + 1 + PART3_QUESTIONS);
  assert.deepEqual(plan.slice(0, 4).map((s) => s.question), ["A1?", "A2?", "A3?", "B1?"]);
  assert.equal(plan[4].part, "part2");
  assert.equal(plan[4].question, card.prompt);
  assert.deepEqual(plan[4].points, card.points);
  assert.deepEqual(plan.slice(5).map((s) => [s.part, s.question, s.setId, s.prompt]), [
    ["part3", "P3 a?", "c1", card.prompt],
    ["part3", "P3 b?", "c1", card.prompt],
    ["part3", "P3 c?", "c1", card.prompt],
  ]);
});

test("plan: a cue card with too few Part 3 questions is filled from another set", () => {
  const short = { ...card, questions: ["Only one?", " "] };
  assert.equal(missingQuestions("part3", [short]), 2);
  assert.equal(missingQuestions("part1", [set("a", ["1", "2", "3", "4"])]), 0);
  const plan = buildPlan([set("a", ["1", "2", "3", "4", "5"])], short, [set("x", ["X1?", "X2?", "X3?"], { prompt: "Other card" })]);
  assert.equal(plan.filter((s) => s.part === "part1").length, 4);
  assert.deepEqual(plan.slice(5).map((s) => s.question), ["Only one?", "X1?", "X2?"]);
  assert.equal(plan.at(-1).setId, "x");
});

test("examiner lines: a new Part 1 topic is introduced; the cue card is read with its points", () => {
  const plan = buildPlan([set("a", ["A1?", "A2?"]), set("b", ["B1?", "B2?"])], card);
  assert.equal(examinerLine(plan, 0), "Let's talk about topic a. A1?");
  assert.equal(examinerLine(plan, 1), "A2?");
  assert.equal(examinerLine(plan, 2), "Let's talk about topic b. B1?");
  assert.equal(examinerLine(plan, 4), "Describe a place you like. You should say: where; why.");
  assert.equal(examinerLine(plan, 5), "P3 a?");
  assert.equal(examinerLine(plan, 99), "");
});

test("step position within its part", () => {
  const plan = buildPlan([set("a", ["1", "2", "3", "4"])], card);
  assert.deepEqual(stepInPart(plan, 0), { n: 1, total: 4 });
  assert.deepEqual(stepInPart(plan, 3), { n: 4, total: 4 });
  assert.deepEqual(stepInPart(plan, 4), { n: 1, total: 1 });
  assert.deepEqual(stepInPart(plan, 7), { n: 3, total: 3 });
});

test("live: rounding-off question after Part 2 = an unused cue card question, else a fixed one", () => {
  const plan = buildPlan([set("a", ["Q1?", "Q2?", "Q3?", "Q4?"])], card);
  // the card has 4 questions and Part 3 uses 3: the 4th is left for the rounding-off question
  assert.equal(roundOffQuestion(plan, card.questions), "P3 d?");
  const small = set("c2", ["X?", "Y?", "Z?"], { prompt: "Describe a book.", points: [] });
  const plan2 = buildPlan([set("a", ["Q1?", "Q2?", "Q3?", "Q4?"])], small);
  assert.equal(roundOffQuestion(plan2, small.questions, 0), ROUND_OFF_QUESTIONS[0]);
  assert.equal(roundOffQuestion(plan2, small.questions, 5), ROUND_OFF_QUESTIONS[5 % ROUND_OFF_QUESTIONS.length]);
  assert.equal(roundOffQuestion(plan2, [], -1), ROUND_OFF_QUESTIONS[ROUND_OFF_QUESTIONS.length - 1]);
  // case and spaces do not make a used question look new
  assert.equal(roundOffQuestion(plan2, [" x? "], 1), ROUND_OFF_QUESTIONS[1]);
});

test("live: at most one AI follow-up per part, after its last question", () => {
  let plan = buildPlan([set("a", ["Q1?", "Q2?", "Q3?", "Q4?"])], card);
  const last1 = PART1_QUESTIONS - 1;
  assert.equal(followupAfter(plan, 0), false);
  assert.equal(followupAfter(plan, last1), true);
  assert.equal(followupAfter(plan, PART1_QUESTIONS), false); // Part 2
  assert.equal(followupAfter(plan, plan.length - 1), true); // last Part 3
  plan = withFollowup(plan, last1, "Why is that?");
  assert.equal(plan.length, PART1_QUESTIONS + 1 + PART3_QUESTIONS + 1);
  const f = plan[last1 + 1];
  assert.deepEqual(f, { part: "part1", setId: "a", topic: "Topic a", question: "Why is that?", prompt: "", followup: true });
  assert.equal(followupAfter(plan, last1 + 1), false); // the follow-up itself
  assert.equal(followupAfter(plan, last1), false); // no second one in Part 1
  assert.equal(examinerLine(plan, last1 + 1), "Why is that?");
  assert.equal(stepInPart(plan, last1 + 1).total, PART1_QUESTIONS + 1);
  // Part 3 still may have its own
  assert.equal(followupAfter(plan, plan.length - 1), true);
  // never after Part 2
  assert.equal(withFollowup(plan, PART1_QUESTIONS + 1, "x"), plan);
});
