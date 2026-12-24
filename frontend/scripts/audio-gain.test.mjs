// Quiet-speech boost (lib/audio-gain.ts). Run: npm run test:audio
import { test } from "node:test";
import assert from "node:assert/strict";
import { boostQuiet, loudestBlockRms } from "../lib/audio-gain.ts";

const RATE = 16000;
const tone = (amp, secs = 1) => Float32Array.from({ length: RATE * secs }, (_, i) => amp * Math.sin((2 * Math.PI * 300 * i) / RATE));
const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

test("soft speech is raised to a normal level", () => {
  const soft = tone(0.0071); // block RMS ~0.005: quiet, but above the silence limit (0.004)
  const out = boostQuiet(soft, RATE);
  assert.ok(Math.abs(loudestBlockRms(out, 1600) / loudestBlockRms(soft, 1600) - 16) < 0.01, "capped at +24 dB");
  const mid = boostQuiet(tone(0.05), RATE);
  assert.ok(Math.abs(loudestBlockRms(mid, 1600) - 0.125) < 0.002, "raised to the target level");
});

test("loud audio and silence are left alone, nothing clips", () => {
  const loud = tone(0.3);
  assert.equal(boostQuiet(loud, RATE), loud, "already loud: same array back");
  const zeros = new Float32Array(RATE);
  assert.equal(boostQuiet(zeros, RATE), zeros);
  assert.equal(boostQuiet(new Float32Array(0), RATE).length, 0);

  // quiet speech with one loud click: the click must not clip after the boost
  const clicky = tone(0.02);
  clicky[100] = 0.5;
  assert.ok(peak(boostQuiet(clicky, RATE)) <= 0.95 + 1e-6);
});

test("does not change the input array", () => {
  const x = tone(0.02);
  const before = x[123];
  boostQuiet(x, RATE);
  assert.equal(x[123], before);
});
