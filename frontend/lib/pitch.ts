// Pitch (F0) of speech, for the intonation chart on the Practice page ("Compare with the sample").
// Pure functions, no browser APIs and no imports, so node tests can run them
// (scripts/pitch.test.mjs, npm run test:pitch).
//
// Method: YIN (de Cheveigné & Kawahara, 2002) on audio cut down to about 8 kHz (enough for
// 75–400 Hz and four times less work), 40 ms frames every 10 ms. A frame is voiced when it is
// loud enough and clearly periodic. Then short octave jumps are folded back and a median filter
// smooths the line.

export type PitchOptions = {
  /** Lowest and highest pitch searched (Hz). */
  minHz?: number;
  maxHz?: number;
  /** Frame length and hop (seconds). */
  frameSec?: number;
  hopSec?: number;
  /** YIN dip threshold: the first lag whose normalised difference falls under it is the period. */
  threshold?: number;
  /** A frame whose best normalised difference stays above this is not periodic (unvoiced). */
  voicing?: number;
  /** Median filter width in frames (odd). */
  smooth?: number;
};

export type PitchTrack = {
  /** F0 in Hz per frame; 0 = unvoiced (silence, noise, breath). */
  f0: Float32Array;
  /** Seconds between frames. */
  hopSec: number;
};

const DEFAULTS: Required<PitchOptions> = {
  minHz: 75,
  maxHz: 400,
  frameSec: 0.04,
  hopSec: 0.01,
  threshold: 0.15,
  voicing: 0.3,
  smooth: 5,
};

// Rate the tracker works at (Nyquist 4 kHz: far above 400 Hz, and the harmonics that
// make YIN robust are kept).
const WORK_RATE = 8000;
// Frames quieter than this share of the loud part of the clip (−30 dB) are unvoiced.
const QUIET_SHARE = 0.03;
// Under this RMS a frame is silence whatever the rest of the clip is.
const SILENCE_RMS = 1e-4;

/** Low-pass (windowed sinc) and keep every `factor`-th sample. */
function decimate(data: Float32Array, factor: number): Float32Array {
  if (factor <= 1) return data;
  const cutoff = 0.45 / factor; // of the input rate
  const half = 4 * factor;
  const taps = new Float32Array(2 * half + 1);
  let sum = 0;
  for (let k = -half; k <= half; k++) {
    const x = 2 * cutoff * k;
    const sinc = k === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.54 + 0.46 * Math.cos((Math.PI * k) / half); // Hamming
    taps[k + half] = sinc * w;
    sum += sinc * w;
  }
  for (let k = 0; k < taps.length; k++) taps[k] /= sum;
  const out = new Float32Array(Math.floor(data.length / factor));
  for (let i = 0; i < out.length; i++) {
    const c = i * factor;
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const j = c + k;
      if (j >= 0 && j < data.length) acc += data[j] * taps[k + half];
    }
    out[i] = acc;
  }
  return out;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Value at share q (0–1) of the sorted values (linear between neighbours). */
export function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const at = Math.min(s.length - 1, Math.max(0, q * (s.length - 1)));
  const lo = Math.floor(at);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo] + (s[hi] - s[lo]) * (at - lo);
}

