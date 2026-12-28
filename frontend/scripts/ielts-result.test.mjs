// IELTS result helpers (lib/ielts-result.ts): band meaning, goal, weakest criterion, next steps,
// which band may be shown, answer status. Rubrics are in the backend shape
// (backend/internal/rubric/examples/sample-evaluation.json). Run: npm run test:ielts-result
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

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
const LLM = ["fluency_coherence", "lexical_resource", "grammatical_range_accuracy"];
// The grader declined FC/LR/GRA (backend not_assessed reasons); pron = a Pronunciation band or none.
const declined = (reason, { pron, ids = LLM, scored = {} } = {}) => {
  const r = rubric({ pron, ...scored });
  r.not_assessed = ids.map((id) => ({ id, reason: Array.isArray(reason) ? reason[ids.indexOf(id)] : reason }));
  if (pron == null) r.not_assessed.push({ id: "pronunciation", reason: "insufficient_speech" });
  return r;
};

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
  // Sent and graded with no band at all is not "Not sent": it is unscored (with a reason).
  assert.equal(R.answerStatus(sent(attempt(rubric({}), { gradingStatus: "failed" }))), "unscored");
  assert.equal(R.answerStatus(sent(attempt(declined("insufficient_speech")))), "unscored");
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
  assert.equal(list[0].text, "I go to school by bus."); // for the "You said" check
});

test("unscoredReason: the grader's not_assessed reason, mixed reasons by priority", () => {
  assert.equal(R.unscoredReason(rubric({ fc: 6, lr: 6, gra: 6, pron: 6 })), null);
  assert.equal(R.unscoredReason(declined("insufficient_speech")), "short");
  assert.equal(R.unscoredReason(declined("off_topic", { pron: 6 })), "offTopic");
  assert.equal(R.unscoredReason(declined("memorised_response", { pron: 6.5 })), "memorised");
  assert.equal(R.unscoredReason(declined("grader_unavailable", { pron: 6 })), "unavailable");
  assert.equal(R.unscoredReason(declined(["invalid_band", "not_returned", "grader_unavailable"])), "unavailable");
  // Mixed: what the learner can act on first (say more > answer the question > own words > AI down).
  assert.equal(R.unscoredReason(declined(["memorised_response", "off_topic", "insufficient_speech"])), "short");
  assert.equal(R.unscoredReason(declined(["memorised_response", "off_topic", "memorised_response"])), "offTopic");
  assert.equal(R.unscoredReason(declined(["grader_unavailable", "memorised_response", "grader_unavailable"])), "memorised");
  // Some AI scores: the reason of the missing ones; none given = null (a plain "not enough").
  assert.equal(R.unscoredReason(declined("off_topic", { ids: ["lexical_resource", "grammatical_range_accuracy"], scored: { fc: 5 } })), "offTopic");
  assert.equal(R.unscoredReason(rubric({ fc: 5, pron: 6 })), null);
  // No band and no reason (no rubric, an old result): the AI failed.
  assert.equal(R.unscoredReason(rubric({ pron: 6 })), "unavailable");
  assert.equal(R.unscoredReason(null), "unavailable");
  // A reason for Pronunciation alone does not count.
  assert.equal(R.unscoredReason({ ...rubric({ fc: 6, lr: 6, gra: 6 }), not_assessed: [{ id: "pronunciation", reason: "insufficient_speech" }] }), null);
});

test("practiceState: the practice result states, from rubric.not_assessed (not only 'no AI band')", () => {
  const st = (r, over = {}) => R.practiceState(attempt(r, over));
  assert.equal(st(rubric({ fc: 6, lr: 6, gra: 5.5, pron: 6.5 })), "band");
  assert.equal(st(rubric({ fc: 6, lr: 6, gra: 6 })), "band"); // provisional, still a band
  assert.equal(st(null, { recognizedText: "" }), "empty");
  assert.equal(st(null, { recognizedText: null }), "empty");
  assert.equal(st(rubric({ pron: 6 }), { gradingStatus: "pending" }), "pending");
  // Too short (fewer than 10 words: Pronunciation is not assessed either).
  assert.equal(st(declined("insufficient_speech"), { recognizedText: "Yes, I am a student." }), "short");
  assert.equal(st(declined("off_topic", { pron: 6 })), "offTopic");
  assert.equal(st(declined("memorised_response", { pron: 7 })), "memorised");
  assert.equal(st(declined("grader_unavailable", { pron: 6 }), { gradingStatus: "failed" }), "unavailable");
  assert.equal(st(declined("grader_unavailable"), { gradingStatus: "failed" }), "unavailable");
  assert.equal(st(rubric({ fc: 5, pron: 6 })), "few");
});

