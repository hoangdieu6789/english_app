// Can a phrase be saved to the notebook? Mirrors the backend's NormalizeSaved
// (backend/internal/service/notebook_service.go): collapse spaces, trim anything that is not a
// letter or a decimal digit at both ends, then at most 6 words and 60 characters, only letters,
// digits, spaces and ' ’ - , . inside, and at least one letter. Phrases it would reject get no
// "Save" button. Pure, so the tests run in Node (scripts/chunking.test.mjs).

const MAX_SAVE_WORDS = 6;
const MAX_SAVE_CHARS = 60;

/** The sentence of `text` that contains `phrase` (the context saved with it), else "". */
export function sentenceWith(text: string, phrase: string): string {
  const norm = (s: string) => s.toLowerCase().replace(/’/g, "'");
  const p = norm(phrase).replace(/[.…,;:!?]+$/, "").trim();
  if (!p) return "";
  return text.split(/(?<=[.!?])\s+/).find((s) => norm(s).includes(p)) ?? "";
}

export function canSavePhrase(phrase: string): boolean {
  // Go unicode.IsDigit = decimal digits only (\p{Nd}), not "½" or "²".
  const s = phrase.split(/\s+/).filter(Boolean).join(" ").replace(/^[^\p{L}\p{Nd}]+|[^\p{L}\p{Nd}]+$/gu, "");
  return (
    s !== "" &&
    [...s].length <= MAX_SAVE_CHARS &&
    s.split(" ").length <= MAX_SAVE_WORDS &&
    /^[\p{L}\p{Nd} '’\-,.]+$/u.test(s) &&
    /\p{L}/u.test(s)
  );
}