/** F0 of mono PCM samples (any sample rate). */
export function trackPitch(samples: Float32Array, sampleRate: number, options: PitchOptions = {}): PitchTrack {
  const o = { ...DEFAULTS, ...options };
  const factor = Math.max(1, Math.floor(sampleRate / WORK_RATE));
  const x = decimate(samples, factor);
  const rate = sampleRate / factor;
  const W = Math.round(o.frameSec * rate);
  const hop = Math.max(1, Math.round(o.hopSec * rate));
  const tauMin = Math.max(2, Math.floor(rate / o.maxHz));
  const tauMax = Math.ceil(rate / o.minHz);
  // d(tau) is computed up to tauMax + 1 (for the parabolic step), so a frame reads samples
  // s .. s + W - 1 + tauMax + 1: the last frame needs W + tauMax + 1 samples from its start.
  const n = x.length >= W + tauMax + 1 ? Math.floor((x.length - W - tauMax - 1) / hop) + 1 : 0;
  const f0 = new Float32Array(n);
  if (!n) return { f0, hopSec: hop / rate };

  // Loudness per frame, and the gate from the loud part of the clip.
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let e = 0;
    const s = f * hop;
    for (let j = 0; j < W; j++) e += x[s + j] * x[s + j];
    rms[f] = Math.sqrt(e / W);
  }
  const loud = quantile(Array.from(rms), 0.95);
  const gate = Math.max(SILENCE_RMS, loud * QUIET_SHARE);

  const d = new Float64Array(tauMax + 2);
  for (let f = 0; f < n; f++) {
    if (rms[f] < gate) continue;
    const s = f * hop;
    // Difference function d(tau) and its cumulative mean normalised form d'(tau).
    let running = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      let acc = 0;
      for (let j = 0; j < W; j++) {
        const diff = x[s + j] - x[s + j + tau];
        acc += diff * diff;
      }
      running += acc;
      d[tau] = running > 0 ? (acc * tau) / running : 1;
    }
    // The first dip under the threshold (then down to its bottom) avoids picking a multiple of
    // the period (octave too low); the global minimum is the fallback.
    let best = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < o.threshold) {
        while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      let min = Infinity;
      for (let tau = tauMin; tau <= tauMax; tau++) {
        if (d[tau] < min) {
          min = d[tau];
          best = tau;
        }
      }
      if (min > o.voicing) continue;
    }
    // Parabolic interpolation around the dip for a sub-sample period.
    let period = best;
    if (best > 1 && best < tauMax + 1) {
      const a = d[best - 1];
      const b = d[best];
      const c = d[best + 1];
      const den = a - 2 * b + c;
      if (den > 0) period = best + (0.5 * (a - c)) / den;
    }
    const hz = rate / period;
    if (hz >= o.minHz * 0.97 && hz <= o.maxHz * 1.03) f0[f] = hz;
  }
  return { f0: smoothTrack(f0, o.smooth), hopSec: hop / rate };
}

/** Folds short octave jumps back, drops voiced bits shorter than 30 ms, then a median filter
 * over voiced frames (unvoiced frames stay 0). */
export function smoothTrack(f0: Float32Array, width = 5): Float32Array {
  const n = f0.length;
  const out = Float32Array.from(f0);
  // 1. Octave fold against the median of the voiced frames around (±11 frames = ~110 ms).
  for (let i = 0; i < n; i++) {
    if (!f0[i]) continue;
    const near: number[] = [];
    for (let j = Math.max(0, i - 11); j <= Math.min(n - 1, i + 11); j++) if (f0[j]) near.push(f0[j]);
    if (near.length < 5) continue;
    const m = median(near);
    const r = f0[i] / m;
    if (r > 1.7 && r < 2.35) out[i] = f0[i] / 2;
    else if (r < 0.59 && r > 0.42) out[i] = f0[i] * 2;
  }
  // 2. A voiced run shorter than 3 frames is a glitch.
  for (let i = 0; i < n; ) {
    if (!out[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && out[j]) j++;
    if (j - i < 3) out.fill(0, i, j);
    i = j;
  }
  // 3. Median filter inside each voiced run.
  const half = Math.max(0, Math.floor(width / 2));
  if (!half) return out;
  const res = Float32Array.from(out);
  for (let i = 0; i < n; i++) {
    if (!out[i]) continue;
    const win: number[] = [];
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) if (out[j]) win.push(out[j]);
    res[i] = median(win);
  }
  return res;
}

export type Contour = {
  /** Semitones relative to the speaker's median pitch, from the first to the last voiced frame;
   * null = an unvoiced gap (the line breaks). */
  st: (number | null)[];
  /** Number of voiced frames. */
  voiced: number;
  /** Median pitch (Hz) of the voiced frames, 0 when none. */
  medianHz: number;
  /** Pitch range in semitones: 90th minus 10th percentile (outliers left out). */
  rangeSt: number;
};

export type ContourOptions = {
  /** An unvoiced gap inside the contour longer than this (seconds) is shortened to it, so a
   * pause between words does not stretch the time axis (the two speakers pause differently). */
  maxGapSec?: number;
  /** The contour starts and ends at a voiced run at least this long (seconds): a short hum,
   * click or breath before or after the sentence is left out. When no run is that long, the
   * first and last voiced frames are used. */
  minEdgeSec?: number;
};

