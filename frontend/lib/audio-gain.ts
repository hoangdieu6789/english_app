// Loudness boost for quiet recordings (pure functions, no browser APIs, so tests run in Node).

// Level the speech is raised to: the loudest 100 ms block ends up at about this RMS
// (-18 dBFS), which is a normal speaking level for speech recognition.
const TARGET_RMS = 0.125;
// Most the audio is ever raised (+24 dB). More would mostly raise room noise.
const MAX_GAIN = 16;
// Samples stay inside this after the boost. The gain is set from a near-peak (99.9th
// percentile), so one click cannot stop the boost; the few samples above it are clamped.
const MAX_PEAK = 0.95;
const PEAK_PERCENTILE = 0.999;

// Silence trim (same idea as the backend's wav_trim.go, but relative to the room's own noise
// floor). It runs BEFORE the boost: the backend's fixed floor (300 of 32768) would count
// boosted room noise as speech and stop trimming, which wastes Azure quota.
const TRIM_FRAME_SECS = 0.02;
const TRIM_PAD_SECS = 0.25; // keep this much around the speech so first/last sounds stay whole
const TRIM_MIN_SAVE_SECS = 0.3; // do not cut for less than this
const NOISE_FLOOR_PERCENTILE = 0.1; // the quietest 10% of frames = room noise
const SPEECH_OVER_FLOOR = 3; // a frame is speech if its RMS >= 3x the noise floor ...
const SPEECH_PEAK_SHARE = 0.06; // ... and >= 6% of the loudest frame
// ... but the noise rule never asks for more than the backend's fixed floor, so this trim
// never cuts a quiet word the backend trim alone would keep.
const BACKEND_FLOOR = 300 / 32768;
const MIN_SPEECH_FRAMES = 3; // speech must last 60 ms: a click (e.g. the record tap) is not speech

/** RMS of the loudest block of `blockSize` samples (0 for empty input). A short tail block
 * (under a quarter block) only counts when it is the whole input. */
export function loudestBlockRms(samples: Float32Array, blockSize: number): number {
  let best = 0;
  for (let start = 0; start < samples.length; start += blockSize) {
    const end = Math.min(samples.length, start + blockSize);
    if (start > 0 && end - start < blockSize / 4) break;
    best = Math.max(best, rms(samples, start, end));
  }
  return best;
}

/** Removes leading and trailing room noise. Returns the input unchanged when no clear speech
 * stands out from the noise (then the boost also lifts the noise and the whole clip goes to
 * Azure; accepted as the fallback), or when there is little to cut. */
export function trimSilence(samples: Float32Array, sampleRate: number): Float32Array {
  const frame = Math.max(1, Math.round(sampleRate * TRIM_FRAME_SECS));
  const frames = Math.floor(samples.length / frame);
  if (frames < MIN_SPEECH_FRAMES) return samples;
  const levels = new Float64Array(frames);
  for (let f = 0; f < frames; f++) levels[f] = rms(samples, f * frame, (f + 1) * frame);
  const sorted = Float64Array.from(levels).sort();
  const floor = sorted[Math.floor((frames - 1) * NOISE_FLOOR_PERCENTILE)];
  // 3rd-loudest frame, so a short click does not set the "loudest speech" level
  const peak = sorted[frames - MIN_SPEECH_FRAMES];
  const threshold = Math.max(peak * SPEECH_PEAK_SHARE, Math.min(floor * SPEECH_OVER_FLOOR, BACKEND_FLOOR));
  const isSpeech = (f: number) => levels[f] > 0 && levels[f] >= threshold;
  // first/last frame of a run of at least MIN_SPEECH_FRAMES speech frames
  let first = -1;
  let last = -1;
  for (let f = 0, run = 0; f < frames; f++) {
    run = isSpeech(f) ? run + 1 : 0;
    if (run >= MIN_SPEECH_FRAMES) {
      if (first < 0) first = f - MIN_SPEECH_FRAMES + 1;
      last = f;
    }
  }
  if (first < 0) return samples; // nothing stands out: let the backend / Azure decide
  const pad = Math.round(sampleRate * TRIM_PAD_SECS);
  const start = Math.max(0, first * frame - pad);
  const end = Math.min(samples.length, (last + 1) * frame + pad);
  if (start + (samples.length - end) < sampleRate * TRIM_MIN_SAVE_SECS) return samples;
  return samples.slice(start, end);
}

/**
 * Raises a quietly spoken recording to a normal level, so a soft voice or a mic far away is
 * still recognised. Only boosts (never makes audio quieter), at most MAX_GAIN, output stays
 * within ±MAX_PEAK. Returns the input unchanged when no boost is needed. Trim silence first
 * (trimSilence), so the boost does not turn the lead-in noise into "speech".
 */
export function boostQuiet(samples: Float32Array, sampleRate: number): Float32Array {
  const speech = loudestBlockRms(samples, Math.max(1, Math.round(sampleRate / 10)));
  if (!(speech > 0)) return samples; // empty, silent or NaN
  const nearPeak = percentileAbs(samples, PEAK_PERCENTILE);
  const gain = Math.min(MAX_GAIN, TARGET_RMS / speech, nearPeak > 0 ? MAX_PEAK / nearPeak : MAX_GAIN);
  if (!(gain > 1.05)) return samples; // already loud enough
  return samples.map((v) => Math.max(-MAX_PEAK, Math.min(MAX_PEAK, v * gain)));
}

function rms(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (end - start));
}

function percentileAbs(samples: Float32Array, p: number): number {
  const abs = Float32Array.from(samples, Math.abs).sort();
  return abs[Math.min(abs.length - 1, Math.floor(abs.length * p))];
}
