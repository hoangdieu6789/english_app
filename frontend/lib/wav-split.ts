// Splits a long WAV (the Part 2 talk of the mock test, up to 2 minutes) into pieces Azure's
// short-audio API accepts (at most MAX_ANSWER_SECONDS = 55 s each). Pure functions on the
// 16-bit mono PCM WAV that lib/wav-recorder.ts makes, so scripts/wav-split.test.mjs runs in Node.
//
// Why one recording cut afterwards, not several recordings in a row: the learner talks without
// a break (no gap while a new microphone opens, no word lost at a boundary), and each cut is put
// in the quietest moment near the planned point (a pause between words), not in the middle of one.

const HEADER_BYTES = 44;
const FRAME_SECS = 0.05; // pauses are looked for in 50 ms frames
const SEARCH_SECS = 8; // how far from the planned point a cut may move to find a pause

/**
 * Where to cut `length` samples so no piece is longer than maxSecs: the fewest pieces, about the
 * same length (two minutes = 3 pieces of ~40 s, not 55 + 55 + 10, so the last piece has enough
 * speech to be graded), each cut moved to the quietest frame near its planned point.
 * Returns the sample index of each cut (empty when the audio already fits).
 */
export function cutPoints(samples: ArrayLike<number>, sampleRate: number, maxSecs: number): number[] {
  const length = samples.length;
  const max = Math.floor(maxSecs * sampleRate);
  if (length <= max || max <= 0) return [];
  const pieces = Math.ceil(length / max);
  const frame = Math.max(1, Math.round(FRAME_SECS * sampleRate));
  const search = Math.round(SEARCH_SECS * sampleRate);
  const cuts: number[] = [];
  let prev = 0;
  for (let k = 1; k < pieces; k++) {
    const left = pieces - k; // pieces after this cut
    const target = prev + Math.round((length - prev) / (left + 1));
    // The piece before the cut must fit, and so must the pieces after it.
    const lo = Math.max(prev + frame, target - search, length - left * max);
    const hi = Math.min(prev + max, target + search);
    let best = Math.min(Math.max(target, lo), hi);
    let bestEnergy = Infinity;
    for (let start = lo; start + frame <= hi; start += frame) {
      let sum = 0;
      for (let i = start; i < start + frame; i++) sum += samples[i] * samples[i];
      // Ties go to the frame nearest the planned point.
      if (sum < bestEnergy || (sum === bestEnergy && Math.abs(start - target) < Math.abs(best - target))) {
        bestEnergy = sum;
        best = start + Math.floor(frame / 2);
      }
    }
    best = Math.min(Math.max(best, lo), hi);
    cuts.push(best);
    prev = best;
  }
  return cuts;
}

/** Reads the PCM of a WAV made by wav-recorder.ts (44-byte header, 16-bit mono); null otherwise. */
export function readWav(buffer: ArrayBuffer): { sampleRate: number; samples: Int16Array } | null {
  if (buffer.byteLength < HEADER_BYTES) return null;
  const view = new DataView(buffer);
  const tag = (offset: number) => String.fromCharCode(...new Uint8Array(buffer, offset, 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(36) !== "data") return null;
  if (view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1 || view.getUint16(34, true) !== 16) return null;
  const bytes = Math.min(view.getUint32(40, true), buffer.byteLength - HEADER_BYTES);
  const samples = new Int16Array(buffer.slice(HEADER_BYTES, HEADER_BYTES + bytes - (bytes % 2)));
  return { sampleRate: view.getUint32(24, true), samples };
}

/** A 16-bit mono PCM WAV of these samples. */
export function encodePcmWav(samples: Int16Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(HEADER_BYTES + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset: number, s: string) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  new Int16Array(buffer, HEADER_BYTES).set(samples);
  return buffer;
}

/**
 * The WAV in pieces of at most maxSecs (cut at pauses, see cutPoints), with each piece's length
 * in seconds. A WAV this module cannot read is returned whole.
 */
export function splitWav(buffer: ArrayBuffer, maxSecs: number): { wav: ArrayBuffer; seconds: number }[] {
  const wav = readWav(buffer);
  if (!wav) return [{ wav: buffer, seconds: 0 }];
  const { samples, sampleRate } = wav;
  const bounds = [0, ...cutPoints(samples, sampleRate, maxSecs), samples.length];
  const out: { wav: ArrayBuffer; seconds: number }[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const piece = samples.subarray(bounds[i], bounds[i + 1]);
    out.push({ wav: encodePcmWav(piece, sampleRate), seconds: piece.length / sampleRate });
  }
  return out;
}