test("pronunciationAssessed: only with an assessed Pronunciation band", () => {
  assert.equal(R.pronunciationAssessed(rubric({ pron: 6 })), true);
  assert.equal(R.pronunciationAssessed(declined("insufficient_speech")), false);
  assert.equal(R.pronunciationAssessed({ ...rubric({}), pronunciation: { id: "pronunciation", assessed: false, coverage: "0/6", items: [], reason: "insufficient_speech" } }), false);
  assert.equal(R.pronunciationAssessed(null), false);
});

test("answerUnscoredReason / noScoreReason: why a sent answer has no band; 'failed' only when nothing was sent", () => {
  assert.equal(R.answerUnscoredReason(sent(attempt(declined("off_topic")))), "offTopic");
  assert.equal(R.answerUnscoredReason(sent(attempt(declined("memorised_response", { pron: 6 })))), "memorised");
  assert.equal(R.answerUnscoredReason(sent(attempt(rubric({ fc: 6, lr: 6, gra: 6, pron: 6 })))), null);
  // Part 2 pieces: the first reason by priority; a piece with no words is left out.
  assert.equal(R.answerUnscoredReason(sent(attempt(declined("grader_unavailable")), attempt(declined("insufficient_speech")))), "short");
  assert.equal(R.answerUnscoredReason(sent(attempt(declined("off_topic")), attempt(declined("insufficient_speech"), { recognizedText: "" }))), "offTopic");
  assert.equal(R.noScoreReason(sent(attempt(declined("insufficient_speech")))), "short");
  assert.equal(R.noScoreReason(sent(attempt(declined("grader_unavailable", { pron: 6 })))), "unavailable"); // partial
  assert.equal(R.noScoreReason(sent(attempt(rubric({ fc: 6, lr: 6, gra: 6, pron: 6 })))), null);
  assert.equal(R.noScoreReason(sent(attempt(null, { recognizedText: "" }))), "empty");
  assert.equal(R.noScoreReason({ status: "sent", pieces: [{ seconds: 0, state: "failed", error: "network" }] }), "failed");
  assert.equal(R.noScoreReason({ status: "sent", pieces: [{ seconds: 0, state: "failed", error: "limit", quota: true }] }), "quota");
  assert.equal(R.noScoreReason({ status: "skipped" }), null);
});

test("sharedNoScoreReason: answered count and the reason every answered question shares", () => {
  const short = sent(attempt(declined("insufficient_speech")));
  const off = sent(attempt(declined("off_topic", { pron: 6 })));
  assert.deepEqual(R.sharedNoScoreReason([short, short, { status: "skipped" }, undefined]), { answered: 2, reason: "short" });
  assert.deepEqual(R.sharedNoScoreReason([short, off]), { answered: 2, reason: null }); // mixed
  assert.deepEqual(R.sharedNoScoreReason([short, sent(attempt(rubric({ fc: 6, lr: 6, gra: 6, pron: 6 })))]), { answered: 2, reason: null });
  assert.deepEqual(R.sharedNoScoreReason([{ status: "skipped" }, undefined]), { answered: 0, reason: null });
});

test("bestExample: a 'You said' quote must appear in that answer's transcript (normalised)", () => {
  const r = rubric({ gra: 5, issues: { gra: [issue("he go to school", "he goes to school"), issue("My brother LIKE games…", "My brother likes games", { confidence: "low" })] } });
  // The high-confidence quote is not what the learner said (a paraphrase): skipped.
  const ex = R.bestExample([{ rubric: r, text: "Well, my brother like games, and I like them too." }], "grammatical_range_accuracy");
  assert.equal(ex.correction, "My brother likes games");
  assert.equal(R.bestExample([{ rubric: r, text: "I like football." }], "grammatical_range_accuracy"), null);
  // Without a transcript nothing is filtered.
  assert.equal(R.bestExample([{ rubric: r }], "grammatical_range_accuracy").quote, "he go to school");
  // The quote of one answer is checked against that answer only.
  const two = [
    { rubric: rubric({ gra: 5, issues: { gra: [issue("she like it", "she likes it")] } }), text: "I like it." },
    { rubric: rubric({ gra: 5, issues: { gra: [issue("I am agree with", "I agree with")] } }), text: "I am agree with you." },
  ];
  assert.equal(R.bestExample(two, "grammatical_range_accuracy").quote, "I am agree with");
  assert.equal(R.quoteInText("it’s very good", "Yes, it's VERY good!"), true);
  assert.equal(R.quoteInText("good", "goodness"), false); // whole words only
  assert.equal(R.quoteInText("", "anything"), false);
  // the same accented words in decomposed (NFD) vs composed (NFC) form still match
  assert.equal(R.quoteInText("I live in Hà Nội".normalize("NFD"), "I live in Hà Nội now".normalize("NFC")), true);
  // nextSteps uses it too: no example from a quote that is not in the answer.
  const steps = R.nextSteps([{ rubric: rubric({ fc: 6, lr: 6, gra: 5, pron: 6, issues: { gra: [issue("he go", "he goes")] } }), text: "They go home." }], { fluency_coherence: 6, lexical_resource: 6, grammatical_range_accuracy: 5, pronunciation: 6 });
  assert.equal(steps[0].criterion, "grammatical_range_accuracy");
  assert.equal(steps[0].example, null);
});

