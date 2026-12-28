// IELTS result helpers (lib/ielts-result.ts): band meaning, goal, weakest criterion, next steps,
// which band may be shown, answer status. Rubrics are in the backend shape
// (backend/internal/rubric/examples/sample-evaluation.json). Run: npm run test:ielts-result
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// lib/*.ts import "./mock-test", "./ielts-flow/mock-answers" (no extension, like the app).
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if ((spec.startsWith(".") || spec.startsWith("file:")) && !spec.endsWith(".ts")) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

const R = await import("../lib/ielts-result.ts");
const M = await import("../lib/mock-test.ts");

const issue = (quote, correction, over = {}) => ({ code: "X", quote, correction, explanation: "why", impact: "local", confidence: "high", ...over });
const crit = (id, band, issues = [], next_step = "") => ({ id, band, rationale: "r", strengths: [], issues, next_step });
const rubric = ({ fc, lr, gra, pron, issues = {}, advice = {}, words = [], overall } = {}) => {
  const criteria = [];
  if (fc != null) criteria.push(crit("fluency_coherence", fc, issues.fc ?? [], advice.fc ?? ""));
  if (lr != null) criteria.push(crit("lexical_resource", lr, issues.lr ?? [], advice.lr ?? ""));
  if (gra != null) criteria.push(crit("grammatical_range_accuracy", gra, issues.gra ?? [], advice.gra ?? ""));
  const shown = [fc, lr, gra, pron].filter((x) => x != null);
  const mean = shown.length ? shown.reduce((s, x) => s + x, 0) / shown.length : 0;
  return {
    version: "v2",
    task_type: "part1",
    overall: { band: overall ?? (shown.length ? M.roundBand(mean) : 0), mean, cefr: "", provisional: shown.length < 4, missing: [] },
    criteria,
    pronunciation: pron != null ? { id: "pronunciation", assessed: true, band: pron, coverage: "4/6", items: [], mispronounced_words: words } : undefined,
    not_assessed: [],
    summary: "",
  };
};
const attempt = (r, over = {}) => ({ id: "a" + Math.random(), gradingStatus: "done", rubric: r, recognizedText: "I go to school by bus.", ...over });
const sent = (...attempts) => ({ status: "sent", pieces: attempts.map((a) => ({ seconds: 0, state: "done", attempt: a, at: Date.now() })) });

test("bandLevel: the whole band, 3 and below together, 9 at most", () => {
  assert.equal(R.bandLevel(6), 6);
  assert.equal(R.bandLevel(6.5), 6);
  assert.equal(R.bandLevel(7.5), 7);
  assert.equal(R.bandLevel(4.5), 4);
  assert.equal(R.bandLevel(3.5), 3);
  assert.equal(R.bandLevel(1), 3);
  assert.equal(R.bandLevel(9), 9);
  assert.deepEqual(R.bandLevelKeys(6.5), { title: "ielts.result.level.6.title", text: "ielts.result.level.6.text" });
});

test("isValidBand: half steps from 1 to 9 only", () => {
  for (const b of [1, 4.5, 6, 6.5, 9]) assert.equal(R.isValidBand(b), true, String(b));
  for (const b of [0, 0.5, 6.25, 9.5, -1, NaN, null, undefined, "6"]) assert.equal(R.isValidBand(b), false, String(b));
});

test("goalProgress: gap in half bands, reached at or above the goal, null without data", () => {
  assert.deepEqual(R.goalProgress(6, 6.5), { target: 6.5, reached: false, gap: 0.5 });
  assert.deepEqual(R.goalProgress(4.5, 6.5), { target: 6.5, reached: false, gap: 2 });
  assert.deepEqual(R.goalProgress(7, 6.5), { target: 6.5, reached: true, gap: 0 });
  assert.deepEqual(R.goalProgress(6.5, 6.5), { target: 6.5, reached: true, gap: 0 });
  assert.equal(R.goalProgress(null, 6.5), null);
  assert.equal(R.goalProgress(6, null), null);
  assert.equal(R.goalProgress(6, undefined), null);
  assert.equal(R.goalProgress(6, 0), null);
  assert.equal(R.goalProgress(6, 6.3), null); // not a real target
});

