// Week comparison (lib/week-compare.ts) and daily goal (lib/daily-goal.ts). Run: npm run test:week
import { test } from "node:test";
import assert from "node:assert/strict";
import { trendLabel, weekIsEmpty, weekRows } from "../lib/week-compare.ts";
import { dailyGoalOf, goalChoices, goalProgress } from "../lib/daily-goal.ts";
import { dashboard as vi } from "../lib/i18n/messages/vi/dashboard.ts";
import { dashboard as en } from "../lib/i18n/messages/en/dashboard.ts";

const totals = (attempts, accuracy = 0, speakingSeconds = 0, band = 0, banded = 0) => ({ attempts, accuracy, speakingSeconds, band, banded });
const week = (thisW, lastW) => ({ tz: "Asia/Ho_Chi_Minh", thisStart: "2026-11-02", lastStart: "2026-10-26", this: thisW, last: lastW });
const byMetric = (rows) => Object.fromEntries(rows.map((r) => [r.metric, r]));

test("new learner: empty state", () => {
  assert.equal(weekIsEmpty(week(totals(0), totals(0))), true);
  assert.equal(weekIsEmpty(week(totals(1, 80), totals(0))), false);
  assert.equal(weekIsEmpty(week(totals(0), totals(2, 70))), false);
});

test("more answers and a higher score: up, with rounded deltas", () => {
  const r = byMetric(weekRows(week(totals(12, 82.4, 600), totals(9, 76.1, 300))));
  assert.deepEqual([r.attempts.trend, r.attempts.delta], ["up", 3]);
  assert.deepEqual([r.accuracy.trend, r.accuracy.delta], ["up", 6]);
  assert.deepEqual([r.speaking.trend, r.speaking.delta], ["up", 5]); // minutes
  assert.deepEqual(trendLabel(r.attempts), { key: "dashboard.week.up.count", params: { n: 3 } });
  assert.deepEqual(trendLabel(r.accuracy), { key: "dashboard.week.up.points", params: { n: 6 } });
  assert.deepEqual(trendLabel(r.speaking), { key: "dashboard.week.up.min", params: { n: 5 } });
});

test("fewer answers: down (neutral wording, positive number)", () => {
  const r = byMetric(weekRows(week(totals(2, 70), totals(5, 70))));
  assert.deepEqual([r.attempts.trend, r.attempts.delta], ["down", -3]);
  assert.deepEqual(trendLabel(r.attempts), { key: "dashboard.week.down.count", params: { n: 3 } });
});

test("small score changes read as about the same", () => {
  const r = byMetric(weekRows(week(totals(5, 78.5), totals(5, 77))));
  assert.equal(r.accuracy.trend, "same");
  assert.equal(r.attempts.trend, "same");
  assert.equal(trendLabel(r.accuracy).key, "dashboard.week.same");
});

test("a just-over-threshold change never shows 0", () => {
  const r = byMetric(weekRows(week(totals(3, 0, 95), totals(3, 0, 60))));
  assert.equal(r.speaking.trend, "up");
  assert.equal(r.speaking.delta, 1); // 35 s rounds to 1 min, not 0
});

test("nothing last week: score is first, answers still compare with 0", () => {
  const r = byMetric(weekRows(week(totals(4, 80), totals(0))));
  assert.equal(r.attempts.trend, "up");
  assert.equal(r.accuracy.trend, "first");
  assert.equal(r.accuracy.last, null);
  assert.equal(trendLabel(r.accuracy).key, "dashboard.week.first");
});

test("nothing this week yet: score is none, last week's value kept", () => {
  const r = byMetric(weekRows(week(totals(0), totals(3, 75))));
  assert.equal(r.accuracy.trend, "none");
  assert.equal(r.accuracy.value, null);
  assert.equal(r.accuracy.last, 75);
  assert.equal(r.attempts.trend, "down");
});

test("speaking and band rows only when there is data", () => {
  const plain = weekRows(week(totals(3, 80), totals(2, 70)));
  assert.deepEqual(plain.map((r) => r.metric), ["attempts", "accuracy"]);
  const full = byMetric(weekRows(week(totals(3, 80, 120, 6.5, 2), totals(2, 70, 90, 6, 1))));
  assert.ok(full.speaking && full.band);
  assert.deepEqual([full.band.trend, full.band.delta], ["up", 0.5]);
  assert.deepEqual(trendLabel(full.band), { key: "dashboard.week.up.band", params: { n: "0.5" } });
  const same = byMetric(weekRows(week(totals(3, 80, 0, 6.2, 1), totals(2, 70, 0, 6, 1))));
  assert.equal(same.band.trend, "same"); // under a quarter band
  const firstBand = byMetric(weekRows(week(totals(3, 80, 0, 6, 1), totals(2, 70))));
  assert.equal(firstBand.band.trend, "first");
});

test("every label key exists in Vietnamese and English", () => {
  const cases = [
    week(totals(12, 90, 600, 7, 1), totals(3, 60, 60, 5, 1)),
    week(totals(1, 50, 60, 5, 1), totals(9, 90, 900, 7, 1)),
    week(totals(3, 70, 60, 6, 1), totals(3, 70, 60, 6, 1)),
    week(totals(3, 70, 60, 6, 1), totals(0)),
    week(totals(0), totals(3, 70, 60, 6, 1)),
  ];
  for (const w of cases) {
    for (const r of weekRows(w)) {
      const { key } = trendLabel(r);
      assert.ok(key in vi, `vi missing ${key}`);
      assert.ok(key in en, `en missing ${key}`);
    }
  }
});

test("daily goal: default, range, ring", () => {
  assert.equal(dailyGoalOf(undefined), 10);
  assert.equal(dailyGoalOf(null), 10);
  assert.equal(dailyGoalOf(4), 10);
  assert.equal(dailyGoalOf(51), 10);
  assert.equal(dailyGoalOf(7.5), 10);
  assert.equal(dailyGoalOf(20), 20);
  assert.deepEqual(goalProgress(0, 20), { pct: 0, left: 20 });
  assert.deepEqual(goalProgress(5, 20), { pct: 25, left: 15 });
  assert.deepEqual(goalProgress(25, 20), { pct: 100, left: 0 });
  assert.deepEqual(goalChoices(10), [5, 10, 20, 30]);
  assert.deepEqual(goalChoices(15), [5, 10, 15, 20, 30]);
});

test("the shown change matches the rounded averages on the card (79 vs 76 is 3, not 2)", () => {
  const r = byMetric(weekRows(week(totals(5, 78.6), totals(5, 76.4))));
  assert.deepEqual([r.accuracy.trend, r.accuracy.delta], ["up", 3]);
});