test("criterionUnscoredReason: each AI criterion's own reason", () => {
  const r = declined(["memorised_response", "off_topic", "grader_unavailable"], { pron: 6 });
  assert.equal(R.criterionUnscoredReason(r, "fluency_coherence"), "memorised");
  assert.equal(R.criterionUnscoredReason(r, "lexical_resource"), "offTopic");
  assert.equal(R.criterionUnscoredReason(r, "grammatical_range_accuracy"), "unavailable");
  assert.equal(R.criterionUnscoredReason(r, "pronunciation"), null);
  assert.equal(R.criterionUnscoredReason(rubric({ fc: 6 }), "fluency_coherence"), null);
  assert.equal(R.criterionUnscoredReason(rubric({ fc: 6 }), "lexical_resource"), null); // no reason given
});

// SUB-001 x IELTS results (integration review I1). The fixtures are the REAL rubric JSON the Go
// backend stores for an answer graded over the plan's ielts_grading limit (reason plan_limit)
// and when the usage store failed (usage_unavailable): PronunciationService.SubmitAttempt with
// SpeakingTask.GradingLocked (backend/internal/handler/pronunciation_handler.go reserveGrading,
// service/pronunciation_service.go lockCriteria, speaking_grader.go Reason*), dumped from a Go test.
// Shape: criteria [], Pronunciation band 7, overall.band 7 from Pronunciation alone (missing the
// three AI criteria), not_assessed = the three AI criteria with the one reason.
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const LOCKED = fixture("rubric-locked-plan-limit.json");
const USAGE = fixture("rubric-locked-usage-unavailable.json");

test("fixtures: the Go shape of a locked answer", () => {
  for (const [r, reason] of [[LOCKED, "plan_limit"], [USAGE, "usage_unavailable"]]) {
    assert.deepEqual(r.criteria, []);
    assert.deepEqual(r.not_assessed, LLM.map((id) => ({ id, reason })));
    assert.equal(r.pronunciation.assessed, true);
    assert.equal(r.overall.band, r.pronunciation.band); // a Pronunciation-only overall band
  }
});

test("plan_limit is 'locked', not 'the AI could not score'; usage_unavailable is 'retry'", () => {
  assert.equal(R.unscoredReason(LOCKED), "locked");
  assert.equal(R.unscoredReason(USAGE), "retry");
  for (const id of LLM) {
    assert.equal(R.criterionUnscoredReason(LOCKED, id), "locked");
    assert.equal(R.criterionUnscoredReason(USAGE, id), "retry");
  }
  assert.equal(R.criterionUnscoredReason(LOCKED, "pronunciation"), null);
  // No band from Pronunciation alone (even though overall.band is 7 in the stored JSON).
  assert.equal(R.practiceBand(LOCKED).band, null);
  assert.equal(R.pronunciationAssessed(LOCKED), true);
});

test("practiceState: a locked practice answer says 'locked' (upgrade), a usage failure 'retry'", () => {
  assert.equal(R.practiceState(attempt(LOCKED)), "locked");
  assert.equal(R.practiceState(attempt(USAGE)), "retry");
  // Nothing heard wins over everything.
  assert.equal(R.practiceState(attempt(LOCKED, { recognizedText: "" })), "empty");
});

