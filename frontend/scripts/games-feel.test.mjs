// Game feel and 3D quality helpers (lib/games/feel.ts). Run: npm run test:games-feel
import { test } from "node:test";
import assert from "node:assert/strict";
import { FAST_FRAMES, SLOW_FRAMES, accuracy, comboMilestone, countUp, fastNeeded, initQuality, nextRingMs, stepQuality, verdict } from "../lib/games/feel.ts";

const ans = (...c) => c.map((correct, i) => ({ wordId: String(i), correct }));

test("combo milestones: 3, 5, 10, then every 5", () => {
  const hits = Array.from({ length: 31 }, (_, i) => i).filter(comboMilestone);
  assert.deepEqual(hits, [3, 5, 10, 15, 20, 25, 30]);
});

test("accuracy and verdict", () => {
  assert.equal(accuracy([]), 0);
  assert.equal(accuracy(ans(true, false, true)), 67);
  assert.equal(verdict(ans(true, true, true, true, true, true, true, true, true, false)), "great");
  assert.equal(verdict(ans(true, true, false)), "good");
  assert.equal(verdict(ans(true, false, false)), "keep");
  assert.equal(verdict([]), "keep");
});

test("countUp eases from 0 to the score and stops there", () => {
  assert.equal(countUp(100, 0), 0);
  assert.ok(countUp(100, 350) > 50, "ease-out: past half at half time");
  assert.equal(countUp(100, 700), 100);
  assert.equal(countUp(100, 5000), 100);
  assert.equal(countUp(0, 100), 0);
  let prev = -1;
  for (let t = 0; t <= 700; t += 50) {
    const v = countUp(240, t);
    assert.ok(v >= prev);
    prev = v;
  }
});

test("ring time: faster on right, a little slower on wrong, within limits", () => {
  assert.equal(nextRingMs(7000, true), 6580);
  assert.equal(nextRingMs(3300, true), 3200);
  assert.equal(nextRingMs(5000, false), 5400);
  assert.equal(nextRingMs(6900, false), 7000);
  let d = 7000;
  for (let i = 0; i < 50; i++) d = nextRingMs(d, true);
  assert.equal(d, 3200);
});

test("quality: caps the pixel ratio and never goes under 1", () => {
  assert.equal(initQuality(3).dpr, 1.5);
  assert.equal(initQuality(1).dpr, 1);
  assert.equal(initQuality(1).min, 1);
  assert.equal(initQuality(0.8).dpr, 0.8);
});

test("quality: steps down after a run of slow frames, up after a long fast run", () => {
  let q = initQuality(2);
  for (let i = 0; i < SLOW_FRAMES - 1; i++) q = stepQuality(q, 33);
  assert.equal(q.dpr, 1.5, "not yet");
  q = stepQuality(q, 33);
  assert.equal(q.dpr, 1.25);
  for (let i = 0; i < SLOW_FRAMES * 4; i++) q = stepQuality(q, 40);
  assert.equal(q.dpr, 1, "floor at 1");
  for (let i = 0; i < FAST_FRAMES; i++) q = stepQuality(q, 8);
  assert.equal(q.dpr, 1.25);
});

test("quality: a hidden-tab gap or a lone slow frame changes nothing", () => {
  let q = initQuality(2);
  q = stepQuality(q, 5000);
  assert.equal(q.slow, 0);
  for (let i = 0; i < SLOW_FRAMES * 3; i++) q = stepQuality(q, i % 3 === 0 ? 40 : 16);
  assert.equal(q.dpr, 1.5, "one slow frame in three is not a slow device");
});

test("quality (review): steps back up on a 60 Hz screen after a slow patch; a failed step up waits longer (hysteresis)", () => {
  let q = initQuality(2);
  for (let i = 0; i < SLOW_FRAMES; i++) q = stepQuality(q, 33); // a slow patch
  assert.equal(q.dpr, 1.25);
  // Back to a steady 60 fps (16.7 ms: the fastest a 60 Hz screen ever gives).
  for (let i = 0; i < FAST_FRAMES - 1; i++) q = stepQuality(q, 16.7);
  assert.equal(q.dpr, 1.25, "not before FAST_FRAMES");
  q = stepQuality(q, 16.7);
  assert.equal(q.dpr, 1.5, "stepped back up");
  // Too much: slow again soon after the step up -> down, and the next step up needs twice the run.
  for (let i = 0; i < SLOW_FRAMES; i++) q = stepQuality(q, 33);
  assert.equal(q.dpr, 1.25);
  assert.equal(fastNeeded(q), FAST_FRAMES * 2);
  for (let i = 0; i < FAST_FRAMES; i++) q = stepQuality(q, 16.7);
  assert.equal(q.dpr, 1.25, "one FAST_FRAMES run is not enough now");
  for (let i = 0; i < FAST_FRAMES; i++) q = stepQuality(q, 16.7);
  assert.equal(q.dpr, 1.5);
  // The back-off is capped (8x), and a slow patch long after a step up does not add to it.
  for (let k = 0; k < 6; k++) {
    for (let i = 0; i < SLOW_FRAMES; i++) q = stepQuality(q, 33);
    for (let i = 0; i < fastNeeded(q); i++) q = stepQuality(q, 16.7);
  }
  assert.equal(fastNeeded(q), FAST_FRAMES * 8);
  const late = { ...q, dpr: 1.5, sinceUp: FAST_FRAMES * 2, slow: SLOW_FRAMES - 1 };
  assert.equal(fastNeeded(stepQuality(late, 33)), FAST_FRAMES * 8, "not more than 8x");
  // Frames between fast and slow (20 ms) count for neither.
  let m = { ...initQuality(2), dpr: 1.25 };
  for (let i = 0; i < FAST_FRAMES * 2; i++) m = stepQuality(m, 20);
  assert.equal(m.dpr, 1.25);
});
