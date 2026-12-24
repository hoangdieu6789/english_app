// Examiner follow-up (IELTS Part 1 / Part 3): after an answer the AI examiner asks one more
// question that builds on what the learner said (POST /api/ielts/followup). Pure helpers, so
// the tests run in Node (scripts/examiner.test.mjs).

export type FollowupTurn = { question: string; answer: string };

// Questions in one conversation: the set's question plus up to 5 follow-ups.
export const MAX_FOLLOWUP_TURNS = 6;
export const MAX_ANSWER_CHARS = 2000; // the backend rejects longer transcripts
const MIN_ANSWER_WORDS = 3;

function words(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

// The examiner can follow up a graded Part 1 / Part 3 answer with a transcript, until the
// conversation has MAX_FOLLOWUP_TURNS questions. thread = earlier turns of the conversation.
export function canAskFollowup(part: string, thread: FollowupTurn[], transcript: string | null | undefined): boolean {
  if (part !== "part1" && part !== "part3") return false;
  if (words(transcript ?? "").length < MIN_ANSWER_WORDS) return false;
  return thread.length + 1 < MAX_FOLLOWUP_TURNS;
}

// The turns sent to the backend: the thread plus the question on screen and its transcript.
export function followupTurns(thread: FollowupTurn[], question: string, transcript: string): FollowupTurn[] {
  // Cut by code point (not UTF-16 unit) so an emoji is never split in half.
  const answer = Array.from(transcript.trim()).slice(0, MAX_ANSWER_CHARS).join("");
  const turns = [...thread, { question: question.trim(), answer }];
  return turns.slice(-MAX_FOLLOWUP_TURNS);
}

// A short summary of an answer for the conversation thread: the first maxWords words.
export function answerSummary(transcript: string, maxWords = 18): string {
  const w = words(transcript);
  return w.length <= maxWords ? w.join(" ") : `${w.slice(0, maxWords).join(" ")}…`;
}

// Drops a follow-up reply that comes back after the learner moved on (new set, redo, next
// question, end of the conversation, part change). begin() before the request; after the
// await, apply the reply only if isCurrent(id). cancel() makes every request in flight stale.
// isLatest(id): no request began after this one (cancel does not count), so this request
// still owns the "asking" spinner and may clear it.
export type RequestGuard = { begin(): number; cancel(): void; isCurrent(id: number): boolean; isLatest(id: number): boolean };

export function createRequestGuard(): RequestGuard {
  let current = 0;
  let latest = 0;
  return {
    begin: () => {
      latest = ++current;
      return current;
    },
    cancel: () => {
      current++;
    },
    isCurrent: (id) => id === current,
    isLatest: (id) => id === latest,
  };
}
