// Examiner follow-up helpers (lib/examiner.ts). Run: npm run test:examiner
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_ANSWER_CHARS, MAX_FOLLOWUP_TURNS, answerSummary, canAskFollowup, createRequestGuard, followupTurns } from "../lib/examiner.ts";

const turn = (n) => ({ question: `Question ${n}?`, answer: `Answer number ${n}.` });

test("follow-up only for Part 1 and Part 3 answers with a transcript", () => {
  assert.equal(canAskFollowup("part1", [], "I like reading books"), true);
  assert.equal(canAskFollowup("part3", [], "I think so too"), true);
  assert.equal(canAskFollowup("part2", [], "I like reading books"), false);
  assert.equal(canAskFollowup("part3", [], ""), false);
  assert.equal(canAskFollowup("part3", [], null), false);
  assert.equal(canAskFollowup("part3", [], "yes maybe"), false);
});

test("a conversation stops at MAX_FOLLOWUP_TURNS questions", () => {
  const thread = Array.from({ length: MAX_FOLLOWUP_TURNS - 2 }, (_, i) => turn(i));
  assert.equal(canAskFollowup("part3", thread, "a long enough answer"), true);
  thread.push(turn(99));
  assert.equal(canAskFollowup("part3", thread, "a long enough answer"), false);
});

test("turns: thread plus the question on screen, trimmed and capped", () => {
  const turns = followupTurns([turn(1)], "  Why is that?  ", ` ${"a".repeat(MAX_ANSWER_CHARS + 50)} `);
  assert.equal(turns.length, 2);
  assert.deepEqual(turns[0], turn(1));
  assert.equal(turns[1].question, "Why is that?");
  assert.equal(turns[1].answer.length, MAX_ANSWER_CHARS);
  const many = followupTurns(Array.from({ length: 8 }, (_, i) => turn(i)), "Last?", "ok then fine");
  assert.equal(many.length, MAX_FOLLOWUP_TURNS);
  assert.equal(many.at(-1).question, "Last?");
});

test("answer summary keeps the first words", () => {
  assert.equal(answerSummary("  I   like  tea "), "I like tea");
  assert.equal(answerSummary("one two three four", 2), "one two…");
});

test("request guard drops a reply after the learner moved on", () => {
  const guard = createRequestGuard();
  const first = guard.begin();
  assert.equal(guard.isCurrent(first), true);
  // "Another topic" / redo / next question while the examiner is thinking.
  guard.cancel();
  assert.equal(guard.isCurrent(first), false);
  // Still the latest request: it may clear the spinner, but not apply its reply.
  assert.equal(guard.isLatest(first), true);
  // A newer request makes an older one stale too.
  const a = guard.begin();
  const b = guard.begin();
  assert.equal(guard.isCurrent(a), false);
  assert.equal(guard.isLatest(a), false);
  assert.equal(guard.isLatest(first), false);
  assert.equal(guard.isCurrent(b), true);
  // Guards are independent (one per component).
  assert.equal(createRequestGuard().isCurrent(b), false);
});
