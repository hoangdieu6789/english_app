// Pitch tracker and intonation contour (lib/pitch.ts). Run: npm run test:pitch
import { test } from "node:test";
import assert from "node:assert/strict";
import { contourPath, isFlatter, quantile, smoothTrack, thinContour, toContour, trackPitch } from "../lib/pitch.ts";

const RATE = 16000;
// Phase-accumulated so a gliding pitch stays smooth.
function synth(hzAt, secs, shape = "sine", rate = RATE, amp = 0.3) {
  const out = new Float32Array(Math.round(rate * secs));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    phase += hzAt(i / rate) / rate;
    const p = phase - Math.floor(phase);
    out[i] = amp * (shape === "saw" ? 2 * p - 1 : Math.sin(2 * Math.PI * p));
  }
  return out;
}
const steady = (hz) => () => hz;
const voicedHz = (track) => Array.from(track.f0).filter((v) => v > 0);
const join = (...parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
let seed = 11;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

function assertWithin(track, hz, share = 0.02) {
  const v = voicedHz(track);
  assert.ok(v.length >= track.f0.length * 0.9, `most frames voiced (${v.length}/${track.f0.length})`);
  for (const f of v) assert.ok(Math.abs(f - hz) <= hz * share, `${f.toFixed(2)} Hz is within ${share * 100}% of ${hz}`);
}

for (const hz of [80, 110, 150, 220, 300, 390]) {
  test(`sine at ${hz} Hz is found within 2 %`, () => assertWithin(trackPitch(synth(steady(hz), 1), RATE), hz));
  test(`sawtooth at ${hz} Hz (strong harmonics) is found within 2 %`, () => assertWithin(trackPitch(synth(steady(hz), 1, "saw"), RATE), hz));
}

test("other sample rates (24 kHz Azure clip, 44.1 kHz, 48 kHz decode)", () => {
  for (const rate of [24000, 44100, 48000]) assertWithin(trackPitch(synth(steady(180), 1, "saw", rate), rate), 180);
});

test("silence and very quiet hiss are unvoiced", () => {
  assert.equal(voicedHz(trackPitch(new Float32Array(RATE), RATE)).length, 0);
  const hiss = Float32Array.from({ length: RATE }, () => 0.00005 * (2 * rand() - 1));
  assert.equal(voicedHz(trackPitch(hiss, RATE)).length, 0);
});

test("white noise is (almost) unvoiced", () => {
  const noise = Float32Array.from({ length: RATE }, () => 0.3 * (2 * rand() - 1));
  const t = trackPitch(noise, RATE);
  assert.ok(voicedHz(t).length <= t.f0.length * 0.05, `${voicedHz(t).length} of ${t.f0.length} noise frames voiced`);
});

test("silence around a tone: only the tone is voiced", () => {
  const t = trackPitch(join(new Float32Array(RATE / 2), synth(steady(200), 0.5), new Float32Array(RATE / 2)), RATE);
  const v = voicedHz(t);
  assert.ok(v.length >= 40 && v.length <= 56, `${v.length} voiced frames for 0.5 s`);
  const first = Array.from(t.f0).findIndex((x) => x > 0);
  assert.ok(Math.abs(first * t.hopSec - 0.5) < 0.05, `voicing starts near 0.5 s (${first * t.hopSec})`);
});

test("no octave errors: fundamental 6 dB under a strong 2nd harmonic", () => {
  const hz = 120;
  const x = Float32Array.from({ length: RATE }, (_, i) => 0.2 * Math.sin((2 * Math.PI * hz * i) / RATE) + 0.4 * Math.sin((2 * Math.PI * 2 * hz * i) / RATE + 0.3));
  assertWithin(trackPitch(x, RATE), hz);
});

test("no octave errors: low male voice is not doubled, high voice is not halved", () => {
  for (const hz of [78, 95, 350]) {
    const v = voicedHz(trackPitch(synth(steady(hz), 1, "saw"), RATE));
    assert.ok(v.every((f) => Math.abs(f / hz - 1) < 0.02), `${hz} Hz: no 2x / 0.5x frames`);
  }
});

test("a glide is followed (rising and falling intonation)", () => {
  // 120 -> 240 Hz over 1 s
  const at = (s) => 120 * 2 ** s;
  const t = trackPitch(synth(at, 1, "saw"), RATE);
  const frameCentre = (i) => (i * t.hopSec) + 0.02;
  let checked = 0;
  for (let i = 3; i < t.f0.length - 3; i++) {
    if (!t.f0[i]) continue;
    checked++;
    const want = at(frameCentre(i));
    assert.ok(Math.abs(t.f0[i] / want - 1) < 0.03, `frame ${i}: ${t.f0[i].toFixed(1)} vs ${want.toFixed(1)}`);
  }
  assert.ok(checked > 80);
});

test("smoothTrack folds a short octave jump and drops a 2-frame glitch", () => {
  const f0 = new Float32Array(40).fill(200);
  f0[10] = 400; // octave up
  f0[20] = 101; // octave down
  f0.fill(0, 30, 40);
  f0[35] = 180; // isolated glitch in silence
  f0[36] = 180;
  const s = smoothTrack(f0);
  assert.ok(Math.abs(s[10] - 200) < 1 && Math.abs(s[20] - 200) < 3);
  assert.equal(s[35], 0);
  assert.equal(s[36], 0);
});

test("contour: semitones from the median, trimmed to the voiced part", () => {
  const f0 = Float32Array.from([0, 0, 100, 200, 0, 400, 0, 0]);
  const c = toContour({ f0, hopSec: 0.01 });
  assert.equal(c.medianHz, 200);
  assert.deepEqual(c.st, [-12, 0, null, 12]);
  assert.equal(c.voiced, 3);
  assert.equal(toContour({ f0: new Float32Array(5), hopSec: 0.01 }).voiced, 0);
});

// Frames of `hz` (n frames), then `gap` unvoiced, ... as a 10 ms track.
const track = (...parts) => ({ f0: Float32Array.from(parts.flatMap(([hz, n]) => new Array(n).fill(hz))), hopSec: 0.01 });

test("contour: a long pause inside is shortened to 150 ms, a short one is kept", () => {
  const c = toContour(track([200, 20], [0, 80], [200, 20], [0, 10], [200, 20]));
  assert.equal(c.st.length, 20 + 15 + 20 + 10 + 20);
  assert.equal(c.st.filter((v) => v == null).length, 25);
  assert.equal(c.voiced, 60);
  // A different pause length gives the same time axis: two speakers line up.
  const other = toContour(track([200, 20], [0, 300], [200, 20], [0, 10], [200, 20]));
  assert.equal(other.st.length, c.st.length);
});

test("contour: a short hum (under 60 ms) before and after the sentence is left out", () => {
  // 40 ms hum at 300 Hz, pause, sentence at 150-160 Hz, pause, 50 ms hum.
  const c = toContour(track([300, 4], [0, 30], [150, 30], [160, 30], [0, 30], [300, 5]));
  assert.equal(c.st.length, 60, "starts and ends at the sentence");
  assert.equal(c.voiced, 60);
  assert.ok(c.medianHz >= 150 && c.medianHz <= 160, `median ${c.medianHz}`);
  assert.ok(c.rangeSt < 1.2, `the hum does not widen the range (${c.rangeSt})`);
  // A 60 ms run is long enough to count as speech.
  assert.equal(toContour(track([300, 6], [0, 5], [150, 30])).st.length, 6 + 5 + 30);
  // Short voiced bits between the edges stay (a short word is still speech).
  assert.equal(toContour(track([150, 30], [0, 5], [170, 3], [0, 5], [150, 30])).voiced, 63);
});

test("contour from audio: hum blip and a long pause", () => {
  const silence = (s) => new Float32Array(Math.round(RATE * s));
  const audio = join(synth(steady(300), 0.04, "saw"), silence(0.4), synth(steady(150), 0.5, "saw"), silence(0.8), synth(steady(170), 0.5, "saw"));
  const c = toContour(trackPitch(audio, RATE));
  // About 1 s of voice and at most 150 ms of gap (the 0.8 s pause is shortened).
  assert.ok(c.st.length <= 100 + 15 + 10, `contour of ${c.st.length} frames`);
  assert.ok(c.medianHz > 145 && c.medianHz < 175, `median ${c.medianHz}`);
  assert.ok(Math.max(...c.st.filter((v) => v != null)) < 6, "the 300 Hz hum (+11 st) is not in the contour");
});

test("trackPitch never reads past the end: the last frame needs W + tauMax + 1 samples", () => {
  // At 8 kHz (no decimation): W = 320, tauMax = ceil(8000 / 75) = 107.
  const x = (len) => synth(steady(200), len / 8000, "sine", 8000).subarray(0, len);
  assert.equal(trackPitch(x(320 + 107), 8000).f0.length, 0);
  assert.equal(trackPitch(x(320 + 107 + 1), 8000).f0.length, 1);
  assert.equal(trackPitch(x(320 + 107 + 80), 8000).f0.length, 1); // hop is 80 samples
  assert.equal(trackPitch(x(320 + 107 + 1 + 80), 8000).f0.length, 2);
  // A 1-frame track is dropped by smoothTrack (a run under 3 frames); with 11 frames the last
  // one, at the very end of the data, is a clean 200 Hz (no NaN from samples past the end).
  const t = trackPitch(x(320 + 107 + 1 + 800), 8000);
  assert.equal(t.f0.length, 11);
  const lastF = t.f0[t.f0.length - 1];
  assert.ok(Number.isFinite(lastF) && Math.abs(lastF - 200) < 4, `${lastF}`);
});

test("a male and a female voice with the same tune give the same contour", () => {
  const tune = (base) => (s) => base * 2 ** ((4 * Math.sin(2 * Math.PI * s)) / 12); // ±4 semitones
  const male = toContour(trackPitch(synth(tune(100), 1, "saw"), RATE));
  const female = toContour(trackPitch(synth(tune(210), 1, "saw"), RATE));
  assert.ok(Math.abs(male.rangeSt - female.rangeSt) < 0.5, `${male.rangeSt} vs ${female.rangeSt}`);
  assert.ok(male.rangeSt > 6 && male.rangeSt < 8.5, `range ${male.rangeSt}`);
  assert.equal(isFlatter(male, female), false);
});

test("isFlatter only when the learner's range is clearly smaller", () => {
  const c = (rangeSt, voiced = 100) => ({ st: [], voiced, medianHz: 150, rangeSt });
  assert.equal(isFlatter(c(8), c(3)), true);
  assert.equal(isFlatter(c(8), c(6)), false); // close enough: no judgement
  assert.equal(isFlatter(c(3), c(1.2)), false); // less than 2 semitones apart
  assert.equal(isFlatter(c(8), c(3, 5)), false); // too little voice to judge
  assert.equal(isFlatter(c(2, 100), c(8)), false); // wider than the sample: no judgement
});

test("contourPath breaks at gaps and spans the width", () => {
  const d = contourPath([0, 1, null, 2], 10, 30, (v) => 100 - v);
  assert.equal(d, "M10.0 100.0 L20.0 99.0 M40.0 98.0");
  assert.equal(contourPath([], 0, 10, (v) => v), "");
});

test("quantile", () => {
  assert.equal(quantile([3, 1, 2], 0.5), 2);
  assert.equal(quantile([0, 10], 0.9), 9);
  assert.equal(quantile([], 0.5), 0);
});

test("speed: 5 s of 16 kHz audio is tracked quickly", () => {
  const x = synth((s) => 150 * 2 ** ((3 * Math.sin(3 * s)) / 12), 5, "saw");
  trackPitch(x, RATE); // warm up
  const t0 = performance.now();
  trackPitch(x, RATE);
  const ms = performance.now() - t0;
  console.log(`# trackPitch, 5 s at 16 kHz: ${ms.toFixed(1)} ms`);
  assert.ok(ms < 500);
});

test("thinContour keeps gaps and averages buckets", () => {
  const st = [0, 2, null, null, 4, 6];
  assert.deepEqual(thinContour(st, 10), st);
  assert.deepEqual(thinContour(st, 3), [1, null, 5]);
  assert.equal(thinContour(new Array(1000).fill(1), 300).length, 300);
});
