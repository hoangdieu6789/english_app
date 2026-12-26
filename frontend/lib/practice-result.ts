// What the Practice result screen leads with (components/practice-result.tsx): one friendly
// message by score band, the one most useful next step, the sounds weakest first, and a status for
// every word (shown with a line style and text, not only colour). Pure: npm run test:practice-result
import type { PhonemeScore, WordScore } from "./pronunciation-api";

// The same bands as the score colours (lib/score-color.ts): 85+ green, 70+ amber, below red.
export const GOOD_SCORE = 85;
export const FAIR_SCORE = 70;
// Sounds scored below this get a "How to say it" button (the red band).
export const WEAK_SOUND = FAIR_SCORE;
// Sounds shown before "Show all".
export const SOUNDS_SHOWN = 4;

export type ResultBand = "great" | "good" | "keep" | "unclear";

/** Nothing usable was heard: no transcript, or every expected word was missed (or scored 0). */
export function nothingHeard(recognizedText: string | null, words: WordScore[]): boolean {
  if (!recognizedText || !recognizedText.trim()) return true;
  const expected = words.filter((w) => w.errorType !== "insertion");
  return expected.length > 0 && expected.every((w) => w.errorType === "omission" || w.accuracyScore <= 0);
}

/** The message band: never a shaming one; "unclear" asks to try again, not for a better voice. */
export function resultBand(score: number, recognizedText: string | null, words: WordScore[]): ResultBand {
  if (nothingHeard(recognizedText, words)) return "unclear";
  if (score >= GOOD_SCORE) return "great";
  if (score >= FAIR_SCORE) return "good";
  return "keep";
}

export type WordStatus = "good" | "fair" | "needsWork";

/** A word's band. A missed word always needs work, whatever its score. */
export function wordStatus(w: Pick<WordScore, "accuracyScore" | "errorType">): WordStatus {
  if (w.errorType === "omission") return "needsWork";
  if (w.accuracyScore >= GOOD_SCORE) return "good";
  if (w.accuracyScore >= FAIR_SCORE) return "fair";
  return "needsWork";
}

/** Sounds, weakest first (equal scores keep their order in the sentence). */
export function soundsWeakestFirst(phonemes: PhonemeScore[]): PhonemeScore[] {
  return phonemes
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.score - b.p.score || a.i - b.i)
    .map(({ p }) => p);
}

export type NextStep =
  | { kind: "sound"; phoneme: string; word: string | null }
  | { kind: "word"; word: string }
  | { kind: "missed"; word: string }
  | { kind: "fluency" }
  | { kind: "nextSentence" };

/**
 * The one most useful next step, in this order:
 * 1. the weakest sound (below WEAK_SOUND), with the word where it was weakest;
 * 2. the weakest word said wrongly (below FAIR_SCORE), or the first missed word;
 * 3. fluency below FAIR_SCORE: say it in one go;
 * 4. all fine: try the next sentence.
 * Null when nothing was heard (the message already says to try again).
 */
export function nextStep(a: {
  overallScore: number;
  fluencyScore: number;
  recognizedText: string | null;
  wordScores: WordScore[];
  phonemeScores: PhonemeScore[];
}): NextStep | null {
  const words = a.wordScores.filter((w) => w.errorType !== "insertion");
  if (nothingHeard(a.recognizedText, a.wordScores)) return null;

  const weakest = soundsWeakestFirst(a.phonemeScores)[0];
  if (weakest && weakest.score < WEAK_SOUND) {
    let word: string | null = null;
    let best = Infinity;
    // A missed word has no real sound scores (all 0): never use it as the example.
    for (const w of words) {
      if (w.errorType === "omission") continue;
      for (const p of w.phonemes ?? []) {
        if (p.phoneme === weakest.phoneme && p.score < best) {
          best = p.score;
          word = w.word;
        }
      }
    }
    return { kind: "sound", phoneme: weakest.phoneme, word };
  }

  const said = words.filter((w) => w.errorType !== "omission" && w.accuracyScore < FAIR_SCORE);
  if (said.length > 0) {
    const w = said.reduce((lo, x) => (x.accuracyScore < lo.accuracyScore ? x : lo));
    return { kind: "word", word: w.word };
  }
  const missed = words.find((w) => w.errorType === "omission");
  if (missed) return { kind: "missed", word: missed.word };
  if (a.fluencyScore < FAIR_SCORE) return { kind: "fluency" };
  return { kind: "nextSentence" };
}
