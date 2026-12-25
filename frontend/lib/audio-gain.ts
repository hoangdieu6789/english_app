// Loudness boost for quiet recordings (pure functions, no browser APIs, so tests run in Node).

// Level the speech is raised to: the 3rd-loudest 20 ms frame of speech ends up at about this
// RMS (-18 dBFS), a normal speaking level for speech recognition.
const TARGET_RMS = 0.125;
// Most the audio is ever raised (+32 dB). Very soft speech (a quiet voice on a laptop mic with
// the browser's noise suppression) can peak near -55 dBFS; +24 dB left it too quiet for Azure.
// The room noise is trimmed off first (trimSilence), so this mostly raises speech.
const MAX_GAIN = 40;
// Samples stay inside this after the boost (the few above it, e.g. a click, are clamped).
const MAX_PEAK = 0.95;
// Level and peak are measured on 20 ms frames, ignoring the 2 loudest: a click or knock
// (a few ms) fills at most 2 frames, while even a one-word answer (~0.15 s) fills ~7.
const LEVEL_FRAME_SECS = 0.02;
const IGNORE_LOUDEST_FRAMES = 2;

// Silence trim (same idea as the backend's wav_trim.go, but relative to the room's own noise
// floor). It runs BEFORE the boost: the backend's fixed floor (300 of 32768) would count
// boosted room noise as speech and stop trimming, which wastes Azure quota.
const TRIM_FRAME_SECS = 0.02;
const TRIM_PAD_SECS = 0.25; // keep this much around the speech so first/last sounds stay whole
const TRIM_MIN_SAVE_SECS = 0.3; // do not cut for less than this
const NOISE_FLOOR_PERCENTILE = 0.1; // the quietest 10% of frames = room noise
const SPEECH_OVER_FLOOR = 3; // a frame is speech if its RMS >= 3x the noise floor ...
const SPEECH_PEAK_SHARE = 0.06; // ... and >= 6% of the loudest frame
// ... but the noise rule never asks for more than the backend's fixed floor, so the level
// limit is never stricter than the backend trim's (a word near the limit that is shorter
// than MIN_SPEECH_FRAMES can still be cut).
const BACKEND_FLOOR = 300 / 32768;
const MIN_SPEECH_FRAMES = 3; // speech must last 60 ms: a click (e.g. the record tap) is not speech
const JOIN_GAP_SECS = 0.3; // single speech frames this close to found speech join it

// Is there speech in a recording? Used on the mic's audio blocks (~85 ms each) before the clip
// is sent, so a silent mic does not use Azure quota.
// Loud enough on its own: the old fixed limit (a silent mic measured ~0.0015).
export const SILENT_RMS = 0.004;
// Quieter than that still counts when it clearly stands out from the room: at least 2.5x
// (8 dB) over the room's noise floor, and above this absolute minimum (-62 dBFS).
const SPEECH_MIN_RMS = 0.0008;
const SPEECH_OVER_ROOM = 2.5;
const SPEECH_MIN_RUN = 3; // blocks in a row (~0.25 s)
const NEAR_SHARE = 0.7;
// Blocks under this are digital silence (the mic still starting), not the room.
const DIGITAL_SILENCE = 1e-6;

/** Whether block levels (RMS 0-1 of consecutive blocks, ~85 ms each) hold speech: the
 * 2nd-loudest block (so one click or knock is not enough) is loud on its own, or there is a run
 * of SPEECH_MIN_RUN blocks in a row that are all clearly louder than the room (the quietest
 * 10 % of the blocks that are not digital silence). The run keeps a mouse click, a key press
 * or a short breath out (each fills one or two blocks); a spoken word fills more.
 * A very short soft answer with no room around it can still be refused (it has no room to stand
 * out from): accepted, since the learner's reaction time and the stop tap almost always add room. */
export function hasSpeech(blockRms: readonly number[]): boolean {
  const live = blockRms.filter((r) => r > DIGITAL_SILENCE).sort((a, b) => a - b);
  if (live.length < 2) return false;
  if (live[live.length - 2] >= SILENT_RMS) return true;
  const room = live[Math.floor((live.length - 1) * NOISE_FLOOR_PERCENTILE)];
  const threshold = Math.max(SPEECH_MIN_RMS, room * SPEECH_OVER_ROOM);
  // Speech goes up and down between syllables but stays near the threshold; clicks and key
  // presses drop back to the room between them. So: SPEECH_MIN_RUN blocks in a row at least
  // NEAR_SHARE of the threshold, with at least 2 of them over it.
  const near = threshold * NEAR_SHARE;
  for (let i = 0, run = 0, strong = 0; i < blockRms.length; i++) {
    if (blockRms[i] >= near) {
      run++;
      if (blockRms[i] >= threshold) strong++;
    } else {
      run = strong = 0;
    }
    if (run >= SPEECH_MIN_RUN && strong >= 2) return true;
  }
  return false;
}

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
  // Grow outwards over single speech frames that sit close to the speech already found: in a
  // loud room only some syllables make a 3-frame run, and the quieter ones next to them are
  // still part of the answer. A click further than JOIN_GAP away stays out.
  const gap = Math.round(JOIN_GAP_SECS / TRIM_FRAME_SECS);
  for (let f = first - 1; f >= 0 && first - f <= gap; f--) if (isSpeech(f)) first = f;
  for (let f = last + 1; f < frames && f - last <= gap; f++) if (isSpeech(f)) last = f;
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
  const frames = blockLevels(samples, Math.max(1, Math.round(sampleRate * LEVEL_FRAME_SECS)));
  if (frames.rms.length === 0) return samples;
  // 3rd-loudest frame (or the quietest one in a clip under 3 frames): see IGNORE_LOUDEST_FRAMES.
  const k = Math.max(0, frames.rms.length - IGNORE_LOUDEST_FRAMES - 1);
  const speech = frames.rms.sort()[k];
  const nearPeak = frames.peak.sort()[k];
  if (!(speech > 0)) return samples; // silent or NaN
  const gain = Math.min(MAX_GAIN, TARGET_RMS / speech, MAX_PEAK / nearPeak);
  if (!(gain > 1.05)) return samples; // already loud enough
  return samples.map((v) => Math.max(-MAX_PEAK, Math.min(MAX_PEAK, v * gain)));
}

function rms(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (end - start));
}

/** RMS and peak |sample| of each block (a short tail block only when it is the whole input). */
function blockLevels(samples: Float32Array, blockSize: number): { rms: Float64Array; peak: Float64Array } {
  const out = { rms: [] as number[], peak: [] as number[] };
  for (let start = 0; start < samples.length; start += blockSize) {
    const end = Math.min(samples.length, start + blockSize);
    if (start > 0 && end - start < blockSize / 4) break;
    let peak = 0;
    for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]));
    out.rms.push(rms(samples, start, end));
    out.peak.push(peak);
  }
  return { rms: Float64Array.from(out.rms), peak: Float64Array.from(out.peak) };
}
