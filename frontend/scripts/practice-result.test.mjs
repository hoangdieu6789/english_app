// Practice result helpers (lib/practice-result.ts). Run: npm run test:practice-result
// Attempts are built in the real backend shape (backend/internal/service/azure_pronunciation_scorer.go):
// each word carries its own phonemes, and phonemeScores is every word's phonemes appended in order,
// missed (omission) and extra (insertion) words included with 0 scores.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BAD_SOUND, distinctSounds, errorKind, escapeAction, goodButSlow, isFunctionWord, nextStep, notSaid, nothingHeard, resultBand, saidSounds, soundsWeakestFirst, wordStatus, WEAK_SOUND } from "../lib/practice-result.ts";

const p = (phoneme, score) => ({ phoneme, score });
const w = (word, accuracyScore, errorType = "none", phonemes) => ({
  word,
  accuracyScore,
  errorType,
  ...(phonemes ? { phonemes } : {}),
});
/** The backend's flat list: every word's phonemes, word after word (missed and extra words too). */
const flat = (words) => words.flatMap((x) => x.phonemes ?? []);
const attempt = (wordScores, over = {}) => ({
  overallScore: 80,
  fluencyScore: 80,
  recognizedText: "I think so",
  wordScores,
  phonemeScores: flat(wordScores),
  ...over,
});
const fine = () => [w("i", 95, "none", [p("ay", 95)]), w("think", 90, "none", [p("th", 90), p("ih", 92), p("ng", 91), p("k", 93)]), w("so", 92, "none", [p("s", 92), p("ow", 94)])];

// The reviewer's case: "big brown bear", "brown" skipped, recognized "big bear".
const bigBrownBear = () => [
  w("big", 96, "none", [p("b", 96), p("ih", 95), p("g", 97)]),
  w("brown", 0, "omission", [p("b", 0), p("r", 0), p("aw", 0), p("n", 0)]),
  w("bear", 93, "none", [p("b", 93), p("eh", 94), p("r", 92)]),
];

test("band: 85+ great, 70-84 good, below 70 keep going", () => {
  const words = [w("hi", 80)];
  assert.equal(resultBand(92, "hi", words), "great");
  assert.equal(resultBand(85, "hi", words), "great");
  assert.equal(resultBand(84.9, "hi", words), "good");
  assert.equal(resultBand(70, "hi", words), "good");
  assert.equal(resultBand(69, "hi", words), "keep");
  assert.equal(resultBand(5, "hi", words), "keep");
});

test("band: nothing heard is 'unclear', whatever the score", () => {
  assert.equal(resultBand(90, null, [w("hi", 90)]), "unclear");
  assert.equal(resultBand(90, "  ", [w("hi", 90)]), "unclear");
  assert.equal(resultBand(0, "hi", [w("hi", 0, "omission"), w("there", 0, "omission")]), "unclear");
  assert.equal(resultBand(40, "hi", [w("hi", 40), w("there", 0, "omission")]), "keep");
  // an extra word does not count as hearing the sentence
  assert.equal(nothingHeard("um", [w("um", 50, "insertion"), w("hi", 0, "omission")]), true);
});

test("good band names fluency only when fluency is in the red", () => {
  assert.equal(goodButSlow("good", 69), true);
  assert.equal(goodButSlow("good", 70), false);
  assert.equal(goodButSlow("great", 40), false);
  assert.equal(goodButSlow("keep", 40), false);
});

test("word status: same bands as the colours; a missed word needs work", () => {
  assert.equal(wordStatus(w("a", 85)), "good");
  assert.equal(wordStatus(w("a", 84)), "fair");
  assert.equal(wordStatus(w("a", 70)), "fair");
  assert.equal(wordStatus(w("a", 69)), "needsWork");
  assert.equal(wordStatus(w("a", 95, "omission")), "needsWork");
});

test("sounds: weakest first, ties keep sentence order, input untouched", () => {
  const list = [p("ay", 92), p("th", 41), p("r", 66), p("dh", 41)];
  assert.deepEqual(
    soundsWeakestFirst(list).map((x) => x.phoneme),
    ["th", "dh", "r", "ay"],
  );
  assert.deepEqual(
    list.map((x) => x.phoneme),
    ["ay", "th", "r", "dh"],
  );
  assert.deepEqual(soundsWeakestFirst([]), []);
});

