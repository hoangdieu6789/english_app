// Fluency chips (lib/fluency.ts). Run: npm run test:fluency
import { test } from "node:test";
import assert from "node:assert/strict";
import { fluencyChips, rateLabel, showFluency } from "../lib/fluency.ts";

const stats = (over = {}) => ({
  words: 60,
  speakingSeconds: 30,
  wordsPerMinute: 120,
  fillerCount: 1,
  repetitions: 0,
  longPauses: 0,
  midSentencePauses: 1,
  ...over,
});
const brief = (chips) => chips.map((c) => `${c.id}:${c.value}${c.label ? `/${c.label}` : ""}:${c.tone}`).join(" ");

test("rate label: below 110 slow, 110-160 good, above 160 fast", () => {
  assert.equal(rateLabel(80), "slow");
  assert.equal(rateLabel(109.9), "slow");
  assert.equal(rateLabel(110), "good");
  assert.equal(rateLabel(160), "good");
  assert.equal(rateLabel(160.1), "fast");
  assert.equal(rateLabel(210), "fast");
});

test("a normal answer shows all four chips", () => {
  assert.equal(brief(fluencyChips(stats())), "rate:120/good:good fillers:1:good longPauses:0:good midPauses:1:good");
});

test("slow speech with many pauses turns the chips amber (per minute of speech)", () => {
  const f = stats({ wordsPerMinute: 92.4, fillerCount: 5, longPauses: 2, midSentencePauses: 6 }); // 30 s: 10, 4, 12 per minute
  assert.equal(brief(fluencyChips(f)), "rate:92/slow:warn fillers:5:warn longPauses:2:warn midPauses:6:warn");
  // the same counts in a 2-minute answer are fine
  const long = stats({ speakingSeconds: 120, words: 240, fillerCount: 5, longPauses: 2, midSentencePauses: 6 });
  assert.equal(brief(fluencyChips(long)), "rate:120/good:good fillers:5:good longPauses:2:good midPauses:6:good");
  assert.equal(fluencyChips(stats({ wordsPerMinute: 175 }))[0].tone, "warn");
});

test("fillers not measured (whisper transcript): no filler chip", () => {
  assert.equal(brief(fluencyChips(stats({ fillerCount: null }))), "rate:120/good:good longPauses:0:good midPauses:1:good");
});

test("too short or missing: no fluency row", () => {
  for (const f of [null, undefined, stats({ words: 9 }), stats({ speakingSeconds: 2.5 }), stats({ wordsPerMinute: 0 })]) {
    assert.equal(showFluency(f), false);
    assert.deepEqual(fluencyChips(f), []);
  }
  assert.equal(showFluency(stats({ words: 10, speakingSeconds: 4 })), true);
});