test("criterion sentences by tier: 7+ high, 5.5–6.5 mid, 5 and below low", () => {
  assert.equal(R.criterionTier(7), "high");
  assert.equal(R.criterionTier(6.5), "mid");
  assert.equal(R.criterionTier(5.5), "mid");
  assert.equal(R.criterionTier(5), "low");
  assert.equal(R.criterionSentenceKey("lexical_resource", 8), "ielts.result.crit.lexical_resource.high");
  assert.equal(R.criterionSentenceKey("pronunciation", 4.5), "ielts.result.crit.pronunciation.low");
});

test("weakestCriterion: lowest band; ties prefer an example, then grammar > vocabulary > fluency > pronunciation", () => {
  assert.equal(R.weakestCriterion({ fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 5.5, pronunciation: 6.5 }), "grammatical_range_accuracy");
  assert.equal(R.weakestCriterion({ fluency_coherence: 5, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 5 }), "fluency_coherence");
  assert.equal(R.weakestCriterion({ fluency_coherence: 5, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 5 }, (id) => id === "pronunciation"), "pronunciation");
  assert.equal(R.weakestCriterion({ fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 6 }), "grammatical_range_accuracy");
  assert.equal(R.weakestCriterion({ pronunciation: 6 }), "pronunciation");
  assert.equal(R.weakestCriterion({}), null);
  assert.equal(R.weakestCriterion({ fluency_coherence: null, pronunciation: 0 }), null); // 0 = not assessed
  assert.equal(R.weakestCriterion({ fluency_coherence: 8, lexical_resource: 8.5, grammatical_range_accuracy: 8, pronunciation: 9 }), null);
  assert.equal(R.weakestCriterion({ fluency_coherence: 8, lexical_resource: 7.5, grammatical_range_accuracy: 8, pronunciation: 9 }), "lexical_resource");
});

test("bestExample: high confidence and global impact first, then the shortest quote; skips empty or unchanged fixes", () => {
  const answers = [
    { question: "Q1", rubric: rubric({ gra: 5, issues: { gra: [issue("he go to school every day by bus", "he goes to school every day by bus"), issue("I am agree", "I agree", { confidence: "low" })] } }) },
    { question: "Q2", rubric: rubric({ gra: 5, issues: { gra: [issue("she like it", "she likes it"), issue("x", ""), issue("same", "same")] } }) },
  ];
  assert.deepEqual(R.bestExample(answers, "grammatical_range_accuracy"), { quote: "she like it", correction: "she likes it", explanation: "why", question: "Q2" });
  const global = [{ question: "Q", rubric: rubric({ gra: 5, issues: { gra: [issue("a b", "a c"), issue("long quote here", "long fix here", { impact: "global" })] } }) }];
  assert.equal(R.bestExample(global, "grammatical_range_accuracy").quote, "long quote here");
  assert.equal(R.bestExample(answers, "lexical_resource"), null);
  assert.equal(R.bestExample(answers, "pronunciation"), null);
  assert.equal(R.bestExample([{ rubric: null }], "fluency_coherence"), null);
});

test("hardestWord and graderAdvice", () => {
  const answers = [
    { rubric: rubric({ pron: 6, words: ["technology", "student"], gra: 6, advice: { gra: "Check -s." } }) },
    { rubric: rubric({ pron: 6, words: ["student"], gra: 5, advice: { gra: "Add a because clause." } }) },
  ];
  assert.equal(R.hardestWord(answers), "student");
  assert.equal(R.hardestWord([{ rubric: rubric({ pron: 6 }) }]), null);
  assert.equal(R.graderAdvice(answers, "grammatical_range_accuracy"), "Add a because clause."); // from the lowest band
  assert.equal(R.graderAdvice(answers, "fluency_coherence"), null);
});

