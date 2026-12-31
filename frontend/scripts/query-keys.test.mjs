// React Query keys (lib/query-keys.ts). The keys must stay the exact arrays used before the
// factory, and the prefixes used for invalidation must still match the full keys.
// Run: node --test scripts/query-keys.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { hashKey, matchQuery, partialMatchKey } from "@tanstack/query-core";
import { queryKeys as k } from "../lib/query-keys.ts";

test("keys are the same arrays as the former literals", () => {
  const cases = [
    [k.me(), ["me"]],
    [k.review(), ["review"]],
    [k.goals(), ["goals"]],
    [k.games(), ["games"]],
    [k.progressSummary(), ["progress-summary"]],
    [k.progressWeek(), ["progress-summary", "week"]],
    [k.notebook(), ["notebook"]],
    [k.notebookSentences("c1"), ["notebook", "c1", "sentences"]],
    [k.lessons(), ["lessons"]],
    [k.lessonsBySource("ai"), ["lessons", "ai"]],
    [k.lesson("l1"), ["lesson", "l1"]],
    [k.attempt("a1"), ["attempt", "a1"]],
    [k.attempt(undefined), ["attempt", undefined]],
    [k.history("ielts"), ["history", "ielts"]],
    [k.ieltsSets(), ["ielts-sets"]],
    [k.ieltsSetsByPart("part1"), ["ielts-sets", "part1"]],
    [k.ieltsNext("part2", 3), ["ielts-next", "part2", 3]],
    [k.mockTestPlan(0), ["mock-test-plan", 0]],
    [k.mockAttempt("m1"), ["mock-attempt", "m1"]],
    [k.liveAttempt("x1"), ["live-attempt", "x1"]],
  ];
  for (const [got, want] of cases) {
    assert.deepEqual(got, want);
    assert.equal(hashKey(got), hashKey(want)); // the same cache entry
  }
});

test("invalidation prefixes still match the full keys", () => {
  const query = (queryKey) => ({ queryKey, queryHash: hashKey(queryKey), isStale: () => false, isActive: () => true, isDisabled: () => false, state: { fetchStatus: "idle" } });
  const pairs = [
    [k.progressSummary(), k.progressWeek()],
    [k.progressSummary(), k.progressHeader()],
    [k.progressSummary(), k.progressSummary()],
    [k.notebook(), k.notebookSentences("c1")],
    [k.lessons(), k.lessonsBySource("voa")],
    [k.ieltsSets(), k.ieltsSetsByPart("part3")],
    [k.review(), k.review()],
    [k.review(), k.reviewCount()],
    [k.me(), k.me()],
  ];
  for (const [prefix, full] of pairs) {
    assert.ok(partialMatchKey(full, prefix), `${JSON.stringify(prefix)} prefixes ${JSON.stringify(full)}`);
    assert.ok(matchQuery({ queryKey: prefix }, query(full)));
  }
  assert.ok(!partialMatchKey(k.lessonsBySource("voa"), k.lessonsBySource("ai")));
  assert.ok(!partialMatchKey(k.goals(), k.games()));
  // The header queries are their own cache entries (not the full summary / queue).
  assert.notEqual(hashKey(k.reviewCount()), hashKey(k.review()));
  assert.notEqual(hashKey(k.progressHeader()), hashKey(k.progressSummary()));
  assert.ok(!partialMatchKey(k.review(), k.reviewCount()));
  assert.ok(!partialMatchKey(k.progressSummary(), k.progressHeader()));
});
