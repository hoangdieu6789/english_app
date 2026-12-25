// Quiet-speech boost and silence trim (lib/audio-gain.ts). Run: npm run test:audio
import { test } from "node:test";
import assert from "node:assert/strict";
import { boostQuiet, hasSpeech, loudestBlockRms, trimSilence } from "../lib/audio-gain.ts";

const RATE = 16000;
const tone = (amp, secs = 1) => Float32Array.from({ length: Math.round(RATE * secs) }, (_, i) => amp * Math.sin((2 * Math.PI * 300 * i) / RATE));
const peak = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
let seed = 7;
const rand = () => {
  // mulberry32: a proper 32-bit PRNG (a plain LCG in JS doubles loses precision)
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const noise = (amp, secs) => Float32Array.from({ length: Math.round(RATE * secs) }, () => amp * 1.732 * (2 * rand() - 1)); // uniform, RMS ~= amp
const join = (...parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const plus = (a, b) => a.map((v, i) => v + b[i]);
// 1.5 s room noise, `speechSecs` of speech (tone + noise), 1.5 s room noise
function answer(speechAmp, noiseAmp, speechSecs = 1) {
  const lead = noise(noiseAmp, 1.5);
  const body = noise(noiseAmp, speechSecs).map((v, i) => v + speechAmp * Math.sin((2 * Math.PI * 300 * i) / RATE));
  const tail = noise(noiseAmp, 1.5);
  const out = new Float32Array(lead.length + body.length + tail.length);
  out.set(lead);
  out.set(body, lead.length);
  out.set(tail, lead.length + body.length);
  return out;
}

test("soft speech is raised to a normal level", () => {
  const soft = tone(0.0071); // block RMS ~0.005: quiet, but above the silence limit (0.004)
  const out = boostQuiet(soft, RATE);
  assert.ok(Math.abs(loudestBlockRms(out, 1600) - 0.125) < 0.002, "raised all the way to the target level");
  assert.ok(peak(out) <= 0.95);
  const verySoft = tone(0.0021); // RMS ~0.0015 (-56 dBFS): a whisper-quiet voice
  const vs = boostQuiet(verySoft, RATE);
  assert.ok(Math.abs(loudestBlockRms(vs, 1600) / loudestBlockRms(verySoft, 1600) - 40) < 0.02, "capped at +32 dB");
  const mid = boostQuiet(tone(0.05), RATE);
  assert.ok(Math.abs(loudestBlockRms(mid, 1600) - 0.125) < 0.002, "raised to the target level");
});

// Block levels as the recorder sees them (~85 ms blocks): `rmsOf(x)` per 1365-sample block.
const blocks = (x, size = 1365) => {
  const out = [];
  for (let s = 0; s + size <= x.length; s += size) {
    let sum = 0;
    for (let i = s; i < s + size; i++) sum += x[i] * x[i];
    out.push(Math.sqrt(sum / size));
  }
  return out;
};

test("hasSpeech: a quiet voice that stands out from a quiet room counts (was rejected before)", () => {
  // Measured case: soft speech peaking near 0.002 block RMS in a quiet room (~0.0003).
  const quiet = answer(0.0028, 0.0003, 2);
  assert.ok(Math.max(...blocks(quiet)) < 0.004, "below the old fixed limit");
  assert.equal(hasSpeech(blocks(quiet)), true);
  // A normal voice still counts, also in a noisy room.
  assert.equal(hasSpeech(blocks(answer(0.05, 0.01, 2))), true);
});

test("hasSpeech: a silent mic, steady noise, one click and digital silence do not count", () => {
  assert.equal(hasSpeech(blocks(noise(0.0015, 4))), false, "silent mic (measured ~0.0015)");
  assert.equal(hasSpeech(blocks(noise(0.003, 4))), false, "steady fan noise under the fixed limit");
  const click = join(noise(0.0003, 2), noise(0.003, 0.05), noise(0.0003, 2));
  assert.equal(hasSpeech(blocks(click)), false, "one click (one block) is not speech");
  assert.equal(hasSpeech(new Array(40).fill(0)), false, "digital silence");
  assert.equal(hasSpeech([]), false);
  // Leading digital silence (a mic still starting) is not taken as the room.
  const startGap = [0, 0, 0, ...blocks(noise(0.0015, 3))];
  assert.equal(hasSpeech(startGap), false);
  // Too quiet in absolute terms, even in a dead-silent room.
  assert.equal(hasSpeech(blocks(answer(0.0007, 0.00005, 2))), false, "under -62 dBFS");
  // A mouse press + release 100 ms apart, and typing (short key clicks), in a quiet room.
  const tick = () => noise(0.006, 0.01);
  const mouse = join(noise(0.0003, 2), tick(), noise(0.0003, 0.1), tick(), noise(0.0003, 2));
  assert.equal(hasSpeech(blocks(mouse)), false, "mouse press + release");
  const typing = join(noise(0.0003, 1), ...Array.from({ length: 10 }, () => join(tick(), noise(0.0003, 0.18))), noise(0.0003, 1));
  assert.equal(hasSpeech(blocks(typing)), false, "ten key presses");
});

test("hasSpeech: a short soft word with some room around it counts", () => {
  const word = join(noise(0.0003, 0.3), answer(0.0028, 0.0003, 0.4).subarray(Math.round(RATE * 1.5), Math.round(RATE * 1.9)), noise(0.0003, 0.4));
  assert.equal(hasSpeech(blocks(word)), true);
});

test("one click does not stop the boost, and nothing goes past the limit", () => {
  const clicky = tone(0.02);
  clicky[100] = 0.5;
  const out = boostQuiet(clicky, RATE);
  assert.ok(Math.abs(out[4000] / clicky[4000]) > 5, "quiet speech is still boosted");
  assert.ok(peak(out) <= 0.95 + 1e-6, "the click is clamped");
});

test("a real click or knock (several ms) inside quiet speech does not cancel the boost", () => {
  const speech = plus(noise(0.0015, 1), tone(0.0075, 1)); // block RMS ~0.0055
  const knock = Float32Array.from({ length: 96 }, (_, k) => 0.5 * Math.exp(-k / 25));
  speech.set(plus(speech.subarray(15000, 15096), knock), 15000); // 6 ms knock near the end
  const out = boostQuiet(speech, RATE);
  const gain = loudestBlockRms(out.subarray(0, 8000), 1600) / loudestBlockRms(speech.subarray(0, 8000), 1600);
  assert.ok(gain > 15, `gain ${gain.toFixed(1)}: quiet speech still raised about 16x`);
  assert.ok(peak(out) <= 0.95 + 1e-6);
});

test("one-word answers: a normal word is not boosted into clipping, a quiet one is raised cleanly", () => {
  // speech-like word: 140 Hz voice with harmonics under a syllable envelope, scaled to `level` RMS
  const word = (level, secs) => {
    const n = Math.round(RATE * secs);
    const x = Float32Array.from({ length: n }, (_, i) => {
      const t = i / RATE;
      const env = Math.sin((Math.PI * i) / n) ** 0.7;
      return env * (Math.sin(2 * Math.PI * 140 * t) + 0.6 * Math.sin(2 * Math.PI * 280 * t) + 0.4 * Math.sin(2 * Math.PI * 420 * t));
    });
    const now = Math.sqrt(x.reduce((s, v) => s + v * v, 0) / n);
    return x.map((v) => (v * level) / now);
  };
  for (const [level, secs] of [[0.1, 0.2], [0.05, 0.2], [0.1, 0.3], [0.02, 0.3], [0.006, 0.2]]) {
    const w = word(level, secs);
    const clip = join(noise(0.0015, 1.2), plus(noise(0.0015, secs), w), noise(0.0015, 1.2));
    const out = boostQuiet(trimSilence(clip, RATE), RATE);
    const clamped = out.filter((v) => Math.abs(v) >= 0.95 - 1e-6).length;
    assert.ok(clamped / w.length < 0.01, `word ${level} RMS, ${secs} s: ${((100 * clamped) / w.length).toFixed(1)}% clamped`);
    const gain = peak(out) / peak(clip);
    if (level >= 0.1) assert.ok(gain < 1.5, `normal word ${level} RMS, ${secs} s: gain ${gain.toFixed(1)}, should be about 1`);
    if (level <= 0.02) assert.ok(gain > 3, `quiet word ${level} RMS, ${secs} s: gain ${gain.toFixed(1)} should be a real boost`);
  }
});

test("loud audio, silence, empty and NaN input are left alone", () => {
  const loud = tone(0.3);
  assert.equal(boostQuiet(loud, RATE), loud);
  const zeros = new Float32Array(RATE);
  assert.equal(boostQuiet(zeros, RATE), zeros);
  assert.equal(boostQuiet(new Float32Array(0), RATE).length, 0);
  const nan = new Float32Array(10).fill(NaN);
  assert.equal(boostQuiet(nan, RATE), nan);
  const x = tone(0.02);
  const before = x[123];
  boostQuiet(x, RATE);
  assert.equal(x[123], before, "input array is not changed");
});

test("room noise before and after quiet speech is cut before the boost", () => {
  for (const [speechAmp, noiseAmp] of [[0.03, 0.0015], [0.0071, 0.0015], [0.04, 0.002]]) {
    const trimmed = trimSilence(answer(speechAmp, noiseAmp), RATE);
    const secs = trimmed.length / RATE;
    // 1 s of speech + up to 0.25 s pad on each side (one 20 ms frame of slack)
    assert.ok(secs >= 0.99 && secs <= 1.55, `speech ${speechAmp} / noise ${noiseAmp}: kept ${secs.toFixed(2)} s of 4 s`);
  }
});

test("a quiet first word in a noisy room is kept (never stricter than the backend trim)", () => {
  // noise RMS 0.004; first word RMS 0.01 at 1.0-1.3 s; loud speech RMS 0.1 at 2.0-4.0 s; 5 s
  const word = plus(noise(0.004, 0.3), tone(0.01 * Math.SQRT2, 0.3));
  const loud = plus(noise(0.004, 2), tone(0.1 * Math.SQRT2, 2));
  const clip = join(noise(0.004, 1), word, noise(0.004, 0.7), loud, noise(0.004, 1));
  const secs = trimSilence(clip, RATE).length / RATE;
  assert.ok(secs >= 3.4, `kept ${secs.toFixed(2)} s: must start at the first word (about 0.75 s)`);
});

test("loud room: quieter syllables next to louder ones are kept", () => {
  // 12 short syllables (150 ms, sharp envelope) ~9 dB over room noise (RMS 0.004); only the
  // 3 loud ones in the middle make a 60 ms run, the others cross the limit for 1-2 frames.
  const levels = [1, 1, 1, 1, 1, 1, 3, 3, 3, 1, 1, 1];
  const syl = Math.round(RATE * 0.15);
  const speech = Float32Array.from({ length: syl * levels.length }, (_, i) => {
    const env = Math.sin((Math.PI * (i % syl)) / syl) ** 4;
    return 0.017 * levels[Math.floor(i / syl)] * env * Math.sin((2 * Math.PI * 160 * i) / RATE);
  });
  const clip = join(noise(0.004, 1.5), plus(noise(0.004, 1.8), speech), noise(0.004, 1.5));
  const secs = trimSilence(clip, RATE).length / RATE;
  assert.ok(secs >= 1.8 && secs < 2.5, `kept ${secs.toFixed(2)} s: the whole 1.8 s answer plus padding`);
});

test("a click in the lead-in is not taken for speech", () => {
  const click = new Float32Array(RATE * 0.01).fill(0.3);
  const clip = join(noise(0.0015, 0.2), plus(noise(0.0015, 0.01), click), noise(0.0015, 1.29), plus(noise(0.0015, 2), tone(0.01, 2)), noise(0.0015, 1.5));
  const secs = trimSilence(clip, RATE).length / RATE;
  assert.ok(secs <= 2.6, `kept ${secs.toFixed(2)} s: only the 2 s of speech plus padding`);
});

test("trim leaves alone: steady sound, pure noise, very short clips, little to cut", () => {
  const steady = tone(0.05, 2);
  assert.equal(trimSilence(steady, RATE), steady, "nothing stands out from a steady signal");
  const room = noise(0.002, 3);
  assert.equal(trimSilence(room, RATE), room, "room noise only: left for the backend / Azure");
  const short = tone(0.05, 0.03);
  assert.equal(trimSilence(short, RATE), short);
  const littleToCut = answer(0.05, 0.001, 1).subarray(RATE * 1.4, RATE * 2.6);
  assert.equal(trimSilence(littleToCut, RATE), littleToCut, "under 0.3 s to save: unchanged");
});
