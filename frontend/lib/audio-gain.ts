// Loudness boost for quiet recordings (pure functions, no browser APIs, so tests run in Node).

// Level the speech is raised to: the loudest 100 ms block ends up at about this RMS
// (-18 dBFS), which is a normal speaking level for speech recognition.
const TARGET_RMS = 0.125;
// Most the audio is ever raised (+24 dB). More would mostly raise room noise.
const MAX_GAIN = 16;
// Sample peaks stay under this, so the boost never clips.
const MAX_PEAK = 0.95;

/** RMS of the loudest block of `blockSize` samples (0 for empty input). */
export function loudestBlockRms(samples: Float32Array, blockSize: number): number {
  let best = 0;
  for (let start = 0; start < samples.length; start += blockSize) {
    const end = Math.min(samples.length, start + blockSize);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    best = Math.max(best, Math.sqrt(sum / (end - start)));
  }
  return best;
}

/**
 * Raises a quietly spoken recording to a normal level, so a soft voice or a mic far away is
 * still recognised. Only boosts (never makes audio quieter), at most MAX_GAIN, never clips.
 * Returns the input unchanged when no boost is needed.
 */
export function boostQuiet(samples: Float32Array, sampleRate: number): Float32Array {
  const speech = loudestBlockRms(samples, Math.max(1, Math.round(sampleRate / 10)));
  if (speech === 0) return samples;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  const gain = Math.min(MAX_GAIN, TARGET_RMS / speech, MAX_PEAK / peak);
  if (gain <= 1.05) return samples; // already loud enough
  return samples.map((v) => v * gain);
}
