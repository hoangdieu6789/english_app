// Practice result helpers (lib/practice-result.ts). Run: npm run test:practice-result
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextStep, nothingHeard, resultBand, soundsWeakestFirst, wordStatus, WEAK_SOUND } from "../lib/practice-result.ts";

const w = (word, accuracyScore, errorType = "none", phonemes) => ({ word, accuracyScore, errorType, ...(phonemes ? { phonemes } : {}) });
const p = (phoneme, score) => ({ phoneme, score });
const attempt = (over = {}) => ({
  overallScore: 80,
  fluencyScore: 80,
  recognizedText: "I think so",
  wordScores: [w("i", 95), w("think", 90), w("so", 92)],
  phonemeScores: [p("ay", 95), p("th", 90), p("s", 92)],
  ...over,
});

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

test("word status: same bands as the colours; a missed word needs work", () => {
  assert.equal(wordStatus(w("a", 85)), "good");
  assert.equal(wordStatus(w("a", 84)), "fair");
  assert.equal(wordStatus(w("a", 70)), "fair");
  assert.equal(wordStatus(w("a", 69)), "needsWork");
  assert.equal(wordStatus(w("a", 95, "omission")), "needsWork");
});

test("sounds: weakest first, ties keep sentence order, input untouched", () => {
  const list = [p("ay", 92), p("th", 41), p("r", 66), p("dh", 41)];
  assert.deepEqual(soundsWeakestFirst(list).map((x) => x.phoneme), ["th", "dh", "r", "ay"]);
  assert.deepEqual(list.map((x) => x.phoneme), ["ay", "th", "r", "dh"]);
  assert.deepEqual(soundsWeakestFirst([]), []);
});

test("next step: the weakest weak sound, in the word where it was weakest", () => {
  const step = nextStep(
    attempt({
      wordScores: [w("this", 80, "none", [p("dh", 60)]), w("think", 48, "mispronunciation", [p("th", 30)]), w("both", 70, "none", [p("th", 55)])],
      phonemeScores: [p("dh", 60), p("th", 41), p("s", 90)],
    }),
  );
  assert.deepEqual(step, { kind: "sound", phoneme: "th", word: "think" });
});

test("next step: a missed word is never the example word for a sound", () => {
  const step = nextStep(
    attempt({
      wordScores: [w("think", 60, "none", [p("th", 50)]), w("both", 0, "omission", [p("th", 0)])],
      phonemeScores: [p("th", 30)],
    }),
  );
  assert.deepEqual(step, { kind: "sound", phoneme: "th", word: "think" });
});

test("next step: a weak sound without word data has no word", () => {
  assert.deepEqual(nextStep(attempt({ phonemeScores: [p("r", 50)] })), { kind: "sound", phoneme: "r", word: null });
});

test("next step: no weak sound -> the weakest word said wrongly, then a missed word", () => {
  const sounds = [p("ay", WEAK_SOUND), p("s", 90)];
  assert.deepEqual(nextStep(attempt({ phonemeScores: sounds, wordScores: [w("i", 90), w("think", 65), w("so", 55)] })), { kind: "word", word: "so" });
  assert.deepEqual(nextStep(attempt({ phonemeScores: sounds, wordScores: [w("i", 90), w("think", 0, "omission"), w("so", 88)] })), { kind: "missed", word: "think" });
  // an extra word is not a word to fix
  assert.deepEqual(nextStep(attempt({ phonemeScores: sounds, wordScores: [w("um", 10, "insertion"), w("so", 90)] })), { kind: "nextSentence" });
});

test("next step: everything clear but slow -> fluency; all good -> next sentence", () => {
  assert.deepEqual(nextStep(attempt({ fluencyScore: 55 })), { kind: "fluency" });
  assert.deepEqual(nextStep(attempt()), { kind: "nextSentence" });
});

test("next step: none when nothing was heard", () => {
  assert.equal(nextStep(attempt({ recognizedText: null })), null);
});
