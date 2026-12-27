// Band helpers (lib/band.ts). The old copies are kept here verbatim to prove the shared
// helpers give the same output. Run: node --test scripts/band.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { bandColor, formatBand, formatHalfBand } from "../lib/band.ts";
import { SCORE_AMBER, SCORE_GREEN, SCORE_RED } from "../lib/score-color.ts";

// Former copies: rubric-panel / mock-test / live-practice bandColor (SCORE_* tokens),
// app/progress bandColor (CSS vars), rubric-panel formatBand, lib/mock-test formatBand,
// app/progress + app/dashboard formatBand (rounded to half).
const oldBandColorScore = (band) => (band >= 7 ? SCORE_GREEN : band >= 5 ? SCORE_AMBER : SCORE_RED);
const oldBandColorVars = (band) => (band >= 7 ? "var(--ds-success)" : band >= 5 ? "var(--ds-warning)" : "var(--ds-danger)");
const oldRubricFormat = (band) => (Number.isInteger(band) ? `${band}.0` : band.toFixed(1));
const oldMockFormat = (band) => band.toFixed(1);
const oldHalfFormat = (b) => (Math.round(b * 2) / 2).toFixed(1);

const samples = [];
for (let i = 0; i <= 900; i++) samples.push(i / 100);
samples.push(-1, 4.25, 4.75, 6.249, 6.25, 6.75, 8.999, 9.5, 10);

test("bandColor matches every former copy", () => {
  for (const b of samples) {
    assert.equal(bandColor(b), oldBandColorScore(b), `band ${b}`);
    assert.equal(bandColor(b), oldBandColorVars(b), `band ${b}`);
  }
  assert.equal(bandColor(7), SCORE_GREEN);
  assert.equal(bandColor(6.5), SCORE_AMBER);
  assert.equal(bandColor(4.5), SCORE_RED);
});

test("formatBand matches the rubric panel and lib/mock-test copies", () => {
  for (const b of samples) {
    assert.equal(formatBand(b), oldMockFormat(b), `band ${b}`);
    assert.equal(formatBand(b), oldRubricFormat(b), `band ${b}`);
  }
  assert.equal(formatBand(6), "6.0");
  assert.equal(formatBand(6.5), "6.5");
});

test("formatHalfBand matches the progress and dashboard copies", () => {
  for (const b of samples) assert.equal(formatHalfBand(b), oldHalfFormat(b), `band ${b}`);
  assert.equal(formatHalfBand(6.3), "6.5");
  assert.equal(formatHalfBand(6.2), "6.0");
  assert.equal(formatHalfBand(6.25), "6.5");
});
