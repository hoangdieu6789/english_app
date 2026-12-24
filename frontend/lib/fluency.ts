// Fluency chips for a speaking attempt (speaking rate, fillers, pauses), from the numbers the
// backend computes from Azure's word timing (backend/internal/rubric/fluency.go). Pure, so the
// tests run in Node (scripts/fluency.test.mjs).

export type FluencyStats = {
  words: number; // spoken words, fillers not counted
  speakingSeconds: number; // first word start to last word end, pauses included
  wordsPerMinute: number;
  fillerCount: number | null; // null = not measured (whisper transcripts drop "um" / "uh")
  repetitions: number;
  longPauses: number; // pauses over 1.5 s
  midSentencePauses: number; // pauses over 0.5 s with no punctuation before the next word
};

// Below this the numbers mean little: one pause in a 6-word sentence is "10 per minute", and a
// short sentence is read faster or slower than a real answer. 10 words is about 4–5 s of speech.
export const MIN_WORDS = 10;
export const MIN_SECONDS = 3;

// Speaking rate for IELTS speaking: natural, clear speech is roughly 110–160 words per minute.
export const WPM_SLOW = 110;
export const WPM_FAST = 160;

// Rough guides per minute of speech; above them the chip turns amber.
export const MAX_FILLERS_PER_MIN = 4;
export const MAX_LONG_PAUSES_PER_MIN = 1;
export const MAX_MID_PAUSES_PER_MIN = 4;

export type RateLabel = "slow" | "good" | "fast";
export type Tone = "good" | "warn";

export function rateLabel(wpm: number): RateLabel {
  if (wpm < WPM_SLOW) return "slow";
  if (wpm > WPM_FAST) return "fast";
  return "good";
}

/** Whether the answer is long enough for the fluency row. */
export function showFluency(f: FluencyStats | null | undefined): f is FluencyStats {
  return !!f && f.words >= MIN_WORDS && f.speakingSeconds >= MIN_SECONDS && f.wordsPerMinute > 0;
}

export type FluencyChip =
  | { id: "rate"; value: number; label: RateLabel; tone: Tone }
  | { id: "fillers" | "longPauses" | "midPauses"; value: number; tone: Tone };

function perMinute(count: number, seconds: number): number {
  return seconds > 0 ? (count * 60) / seconds : 0;
}

/** The chips to show, in order; [] when the answer is too short. Fillers are left out when not measured. */
export function fluencyChips(f: FluencyStats | null | undefined): FluencyChip[] {
  if (!showFluency(f)) return [];
  const label = rateLabel(f.wordsPerMinute);
  const tone = (count: number, maxPerMin: number): Tone => (perMinute(count, f.speakingSeconds) > maxPerMin ? "warn" : "good");
  const chips: FluencyChip[] = [{ id: "rate", value: Math.round(f.wordsPerMinute), label, tone: label === "good" ? "good" : "warn" }];
  if (f.fillerCount != null) chips.push({ id: "fillers", value: f.fillerCount, tone: tone(f.fillerCount, MAX_FILLERS_PER_MIN) });
  chips.push({ id: "longPauses", value: f.longPauses, tone: tone(f.longPauses, MAX_LONG_PAUSES_PER_MIN) });
  chips.push({ id: "midPauses", value: f.midSentencePauses, tone: tone(f.midSentencePauses, MAX_MID_PAUSES_PER_MIN) });
  return chips;
}
