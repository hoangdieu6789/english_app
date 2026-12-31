// Shared steps of the two examiner flows: the mock test (components/mock-test) and live
// practice (components/live-practice). Both send each answer for scoring in the background,
// poll the ones the AI is still grading, and may ask one AI follow-up question. Pure helpers:
// no React, no "@/" imports (only types and relative pure modules), so
// scripts/ielts-flow.test.mjs checks them in Node.

import type { PronunciationAttempt } from "@/lib/pronunciation-api";
import { canAskFollowup, followupTurns, type FollowupTurn } from "../examiner";

// An answer the AI is still scoring is polled for at most this long; after that it is marked
// stale ("not scored yet, see History"; the score still lands in History when it is done).
export const POLL_LIMIT_MS = 3 * 60 * 1000;
// How often an answer the AI is still scoring is polled.
export const POLL_INTERVAL_MS = 3000;
// Live mode: the AI follow-up (transcript + LLM) must come within this, else the flow goes on.
export const FOLLOWUP_WAIT_MS = 20000;

// One scored answer (one piece of the Part 2 talk in the mock test).
// done: sent; `at` is when, `stale` = still pending after POLL_LIMIT_MS (polling stopped).
// failed: not sent; `quota` = the daily AI limit is used up (HTTP 429).
export type ScoredAnswer =
  | { state: "sending" }
  | { state: "done"; attempt: PronunciationAttempt; at: number; stale?: boolean }
  | { state: "failed"; error: string; quota?: boolean };

/** An answer the poll still asks about: what it knows so far and when it was sent. */
export type PendingAttempt = { id: string; at: number; last: PronunciationAttempt };

/** Resolves with null after ms (the losing side of a race). */
export function timeout(ms: number): Promise<null> {
  return new Promise((resolve) => setTimeout(() => resolve(null), ms));
}

/** An answer the AI is still scoring and that is still polled. */
export function isPendingAnswer<A extends ScoredAnswer>(a: A): a is A & { state: "done" } {
  return a.state === "done" && a.attempt.gradingStatus === "pending" && !a.stale;
}

/** Still uploading ("sending"), or uploading or being scored ("grading"). */
export function isBusyAnswer(a: ScoredAnswer, what: "sending" | "grading"): boolean {
  return what === "sending" ? a.state === "sending" : a.state === "sending" || isPendingAnswer(a);
}

/** The poll entries of the answers the AI is still scoring. */
export function pendingAttempts(list: ScoredAnswer[]): PendingAttempt[] {
  return list.flatMap((a) => (isPendingAnswer(a) ? [{ id: a.attempt.id, at: a.at, last: a.attempt }] : []));
}

/** The answer with the polled attempt `id` put back in (the same object for any other answer). */
export function settleAnswer<A extends ScoredAnswer>(a: A, id: string, attempt: PronunciationAttempt, stale: boolean): A {
  return a.state === "done" && a.attempt.id === id ? { ...a, attempt, stale } : a;
}

/** A failed upload: the error message (fallback when it has none); quota when the daily AI
 * limit is used up (HTTP 429). */
export function failedAnswer(err: unknown, fallback: string): { state: "failed"; error: string; quota: boolean } {
  const quota = (err as { status?: number }).status === 429; // the daily AI limit is used up
  return { state: "failed", error: err instanceof Error ? err.message : fallback, quota };
}

/** One poll of an answer the AI is still scoring. `now` is read before the request. When the
 * server cannot be reached after POLL_LIMIT_MS, the poll stops with what is known. settled: put
 * the attempt back into its answer (graded, or stale = still pending after POLL_LIMIT_MS). */
export async function pollAttempt(
  p: PendingAttempt,
  fetchAttempt: (id: string) => Promise<PronunciationAttempt>,
  now: number = Date.now(),
): Promise<{ attempt: PronunciationAttempt; settled: boolean; stale: boolean }> {
  const expired = now - p.at > POLL_LIMIT_MS;
  let attempt: PronunciationAttempt;
  try {
    attempt = await fetchAttempt(p.id);
  } catch (err) {
    if (!expired) throw err;
    attempt = p.last; // cannot reach the server: stop anyway, with what is known
  }
  const settled = attempt.gradingStatus !== "pending" || expired;
  return { attempt, settled, stale: settled && attempt.gradingStatus === "pending" };
}

/** The AI examiner's one follow-up question about an answer (its transcript comes back with the
 * upload, `sent`). null when the answer is too short, on any failure, or after waitMs. At
 * waitMs the follow-up request is aborted (`signal`), so the server stops the AI call and gives
 * the unit back instead of paying for a question nobody will see. */
export function followupQuestion(opts: {
  part: "part1" | "part3";
  topic: string;
  question: string;
  sent: Promise<PronunciationAttempt | null>;
  fetchFollowup: (part: "part1" | "part3", topic: string, turns: FollowupTurn[], signal?: AbortSignal) => Promise<{ question?: string | null }>;
  waitMs?: number;
}): Promise<string | null> {
  const { part, topic, question, sent, fetchFollowup, waitMs = FOLLOWUP_WAIT_MS } = opts;
  const abort = new AbortController();
  const ask = async () => {
    const attempt = await sent;
    const text = attempt?.recognizedText ?? "";
    if (abort.signal.aborted || !canAskFollowup(part, [], text)) return null;
    const f = await fetchFollowup(part, topic, followupTurns([], question, text), abort.signal);
    return f.question?.trim() || null;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(null);
    }, waitMs);
  });
  return Promise.race([ask().catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** The live status line: a pending "Got it" is said together with the next line (a new status
 * right away would replace it before a screen reader reads it). */
export function statusLine(gotItPending: boolean, gotIt: string, text: string): string {
  return (gotItPending ? `${gotIt} ` : "") + text;
}
