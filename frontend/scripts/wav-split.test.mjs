// Cutting the Part 2 talk into Azure-sized pieces (lib/wav-split.ts). Run: npm run test:mock-test
import { test } from "node:test";
import assert from "node:assert/strict";
import { cutPoints, encodePcmWav, readWav, splitWav } from "../lib/wav-split.ts";

const RATE = 16000;

// "Speech" (a loud tone) with short pauses (silence) at the given seconds.
function talk(seconds, pauses = []) {
  const s = new Int16Array(Math.round(seconds * RATE));
  for (let i = 0; i < s.length; i++) s[i] = Math.round(8000 * Math.sin(i / 5));
  for (const p of pauses) s.fill(0, Math.round(p * RATE), Math.round((p + 0.3) * RATE));
  return s;
}

test("audio that fits is not cut", () => {
  assert.deepEqual(cutPoints(talk(55), RATE, 55), []);
  assert.deepEqual(cutPoints(talk(10), RATE, 55), []);
});

test("two minutes: three pieces of about 40 s, none over 55 s", () => {
  const samples = talk(120);
  const cuts = cutPoints(samples, RATE, 55);
  assert.equal(cuts.length, 2);
  const bounds = [0, ...cuts, samples.length];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const secs = (bounds[i + 1] - bounds[i]) / RATE;
    assert.ok(secs <= 55, `piece ${i} is ${secs}s`);
    assert.ok(secs >= 30, `piece ${i} is only ${secs}s`);
  }
});

test("a cut moves into the nearest pause", () => {
  // 70 s: planned cut at 35 s; there is a pause at 37.0–37.3 s.
  const cuts = cutPoints(talk(70, [37]), RATE, 55);
  assert.equal(cuts.length, 1);
  const at = cuts[0] / RATE;
  assert.ok(at >= 37 && at <= 37.3, `cut at ${at}s`);
});

test("a pause too far away is not used if a piece would be too long", () => {
  // 100 s, pause at 10 s only: the first piece must still end by 55 s and the rest fit too.
  const samples = talk(100, [10]);
  const cuts = cutPoints(samples, RATE, 55);
  assert.equal(cuts.length, 1);
  assert.ok(cuts[0] / RATE <= 55);
  assert.ok((samples.length - cuts[0]) / RATE <= 55);
});

test("worst case length: every piece fits", () => {
  for (const secs of [55.01, 56, 109.9, 110.5, 119, 120, 164]) {
    const samples = talk(secs, [20, 41, 60, 80, 100]);
    const bounds = [0, ...cutPoints(samples, RATE, 55), samples.length];
    assert.equal(bounds.length - 1, Math.ceil(secs / 55), `${secs}s`);
    for (let i = 0; i + 1 < bounds.length; i++) {
      assert.ok(bounds[i + 1] > bounds[i]);
      assert.ok((bounds[i + 1] - bounds[i]) / RATE <= 55, `${secs}s piece ${i}`);
    }
  }
});

test("WAV round trip and split keep every sample", () => {
  const samples = talk(80, [41]);
  const wav = encodePcmWav(samples, RATE);
  const back = readWav(wav);
  assert.equal(back.sampleRate, RATE);
  assert.deepEqual(back.samples, samples);
  const pieces = splitWav(wav, 55);
  assert.equal(pieces.length, 2);
  const joined = pieces.flatMap((p) => Array.from(readWav(p.wav).samples));
  assert.equal(joined.length, samples.length);
  assert.ok(Math.abs(pieces[0].seconds + pieces[1].seconds - 80) < 1e-6);
  assert.deepEqual(Int16Array.from(joined), samples);
});

test("a WAV it cannot read is sent whole", () => {
  const junk = new ArrayBuffer(100);
  assert.equal(readWav(junk), null);
  const pieces = splitWav(junk, 55);
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0].wav, junk);
});