test("said sounds: per word, missed and extra words left out", () => {
  const words = [...bigBrownBear(), w("uh", 40, "insertion", [p("ah", 0)])];
  const said = saidSounds(words, flat(words));
  assert.equal(said.length, 6);
  assert.ok(said.every((s) => s.word === "big" || s.word === "bear"));
  assert.ok(said.every((s) => s.score > 0));
});

test("said sounds: old attempts without word phonemes use the flat list, without the 0s of a missed word", () => {
  const words = [w("big", 96), w("brown", 0, "omission"), w("bear", 93)];
  const said = saidSounds(words, [p("b", 96), p("g", 60), p("b", 0), p("r", 0), p("b", 93)]);
  assert.deepEqual(said, [
    { phoneme: "b", score: 96, word: null },
    { phoneme: "g", score: 60, word: null },
    { phoneme: "b", score: 93, word: null },
  ]);
  // no missed word: a real 0 is kept
  assert.equal(saidSounds([w("big", 50)], [p("b", 0)]).length, 1);
});

test("distinct sounds: one row per sound, lowest score with its word, weakest first", () => {
  const words = [
    w("this", 80, "none", [p("dh", 60), p("ih", 90), p("s", 88)]),
    w("think", 48, "mispronunciation", [p("th", 30), p("ih", 85), p("ng", 80), p("k", 90)]),
    w("both", 70, "none", [p("b", 95), p("ow", 92), p("th", 55)]),
    w("these", 0, "omission", [p("dh", 0), p("iy", 0), p("z", 0)]),
  ];
  const rows = distinctSounds(words, flat(words));
  assert.deepEqual(
    rows.map((r) => [r.phoneme, r.score, r.word]),
    [
      ["th", 30, "think"],
      ["dh", 60, "this"],
      ["ng", 80, "think"],
      ["ih", 85, "think"],
      ["s", 88, "this"],
      ["k", 90, "think"],
      ["ow", 92, "both"],
      ["b", 95, "both"],
    ],
  );
  // no sound of the skipped word ("iy", "z") and no repeats
  assert.equal(new Set(rows.map((r) => r.phoneme)).size, rows.length);
});

test("distinct sounds: a tie keeps the first word in the sentence", () => {
  const words = [w("big", 60, "none", [p("b", 60)]), w("bear", 60, "none", [p("b", 60)])];
  assert.deepEqual(distinctSounds(words, flat(words)), [{ phoneme: "b", score: 60, word: "big" }]);
});

test("next step: reviewer case big/brown(missed)/bear -> the missed word, not /b/ in 'bear'", () => {
  assert.deepEqual(nextStep(attempt(bigBrownBear(), { recognizedText: "big bear" })), { kind: "missed", word: "brown" });
});

test("next step: a missed word comes before a weak sound", () => {
  const words = [w("think", 48, "mispronunciation", [p("th", 30), p("ih", 85)]), w("so", 0, "omission", [p("s", 0), p("ow", 0)])];
  assert.deepEqual(nextStep(attempt(words)), { kind: "missed", word: "so" });
});

test("next step: the weakest weak sound, in the word where it was weakest", () => {
  const words = [w("this", 80, "none", [p("dh", 60)]), w("think", 48, "mispronunciation", [p("th", 30)]), w("both", 70, "none", [p("th", 55)])];
  assert.deepEqual(nextStep(attempt(words)), {
    kind: "sound",
    phoneme: "th",
    word: "think",
  });
});

test("next step: an extra word's 0 sounds are never the weak sound", () => {
  const words = [...fine(), w("um", 30, "insertion", [p("ah", 0), p("m", 0)])];
  assert.deepEqual(nextStep(attempt(words)), { kind: "nextSentence" });
});

test("next step: old attempt (flat list only) -> weak sound without a word", () => {
  assert.deepEqual(
    nextStep(
      attempt([w("i", 95), w("run", 72)], {
        phonemeScores: [p("ay", 95), p("r", 50)],
      }),
    ),
    { kind: "sound", phoneme: "r", word: null },
  );
});

test("next step: no weak sound -> the weakest word said wrongly", () => {
  const words = [w("i", 90, "none", [p("ay", 90)]), w("think", 65, "none", [p("th", WEAK_SOUND)]), w("so", 55, "none", [p("s", 75)])];
  assert.deepEqual(nextStep(attempt(words)), { kind: "word", word: "so" });
});

