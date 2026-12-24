// Sample-rate conversion for the microphone recorder (pure functions, no browser APIs,
// so the tests can run them in Node).

// Pass band of the low-pass filter used when downsampling, as a share of the new Nyquist
// frequency (16 kHz -> 8 kHz Nyquist -> 7 kHz cut). Speech for recognition sits well under it.
const CUTOFF_SHARE = 0.875;
// Filter length per unit of the rate ratio (48 kHz -> 16 kHz = ratio 3 -> 97 taps).
const TAPS_PER_RATIO = 32;

/**
 * Converts mono PCM from one sample rate to another. Downsampling first removes everything
 * above the new Nyquist frequency (windowed-sinc low-pass): without that, noise above 8 kHz
 * (fans, hiss, street noise) folds back into the speech band of a 16 kHz recording and makes
 * the speech harder to recognise.
 */
export function resample(data: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return data;
  const ratio = fromRate / toRate;
  const newLength = Math.round(data.length / ratio);
  const result = new Float32Array(newLength);
  const at = ratio > 1 ? lowPassAt(data, lowPassTaps((CUTOFF_SHARE * toRate) / 2 / fromRate, ratio)) : (i: number) => data[i];
  for (let i = 0; i < newLength; i++) {
    const srcIndex = i * ratio;
    const lower = Math.floor(srcIndex);
    const upper = Math.min(lower + 1, data.length - 1);
    const frac = srcIndex - lower;
    // Integer ratios (48 kHz -> 16 kHz) land on whole samples: one filter sum is enough.
    result[i] = frac < 1e-9 ? at(lower) : at(lower) * (1 - frac) + at(upper) * frac;
  }
  return result;
}

/** Blackman-windowed sinc low-pass; cutoff is in cycles per sample (0–0.5). Sums to 1. */
function lowPassTaps(cutoff: number, ratio: number): Float32Array {
  const count = 2 * Math.round((TAPS_PER_RATIO * ratio) / 2) + 1; // odd, so the filter has a centre
  const mid = (count - 1) / 2;
  const taps = new Float32Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const window = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (count - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (count - 1));
    taps[i] = sinc * window;
    sum += taps[i];
  }
  for (let i = 0; i < count; i++) taps[i] /= sum;
  return taps;
}

/** Returns a function giving the low-passed sample at an index (centred filter). Outside the
 * audio the edge sample is repeated, so the first and last milliseconds are not faded. */
function lowPassAt(data: Float32Array, taps: Float32Array): (index: number) => number {
  const mid = (taps.length - 1) / 2;
  const last = data.length - 1;
  return (index) => {
    let acc = 0;
    for (let k = 0; k < taps.length; k++) {
      const j = index + k - mid;
      acc += data[j < 0 ? 0 : j > last ? last : j] * taps[k];
    }
    return acc;
  };
}
