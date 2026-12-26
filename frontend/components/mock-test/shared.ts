// What the mock test's views share: the stages and phases, the part labels, the chip style and
// the plan loader (four Part 1 questions, a cue card, Part 3 questions).

import { fetchNextQuestionSet, type QuestionSet } from "@/lib/ielts-api";
import { buildPlan, missingQuestions, type MockPart, type MockStep } from "@/lib/mock-test";
import type { MessageKey } from "@/lib/i18n";

export type Stage = "intro" | "test" | "report";
// asking: the examiner reads the question; ready: waiting for the learner to answer;
// prep: Part 2 preparation; starting: the mic is opening; recording: answering;
// sent: answer sent, waiting for "Next". Live mode only: thinking: waiting for the AI
// follow-up question; nospeech: the mic heard nothing (nothing sent), retry or skip.
export type Phase = "asking" | "ready" | "prep" | "starting" | "recording" | "sent" | "thinking" | "nospeech";

// About how many free AI scorings one learner gets per day (the free LLM quota).
export const FREE_SCORINGS_PER_DAY = 50;

export const PARTS: MockPart[] = ["part1", "part2", "part3"];
export const PART_SHORT: Record<MockPart, MessageKey> = { part1: "mock.part.part1", part2: "mock.part.part2", part3: "mock.part.part3" };

export const chip: React.CSSProperties = { fontSize: "var(--text-xs)", fontWeight: 600, padding: "3px 10px", borderRadius: 99, whiteSpace: "nowrap" };

/** Four Part 1 questions (one or two sets), a cue card, and Part 3 questions (the card's own first). */
export async function loadPlan(): Promise<MockStep[]> {
  const [first, card] = await Promise.all([fetchNextQuestionSet("part1"), fetchNextQuestionSet("part2")]);
  const part1: QuestionSet[] = [first.set];
  if (missingQuestions("part1", part1) > 0) part1.push((await fetchNextQuestionSet("part1", first.set.id)).set);
  const part3: QuestionSet[] = [];
  if (missingQuestions("part3", [card.set]) > 0) part3.push((await fetchNextQuestionSet("part3", card.set.id)).set);
  return buildPlan(part1, card.set, part3);
}
