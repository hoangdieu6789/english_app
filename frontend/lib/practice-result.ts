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

export type ErrorKind = WordScore["errorType"];
const ERROR_KINDS: readonly string[] = ["none", "mispronunciation", "omission", "insertion"];

/**
 * A word's error type in lower case (the backend sends lower case, but Azure's own spelling is
 * "Omission": an old or proxied attempt must not lose its missed words). Every helper here and the
 * result screen read the type through this, never w.errorType directly. Unknown types are "none".
 */
export function errorKind(w: Pick<WordScore, "errorType">): ErrorKind {
  const k = String(w.errorType ?? "none").toLowerCase();
  return (ERROR_KINDS.includes(k) ? k : "none") as ErrorKind;
}

/** Nothing usable was heard: no transcript, or every expected word was missed (or scored 0). */
export function nothingHeard(recognizedText: string | null, words: WordScore[]): boolean {
  if (!recognizedText || !recognizedText.trim()) return true;
  const expected = words.filter((w) => errorKind(w) !== "insertion");
  return expected.length > 0 && expected.every((w) => errorKind(w) === "omission" || w.accuracyScore <= 0);
}

/** The message band: never a shaming one; "unclear" asks to try again, not for a better voice. */
export function resultBand(score: number, recognizedText: string | null, words: WordScore[]): ResultBand {
  if (nothingHeard(recognizedText, words)) return "unclear";
  if (score >= GOOD_SCORE) return "great";
  if (score >= FAIR_SCORE) return "good";
  return "keep";
}

/** The "good" band also names fluency when it is in the red, so the message matches its bar. */
export function goodButSlow(band: ResultBand, fluencyScore: number): boolean {
  return band === "good" && fluencyScore < FAIR_SCORE;
}

export type WordStatus = "good" | "fair" | "needsWork";

/** A word's band. A missed word always needs work, whatever its score. */
export function wordStatus(w: Pick<WordScore, "accuracyScore" | "errorType">): WordStatus {
  if (errorKind(w) === "omission") return "needsWork";
  if (w.accuracyScore >= GOOD_SCORE) return "good";
  if (w.accuracyScore >= FAIR_SCORE) return "fair";
  return "needsWork";
}

/** Sounds, weakest first (equal scores keep their order in the sentence). */
export function soundsWeakestFirst<T extends PhonemeScore>(phonemes: T[]): T[] {
  return phonemes
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.score - b.p.score || a.i - b.i)
    .map(({ p }) => p);
}

/** A word that was skipped (omission) or not in the sentence (insertion): its sounds are not real scores. */
export function notSaid(w: Pick<WordScore, "errorType">): boolean {
  const k = errorKind(w);
  return k === "omission" || k === "insertion";
}

/** One sound of the sentence, with the word it came from (null when the word is not known). */
export type SoundScore = PhonemeScore & { word: string | null };

/**
 * Every sound that was really said, with its word, in sentence order.
 * The backend (azure_pronunciation_scorer.go) puts each word's own sounds on the word
 * (wordScores[].phonemes) and also appends all of them, word after word, to the flat
 * phonemeScores, including the sounds of missed and extra words (Azure scores them 0).
 * So: take the sounds per word and skip missed and extra words. The flat list is used only for
 * old attempts without sounds on the words; then the word is unknown, and if a word was missed or
 * extra its 0-score sounds are dropped (they cannot be told apart from the said ones otherwise).
 */
export function saidSounds(wordScores: WordScore[], phonemeScores: PhonemeScore[]): SoundScore[] {
  if (wordScores.some((w) => (w.phonemes?.length ?? 0) > 0)) {
    return wordScores.filter((w) => !notSaid(w)).flatMap((w) => (w.phonemes ?? []).map((p) => ({ ...p, word: w.word })));
  }
  const anyNotSaid = wordScores.some(notSaid);
  return phonemeScores.filter((p) => !(anyNotSaid && p.score <= 0)).map((p) => ({ ...p, word: null }));
}

/**
 * The sounds for the Sounds card: one row per sound (repeats merged, keeping the lowest score and
 * the word where it was lowest; on a tie the first one in the sentence), weakest first.
 */