test("nextSteps: weakest first with an example from the answer, a second only below 7 with an example", () => {
  const answers = [
    {
      question: "Do you work or are you a student?",
      rubric: rubric({
        fc: 6,
        lr: 6,
        gra: 5.5,
        pron: 6.5,
        issues: { gra: [issue("my brother like games", "my brother likes games")], lr: [issue("learn many knowledge", "gain a lot of knowledge")] },
        advice: { gra: "Add one because clause." },
      }),
    },
  ];
  const bands = { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 5.5, pronunciation: 6.5 };
  const steps = R.nextSteps(answers, bands);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].criterion, "grammatical_range_accuracy");
  assert.equal(steps[0].tip, "ielts.result.tip.grammatical_range_accuracy");
  assert.equal(steps[0].example.correction, "my brother likes games");
  assert.equal(steps[0].example.question, "Do you work or are you a student?");
  assert.equal(steps[0].advice, "Add one because clause.");
  assert.equal(steps[0].band, 5.5);
  assert.equal(steps[1].criterion, "lexical_resource"); // tie with FC: LR has the example
  // A high band: the second weakest at 7+ is not added.
  const high = R.nextSteps(answers, { fluency_coherence: 7.5, lexical_resource: 7.5, grammatical_range_accuracy: 7, pronunciation: 8 });
  assert.deepEqual(high.map((s) => s.criterion), ["grammatical_range_accuracy"]);
  // Pronunciation weakest: a word to practise, no example.
  const pron = R.nextSteps([{ rubric: rubric({ fc: 6, lr: 6, gra: 6, pron: 5, words: ["thought"] }) }], { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 5 });
  assert.equal(pron[0].criterion, "pronunciation");
  assert.equal(pron[0].word, "thought");
  assert.equal(pron[0].example, null);
  assert.equal(pron.length, 1); // no example for the second
  // No bands, or all strong: nothing.
  assert.deepEqual(R.nextSteps([], {}), []);
  assert.deepEqual(R.nextSteps(answers, { fluency_coherence: 8.5, lexical_resource: 8, grammatical_range_accuracy: 8, pronunciation: 9 }), []);
});

test("shownBand / answerBand: no band from fewer than 3 criteria, provisional with 3", () => {
  const four = M.summarizeBands([{ part: "part1", bands: { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 5.5, pronunciation: 6.5 } }]);
  assert.deepEqual(R.shownBand(four), { band: 6, provisional: false, missing: [], criteria: 4 });
  const three = M.summarizeBands([{ part: "part1", bands: { fluency_coherence: 6, lexical_resource: 6.5, grammatical_range_accuracy: 6 } }]);
  assert.equal(R.shownBand(three).band, 6); // (6 + 6.5 + 6) / 3 = 6.17 -> 6
  assert.equal(R.shownBand(three).provisional, true);
  assert.deepEqual(R.shownBand(three).missing, ["pronunciation"]);
  const pronOnly = M.summarizeBands([{ part: "part1", bands: { pronunciation: 5.5 } }]);
  assert.equal(pronOnly.band, 5.5); // the raw summary would show it...
  assert.equal(R.shownBand(pronOnly).band, null); // ...but it is not a band
  assert.equal(R.shownBand(M.summarizeBands([])).band, null);
  assert.equal(R.answerBand({ pronunciation: 6 }), null);
  assert.equal(R.answerBand({ fluency_coherence: 7.5, lexical_resource: 7.5, grammatical_range_accuracy: 7, pronunciation: 8 }), 7.5);
  assert.equal(R.answerBand({ fluency_coherence: 4.5, lexical_resource: 4.5, grammatical_range_accuracy: 4, pronunciation: 5 }), 4.5);
});

