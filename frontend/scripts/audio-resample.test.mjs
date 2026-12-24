// Recorder resampling (lib/audio-resample.ts). Run: npm run test:audio
import { test } from "node:test";
import assert from "node:assert/strict";
import { resample } from "../lib/audio-resample.ts";

const tone = (hz, rate, secs = 1, amp = 0.1) => Float32Array.from({ length: rate * secs }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
// RMS in dB, skipping the edges where the filter runs past the ends of the audio
const db = (y) => {
  const edge = 200;
  let s = 0;
  for (let i = edge; i < y.length - edge; i++) s += y[i] * y[i];
  return 10 * Math.log10(s / (y.length - 2 * edge));
};

for (const from of [48000, 44100]) {
  test(`${from} Hz -> 16 kHz: speech band kept, noise above 8 kHz removed`, () => {
    const voice = tone(1000, from);
    const out = resample(voice, from, 16000);
    assert.equal(out.length, 16000);
    assert.ok(Math.abs(db(out) - db(voice)) < 0.5, "a 1 kHz tone keeps its level");
    assert.ok(Math.abs(db(resample(tone(5000, from), from, 16000)) - db(voice)) < 1, "5 kHz is still in the pass band");

    // 12 kHz cannot exist at 16 kHz; unfiltered it would fold down to 4 kHz, into the speech band.
    for (const hz of [9000, 12000, 15000]) {
      const left = db(resample(tone(hz, from), from, 16000)) - db(tone(hz, from));
      assert.ok(left < -50, `${hz} Hz must be cut by > 50 dB, got ${left.toFixed(1)} dB`);
    }
  });
}

test("edges are not faded, and tiny or odd-rate inputs work", () => {
  const dc = resample(new Float32Array(4800).fill(0.5), 48000, 16000);
  assert.ok(Math.abs(dc[0] - 0.5) < 1e-4 && Math.abs(dc[dc.length - 1] - 0.5) < 1e-4, "first and last samples keep the level");
  for (const n of [0, 1, 2, 5]) {
    const out = resample(new Float32Array(n).fill(0.25), 48000, 16000);
    assert.equal(out.length, Math.round(n / 3));
    assert.ok(out.every((v) => Number.isFinite(v)));
  }
  const hi = resample(tone(1000, 96000), 96000, 16000);
  assert.equal(hi.length, 16000);
  assert.ok(Math.abs(db(hi) - db(tone(1000, 96000))) < 0.5, "96 kHz mic keeps the level");
});

test("same rate returns the input; upsampling still interpolates", () => {
  const x = tone(440, 16000);
  assert.equal(resample(x, 16000, 16000), x);
  const up = resample(Float32Array.from([0, 1]), 8000, 16000);
  assert.deepEqual(Array.from(up), [0, 0.5, 1, 1]);
});

test("a 55 s answer resamples fast enough to run on stop", () => {
  const x = new Float32Array(48000 * 55).map(() => Math.random() - 0.5);
  const t = performance.now();
  resample(x, 48000, 16000);
  const ms = performance.now() - t;
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
});
