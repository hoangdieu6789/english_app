// The answers of one mock test (components/mock-test): each answer is skipped, or sent in one
// or more pieces (the Part 2 talk is cut into pieces of at most MAX_ANSWER_SECONDS). Pure
// helpers: no React, no "@/" imports (only types and relative pure modules), so
// scripts/ielts-flow.test.mjs checks them in Node.

import type { PronunciationAttempt } from "@/lib/pronunciation-api";
import { PART2_TALK_SECONDS, combineSegments, criterionBands, type Bands, type MockStep } from "../mock-test";
import { isBusyAnswer, isPendingAnswer, pendingAttempts, settleAnswer, type PendingAttempt, type ScoredAnswer } from "./flow";

// One piece of an answer (the whole answer outside the Part 2 talk); seconds = its length
// (0 when not cut).
export type Piece = { seconds: number } & ScoredAnswer;
export type Answer = { status: "skipped" } | { status: "sent"; pieces: Piece[] };
export type Answers = (Answer | undefined)[];

/** The list with answer i replaced. */
export function withAnswer(list: Answers, i: number, a: Answer): Answers {
  const next = [...list];
  next[i] = a;
  return next;
}

/** The list with piece k of the sent answer i replaced (unchanged when answer i is not sent). */
export function withPiece(list: Answers, i: number, k: number, p: Piece): Answers {
  const a = list[i];
  if (a?.status !== "sent") return list;
  const pieces = [...a.pieces];
  pieces[k] = p;
  return withAnswer(list, i, { status: "sent", pieces });
}

/** The bands of one answer; empty while it is sent or graded, when skipped or failed. */
export function answerBands(a: Answer | undefined): Bands {
  if (!a || a.status !== "sent") return {};
  const graded = a.pieces.flatMap((p) => (p.state === "done" && p.attempt.gradingStatus !== "pending" ? [{ bands: criterionBands(p.attempt.rubric), seconds: p.seconds }] : []));
  return graded.length === 1 ? graded[0].bands : combineSegments(graded);
}

/** A piece the AI is still scoring and that is still polled. */
export function isPending(p: Piece): p is Piece & { state: "done" } {
  return isPendingAnswer(p);
}

export function isBusy(a: Answer | undefined, what: "sending" | "grading"): boolean {
  if (!a || a.status !== "sent") return false;
  return a.pieces.some((p) => isBusyAnswer(p, what));
}

/** The pieces of every answer the AI is still scoring (polled). */
export function pendingPieces(answers: Answers): PendingAttempt[] {
  return answers.flatMap((a) => (a?.status === "sent" ? pendingAttempts(a.pieces) : []));
}

/** The answers with the polled attempt `id` put back into its piece. */
export function settlePiece(answers: Answers, id: string, attempt: PronunciationAttempt, stale: boolean): Answers {
  return answers.map((ans) => (ans?.status === "sent" ? { ...ans, pieces: ans.pieces.map((p) => settleAnswer(p, id, attempt, stale)) } : ans));
}

/** The backend's "daily AI limit used up" message, when an answer of the test got it. */
export function quotaMessage(answers: Answers): string | null {
  for (const a of answers) {
    if (a?.status !== "sent") continue;
    const p = a.pieces.find((x) => x.state === "failed" && x.quota);
    if (p?.state === "failed") return p.error;
  }
  return null;
}

/** How many free AI units a full test uses: one scoring per answer, one per piece of the Part 2
 * talk (pieces of at most maxAnswerSeconds), and per AI follow-up (one per part, Part 1 and
 * Part 3) two: the LLM call that writes the question and the scoring of its answer. */
export function scoringsPerTest(plan: MockStep[], followups: boolean, maxAnswerSeconds: number): number {
  const talkPieces = Math.ceil(PART2_TALK_SECONDS / maxAnswerSeconds);
  return plan.reduce((n, s) => n + (s.part === "part2" ? talkPieces : 1), 0) + (followups ? 2 * 2 : 0);
}

/** A link click that leaves the page (and so the test): same origin, not a place (#…) on this
 * same page. Links to other sites and new tabs are not asked about. */
export function linkLeavesPage(url: { origin: string; pathname: string; search: string; hash: string }, here: { origin: string; pathname: string; search: string }): boolean {
  if (url.origin !== here.origin) return false;
  // A link to a place on this same page (#…) does not leave the test.
  if (url.pathname === here.pathname && url.search === here.search && url.hash) return false;
  return true;
}