/** First and last frame (inclusive) of the contour: the first and last voiced run of at least
 * minRun frames, or the first and last voiced frame when no run is that long. */
function contourEdges(hz: number[], minRun: number): [number, number] {
  const runs: [number, number][] = [];
  for (let i = 0; i < hz.length; ) {
    if (!(hz[i] > 0)) {
      i++;
      continue;
    }
    let j = i;
    while (j < hz.length && hz[j] > 0) j++;
    runs.push([i, j - 1]);
    i = j;
  }
  const long = runs.filter(([a, b]) => b - a + 1 >= minRun);
  const use = long.length ? long : runs;
  return [use[0][0], use[use.length - 1][1]];
}

/** The track as a contour that two speakers can share one chart with: voiced part only (silence
 * and short hums before and after dropped, long pauses inside shortened) and semitones relative
 * to the speaker's own median, so a low and a high voice line up. */
export function toContour(track: PitchTrack, options: ContourOptions = {}): Contour {
  const { maxGapSec = 0.15, minEdgeSec = 0.06 } = options;
  const hz = Array.from(track.f0);
  if (!hz.some((v) => v > 0)) return { st: [], voiced: 0, medianHz: 0, rangeSt: 0 };
  const hop = track.hopSec > 0 ? track.hopSec : 0.01;
  const [first, last] = contourEdges(hz, Math.max(1, Math.round(minEdgeSec / hop)));
  const maxGap = Math.max(1, Math.round(maxGapSec / hop));
  // Keep the frames between the edges, but at most maxGap frames of each unvoiced gap.
  const kept: number[] = [];
  let gap = 0;
  for (let i = first; i <= last; i++) {
    if (hz[i] > 0) {
      gap = 0;
      kept.push(hz[i]);
    } else if (++gap <= maxGap) kept.push(0);
  }
  const voicedHz = kept.filter((v) => v > 0);
  const med = median(voicedHz);
  const st = kept.map((v) => (v > 0 ? 12 * Math.log2(v / med) : null));
  const sts = voicedHz.map((v) => 12 * Math.log2(v / med));
  return { st, voiced: voicedHz.length, medianHz: med, rangeSt: quantile(sts, 0.9) - quantile(sts, 0.1) };
}

/** Fewer voiced frames than this (0.2 s) is too little to draw or compare. */
export const MIN_VOICED = 20;

/** True only when the learner's range is clearly smaller than the sample's: under 60 % of it
 * and at least 2 semitones less. Otherwise the chart makes no judgement. */
export function isFlatter(sample: Contour, learner: Contour): boolean {
  if (sample.voiced < MIN_VOICED || learner.voiced < MIN_VOICED) return false;
  return learner.rangeSt < sample.rangeSt * 0.6 && sample.rangeSt - learner.rangeSt >= 2;
}

/** SVG path of a contour stretched over [x0, x0 + width]; a gap starts a new segment.
 * y maps semitones to the chart. */
export function contourPath(st: (number | null)[], x0: number, width: number, y: (v: number) => number): string {
  if (!st.length) return "";
  const step = st.length > 1 ? width / (st.length - 1) : 0;
  let d = "";
  let pen = false;
  st.forEach((v, i) => {
    if (v == null) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${(x0 + i * step).toFixed(1)} ${y(v).toFixed(1)} `;
    pen = true;
  });
  return d.trim();
}

/** At most `max` points for drawing: each point is the mean of the voiced frames in its bucket,
 * null when the bucket has none (a gap stays a gap). */
export function thinContour(st: (number | null)[], max: number): (number | null)[] {
  if (st.length <= max) return st;
  const out: (number | null)[] = [];
  for (let b = 0; b < max; b++) {
    const from = Math.floor((b * st.length) / max);
    const to = Math.floor(((b + 1) * st.length) / max);
    let sum = 0;
    let n = 0;
    for (let i = from; i < to; i++) {
      const v = st[i];
      if (v != null) {
        sum += v;
        n++;
      }
    }
    out.push(n ? sum / n : null);
  }
  return out;
}