test("'locked' wins over 'unavailable' (and every other reason) across pieces and answers", () => {
  assert.equal(R.firstReason(["unavailable", "locked"]), "locked");
  assert.equal(R.firstReason(["retry", "locked", "short"]), "locked");
  assert.equal(R.firstReason(["unavailable", "retry"]), "retry");
  // A Part 2 talk: one piece locked, one where the AI failed -> locked.
  const failed = declined("grader_unavailable", { pron: 6 });
  const talk = sent(attempt(failed), attempt(LOCKED));
  assert.equal(R.answerUnscoredReason(talk), "locked");
  assert.equal(R.answerStatus(talk), "partial"); // Pronunciation only
  assert.equal(R.noScoreReason(talk), "locked");
  // Mixed with a criterion-level mix in one rubric: plan_limit beside grader_unavailable.
  const mixed = declined(["plan_limit", "grader_unavailable", "plan_limit"], { pron: 6 });
  assert.equal(R.unscoredReason(mixed), "locked");
});

test("summaries: every answer locked -> the shared reason is 'locked' (live summary, band summary, mock report)", () => {
  const answers = [sent(attempt(LOCKED)), sent(attempt(structuredClone(LOCKED)))];
  assert.deepEqual(R.sharedNoScoreReason(answers), { answered: 2, reason: "locked" });
  assert.equal(R.lockedAnswers(answers), 2);
  assert.equal(R.lockedAnswers([sent(attempt(USAGE)), sent(attempt(rubric({ fc: 6, lr: 6, gra: 6, pron: 6 })))]), 0);
  assert.equal(R.lockedAnswers([undefined, { status: "skipped", pieces: [] }, sent(attempt(LOCKED))]), 1);
  // A still-grading piece is not counted (its rubric is not final).
  assert.equal(R.lockedAnswers([sent(attempt(LOCKED, { gradingStatus: "pending" }))]), 0);
  // usage_unavailable everywhere: 'retry'.
  assert.deepEqual(R.sharedNoScoreReason([sent(attempt(USAGE))]), { answered: 1, reason: "retry" });
});

// Round 3 (C2): the speech details header says the SAME reason as the summary.
test("graderLineKey: locked / try again / declined / real AI failure / graded / shadowing", () => {
  assert.equal(R.graderLineKey(declined("plan_limit", { pron: 6 })), "ielts.result.q.unscored.locked");
  assert.equal(R.graderLineKey(declined("usage_unavailable", { pron: 6 })), "ielts.result.q.unscored.retry");
  assert.equal(R.graderLineKey(declined("insufficient_speech")), "ielts.result.q.unscored.short");
  assert.equal(R.graderLineKey(declined("grader_unavailable", { pron: 6 })), "rubric.notGraded");
  assert.equal(R.graderLineKey(rubric({ pron: 6 })), "rubric.notGraded"); // no AI band, no reason: the AI failed
  assert.equal(R.graderLineKey(rubric({ fc: 6, lr: 6, gra: 6, pron: 6 })), "rubric.gradedBy");
  assert.equal(R.graderLineKey({ ...rubric({ pron: 6 }), task_type: "shadowing" }), "rubric.gradedByCode");
  // Every key exists in both languages.
  for (const lang of ["en", "vi"]) {
    const all = ["rubric", "ieltsResult"].map((f) => readFileSync(new URL(`../lib/i18n/messages/${lang}/${f}.ts`, import.meta.url), "utf8")).join("\n");
    for (const k of ["ielts.result.q.unscored.locked", "ielts.result.q.unscored.retry", "ielts.result.q.unscored.short", "ielts.result.q.unscored.offTopic", "ielts.result.q.unscored.memorised", "rubric.notGraded", "rubric.gradedBy", "rubric.gradedByCode"]) {
      assert.ok(all.includes(`"${k}":`), `${lang} ${k}`);
    }
  }
  const panel = readFileSync(new URL("../components/rubric-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /graderLineKey\(rubric\)/);
});

test("noBandIcon: a lock for locked (plan or daily AI limit) answers, like the practice result", () => {
  assert.equal(R.noBandIcon("locked"), "lock");
  assert.equal(R.noBandIcon("quota"), "lock");
  assert.equal(R.noBandIcon("unavailable"), "loadFailed");
  assert.equal(R.noBandIcon(null), "loadFailed");
  for (const f of ["../components/mock-test/report.tsx", "../components/live-practice.tsx"]) {
    assert.match(readFileSync(new URL(f, import.meta.url), "utf8"), /icon: noBandIcon\(/);
  }
});