test("next step: everything clear but slow -> fluency; all good -> next sentence", () => {
  assert.deepEqual(nextStep(attempt(fine(), { fluencyScore: 55 })), {
    kind: "fluency",
  });
  assert.deepEqual(nextStep(attempt(fine())), { kind: "nextSentence" });
});

test("next step: none when nothing was heard", () => {
  assert.equal(nextStep(attempt(fine(), { recognizedText: null })), null);
});

test("next step (review): low score + a missed function word + a sound below 50 -> the sound first, the missed word too", () => {
  const words = [w("think", 40, "mispronunciation", [p("th", 30), p("ih", 85)]), w("to", 0, "omission", [p("t", 0), p("uw", 0)]), w("go", 70, "none", [p("g", 80), p("ow", 75)])];
  assert.deepEqual(nextStep(attempt(words, { overallScore: 55 })), { kind: "sound", phoneme: "th", word: "think", missed: "to" });
  // Any case or punctuation of the function word.
  const the = [w("The,", 0, "omission", [p("dh", 0)]), w("think", 40, "mispronunciation", [p("th", 30)])];
  assert.equal(nextStep(attempt(the, { overallScore: 50 })).kind, "sound");
  // Not low: the missed word first, as before.
  assert.deepEqual(nextStep(attempt(words, { overallScore: 75 })), { kind: "missed", word: "to" });
  // A content word missed: it comes first even with a low score.
  const brown = [w("think", 40, "mispronunciation", [p("th", 30)]), w("brown", 0, "omission", [p("b", 0)])];
  assert.deepEqual(nextStep(attempt(brown, { overallScore: 50 })), { kind: "missed", word: "brown" });
  // A function word AND a content word missed: still the missed word.
  const both = [...words, w("home", 0, "omission", [p("hh", 0)])];
  assert.deepEqual(nextStep(attempt(both, { overallScore: 50 })), { kind: "missed", word: "to" });
  // The weakest sound is weak but not below BAD_SOUND: the missed word first.
  const meh = [w("think", 60, "none", [p("th", BAD_SOUND)]), w("a", 0, "omission", [p("ah", 0)])];
  assert.deepEqual(nextStep(attempt(meh, { overallScore: 55 })), { kind: "missed", word: "a" });
  // The missed word's own 0 sounds are never the weak sound.
  const onlyMissed = [w("go", 90, "none", [p("g", 90)]), w("the", 0, "omission", [p("dh", 0)])];
  assert.deepEqual(nextStep(attempt(onlyMissed, { overallScore: 45 })), { kind: "missed", word: "the" });
  for (const fw of ["a", "an", "the", "to", "of", "in", "on", "at", "and", "is", "are"]) assert.ok(isFunctionWord(fw), fw);
  assert.ok(!isFunctionWord("think") && !isFunctionWord("as"));
});

test("errorType (review): read in lower case once (errorKind), so Azure's 'Omission' still counts as missed", () => {
  assert.equal(errorKind({ errorType: "Omission" }), "omission");
  assert.equal(errorKind({ errorType: "INSERTION" }), "insertion");
  assert.equal(errorKind({ errorType: "Monotone" }), "none", "unknown types are none");
  assert.equal(errorKind({ errorType: undefined }), "none");
  assert.equal(wordStatus({ accuracyScore: 95, errorType: "Omission" }), "needsWork");
  assert.ok(notSaid({ errorType: "Insertion" }));
  assert.ok(nothingHeard("x", [w("hi", 0, "Omission")]));
  assert.deepEqual(nextStep(attempt([...fine(), w("now", 0, "Omission", [p("n", 0)])])), { kind: "missed", word: "now" });
});

test("Escape on an open word detail (review): focus moves to the word only from the detail or <body>; a <dialog> keeps its Escape", () => {
  // The closest('dialog') guard: the sound guide dialog sits inside the detail (no portal); its
  // Escape must close only the dialog, or its opener unmounts and focus drops to <body>.
  assert.equal(escapeAction({ inDialog: true, inDetail: true, onBody: false }), "ignore");
  assert.equal(escapeAction({ inDialog: false, inDetail: true, onBody: false }), "closeAndFocus", "the How to say it button");
  assert.equal(escapeAction({ inDialog: false, inDetail: false, onBody: true }), "closeAndFocus", "focus on body");
  assert.equal(escapeAction({ inDialog: false, inDetail: false, onBody: false }), "close", "on another word button: focus stays there");
});