export function distinctSounds(wordScores: WordScore[], phonemeScores: PhonemeScore[]): SoundScore[] {
  const lowest = new Map<string, SoundScore>();
  for (const s of saidSounds(wordScores, phonemeScores)) {
    const seen = lowest.get(s.phoneme);
    if (!seen || s.score < seen.score) lowest.set(s.phoneme, s);
  }
  // Map keeps first-seen order, so ties stay in sentence order.
  return soundsWeakestFirst([...lowest.values()]);
}

export type NextStep =
  /** missed: a short function word that was also skipped (said after the sound, see nextStep). */
  | { kind: "sound"; phoneme: string; word: string | null; missed?: string }
  | { kind: "word"; word: string }
  | { kind: "missed"; word: string }
  | { kind: "fluency" }
  | { kind: "nextSentence" };

/** Short words that are easy to swallow in fast speech: missing one matters less than a bad sound. */
export const FUNCTION_WORDS: readonly string[] = ["a", "an", "the", "to", "of", "in", "on", "at", "and", "is", "are"];
/** A sound below this is a real problem (well inside the red band). */
export const BAD_SOUND = 50;

/** Is the word a short function word (FUNCTION_WORDS), whatever its case and punctuation? */
export function isFunctionWord(word: string): boolean {
  return FUNCTION_WORDS.includes(word.toLowerCase().replace(/[^a-z]/g, ""));
}

/**
 * The one most useful next step, in this order:
 * 1. a missed word (the first one): saying every word comes before fixing one sound. Except when
 *    the score is low (below FAIR_SCORE), every missed word is a short function word ("the",
 *    "to"...) and a sound that was said scored below BAD_SOUND: then the weak sound comes first and
 *    the missed word rides along (missed), so the learner works on what hurts the score most;
 * 2. the weakest sound that was really said (below WEAK_SOUND), with the word where it was weakest;
 * 3. the weakest word said wrongly (below FAIR_SCORE);
 * 4. fluency below FAIR_SCORE: say it in one go;
 * 5. all fine: try the next sentence.
 * Null when nothing was heard (the message already says to try again).
 */
export function nextStep(a: {
  overallScore: number;
  fluencyScore: number;
  recognizedText: string | null;
  wordScores: WordScore[];
  phonemeScores: PhonemeScore[];
}): NextStep | null {
  if (nothingHeard(a.recognizedText, a.wordScores)) return null;

  const weakest = distinctSounds(a.wordScores, a.phonemeScores)[0];
  const missedAll = a.wordScores.filter((w) => errorKind(w) === "omission");
  if (missedAll.length > 0) {
    const small = a.overallScore < FAIR_SCORE && missedAll.every((w) => isFunctionWord(w.word));
    if (small && weakest && weakest.score < BAD_SOUND) return { kind: "sound", phoneme: weakest.phoneme, word: weakest.word, missed: missedAll[0].word };
    return { kind: "missed", word: missedAll[0].word };
  }

  if (weakest && weakest.score < WEAK_SOUND) return { kind: "sound", phoneme: weakest.phoneme, word: weakest.word };

  const said = a.wordScores.filter((w) => !notSaid(w) && w.accuracyScore < FAIR_SCORE);
  if (said.length > 0) {
    const w = said.reduce((lo, x) => (x.accuracyScore < lo.accuracyScore ? x : lo));
    return { kind: "word", word: w.word };
  }
  if (a.fluencyScore < FAIR_SCORE) return { kind: "fluency" };
  return { kind: "nextSentence" };
}

/**
 * What Escape does while a word's detail is open (components/practice-result.tsx WordsCard):
 * - inDialog: nothing. The sound guide <dialog> is rendered inside the detail (no portal) and its
 *   own Escape closes only it; closing the detail too would unmount the dialog's opener, and focus
 *   would drop to <body>.
 * - focus inside the detail (its "How to say it" button) or on <body> (the learner clicked plain
 *   text): close it and put focus on the selected word, so focus is never lost;
 * - anywhere else (the learner is on another word button): close it and leave focus there.
 */
export function escapeAction(at: { inDialog: boolean; inDetail: boolean; onBody: boolean }): "ignore" | "close" | "closeAndFocus" {
  if (at.inDialog) return "ignore";
  return at.inDetail || at.onBody ? "closeAndFocus" : "close";
}