test("IELTS rounding of the report: .25 up to .5, .75 up to the next band", () => {
  // Criterion means 6.25 / 6.75 round up; the overall is the mean of the rounded criteria.
  const s = M.summarizeBands([
    { part: "part1", bands: { fluency_coherence: 6, lexical_resource: 6.5, grammatical_range_accuracy: 6.5, pronunciation: 7 } },
    { part: "part1", bands: { fluency_coherence: 6.5, lexical_resource: 7, grammatical_range_accuracy: 6, pronunciation: 6.5 } },
  ]);
  assert.equal(s.criteria.fluency_coherence.band, 6.5); // 6.25
  assert.equal(s.criteria.lexical_resource.band, 7); // 6.75
  assert.equal(s.criteria.grammatical_range_accuracy.band, 6.5); // 6.25
  assert.equal(s.criteria.pronunciation.band, 7); // 6.75
  assert.equal(R.shownBand(s).band, 7); // (6.5 + 7 + 6.5 + 7) / 4 = 6.75 -> 7
});

test("practiceBand: the server band, but not from fewer than 3 criteria", () => {
  assert.equal(R.practiceBand(rubric({ fc: 6, lr: 6, gra: 5.5, pron: 6.5 })).band, 6);
  assert.equal(R.practiceBand(rubric({ fc: 6, lr: 6, gra: 5.5, pron: 6.5 })).provisional, false);
  const three = R.practiceBand(rubric({ fc: 6, lr: 6, gra: 6 }));
  assert.equal(three.band, 6);
  assert.equal(three.provisional, true);
  assert.equal(R.practiceBand(rubric({ pron: 6 })).band, null); // AI failed: Pronunciation only
  assert.equal(R.practiceBand(rubric({ fc: 6, lr: 6, gra: 6, pron: 6, overall: 0 })).band, null); // 0 = nothing assessed
  assert.equal(R.practiceBand(null).band, null);
  assert.equal(R.practiceBand(undefined).band, null);
});

test("answerStatus: every state of a mock-test answer", () => {
  const four = rubric({ fc: 6, lr: 6, gra: 6, pron: 6 });
  assert.equal(R.answerStatus(undefined), "notAnswered");
  assert.equal(R.answerStatus({ status: "skipped" }), "skipped");
  assert.equal(R.answerStatus({ status: "sent", pieces: [{ seconds: 0, state: "sending" }] }), "sending");
  assert.equal(R.answerStatus(sent(attempt(null, { gradingStatus: "pending" }))), "grading");
  assert.equal(R.answerStatus({ status: "sent", pieces: [{ seconds: 0, state: "done", attempt: attempt(null, { gradingStatus: "pending" }), at: Date.now(), stale: true }] }), "stale");
  assert.equal(R.answerStatus({ status: "sent", pieces: [{ seconds: 0, state: "failed", error: "limit", quota: true }] }), "quota");
  assert.equal(R.answerStatus({ status: "sent", pieces: [{ seconds: 0, state: "failed", error: "network" }] }), "failed");
  assert.equal(R.answerStatus(sent(attempt(rubric({ pron: 5 }), { recognizedText: "" }))), "empty");
  assert.equal(R.answerStatus(sent(attempt(rubric({ pron: 6 }), { gradingStatus: "failed" }))), "partial");
  assert.equal(R.answerStatus(sent(attempt(rubric({}), { gradingStatus: "failed" }))), "failed");
  assert.equal(R.answerStatus(sent(attempt(four))), "graded");
  // Part 2 in pieces: one graded, one still grading = still grading.
  assert.equal(R.answerStatus(sent(attempt(four), attempt(null, { gradingStatus: "pending" }))), "grading");
});

test("gradedAnswers: the graded pieces' rubrics with their question", () => {
  const four = rubric({ fc: 6, lr: 6, gra: 6, pron: 6 });
  const list = R.gradedAnswers([
    { answer: sent(attempt(four), attempt(null, { gradingStatus: "pending" })), question: "Q2" },
    { answer: { status: "skipped" }, question: "Q3" },
    { answer: undefined, question: "Q4" },
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].question, "Q2");
});
