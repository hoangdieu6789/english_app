// Small pure helpers for how the games feel and run (no React, no DOM): combo milestones,
// the end-screen numbers, the Broom Flight speed ramp and the 3D quality controller.
// Tested in scripts/games-feel.test.mjs.

import type { Answer } from "./core";

/** A combo worth a cheer: 3, 5, 10, then every 5 (15, 20, ...). */
export function comboMilestone(combo: number): boolean {
  return combo === 3 || (combo >= 5 && combo % 5 === 0);
}

/** Share of right answers, 0-100, rounded (0 when nothing was asked). */
export function accuracy(answers: readonly Answer[]): number {
  if (!answers.length) return 0;
  return Math.round((answers.filter((a) => a.correct).length / answers.length) * 100);
}

export type Verdict = "great" | "good" | "keep";

/** The end-screen headline: great at 90% and more, good at 60%, else keep practising. */
export function verdict(answers: readonly Answer[]): Verdict {
  const a = accuracy(answers);
  return a >= 90 ? "great" : a >= 60 ? "good" : "keep";
}

/** The score shown while it counts up from 0 (ease-out over `ms`). */
export function countUp(score: number, elapsed: number, ms = 700): number {
  if (elapsed >= ms || score <= 0) return Math.max(0, score);
  const k = 1 - (1 - Math.max(0, elapsed) / ms) ** 3;
  return Math.round(score * k);
}

/**
 * Broom Flight ring time after a pass: a right ring makes the next set 6% faster (down to
 * `min`); a wrong ring gives back 8% (up to `max`), so a slip does not snowball.
 */
export function nextRingMs(dur: number, right: boolean, min = 3_200, max = 7_000): number {
  return right ? Math.max(min, dur * 0.94) : Math.min(max, dur * 1.08);
}

/**
 * 3D quality: the device pixel ratio the renderer draws at. It starts at min(cap, device
 * ratio) and steps down by 0.25 (not below 1, or the device ratio when that is lower) when
 * frames are slow for a while, and back up when they are fast for longer. Feed it the time
 * between frames; ignore gaps from a hidden tab (> 100 ms).
 * Fast = on time on a 60 Hz screen (requestAnimationFrame never comes faster than the screen, so
 * a 60 Hz screen could never show a frame under 14 ms, and a ratio stepped down after one slow
 * patch stayed down for good). Hysteresis: slow is > SLOW_MS, fast is < FAST_MS, and a step up
 * that is stepped down again within FAST_FRAMES frames doubles the fast run the next step up
 * needs (up to 8x), so a device on the edge does not flip between two ratios.
 */
export type Quality = { dpr: number; max: number; min: number; slow: number; fast: number; sinceUp?: number; backoff?: number };

export const SLOW_MS = 24; // under ~42 fps
export const FAST_MS = 18; // on time at 60 Hz (16.7 ms) or faster
export const SLOW_FRAMES = 90; // ~2-3 s of slow frames before stepping down
export const FAST_FRAMES = 600; // ~10 s of fast frames before stepping up
const MAX_BACKOFF = 3; // 2^3 = 8x FAST_FRAMES

export function initQuality(deviceRatio: number, cap = 1.5): Quality {
  const d = Math.max(0.5, deviceRatio || 1);
  const max = Math.min(cap, d);
  return { dpr: max, max, min: Math.min(1, max), slow: 0, fast: 0, sinceUp: Infinity, backoff: 0 };
}

/** Fast frames in a row needed for the next step up (FAST_FRAMES, doubled per failed step up). */
export function fastNeeded(q: Quality): number {
  return FAST_FRAMES * 2 ** (q.backoff ?? 0);
}

export function stepQuality(q: Quality, frameMs: number): Quality {
  if (frameMs > 100 || frameMs <= 0) return q;
  const sinceUp = (q.sinceUp ?? Infinity) + 1;
  if (frameMs > SLOW_MS) {
    const slow = q.slow + 1;
    if (slow >= SLOW_FRAMES && q.dpr > q.min) {
      // Stepped up a moment ago and slow again: the higher ratio was too much, wait longer next time.
      const backoff = sinceUp < FAST_FRAMES ? Math.min(MAX_BACKOFF, (q.backoff ?? 0) + 1) : (q.backoff ?? 0);
      return { ...q, dpr: Math.max(q.min, q.dpr - 0.25), slow: 0, fast: 0, sinceUp: Infinity, backoff };
    }
    return { ...q, slow, fast: 0, sinceUp };
  }
  if (frameMs < FAST_MS) {
    const fast = q.fast + 1;
    if (fast >= fastNeeded(q) && q.dpr < q.max) return { ...q, dpr: Math.min(q.max, q.dpr + 0.25), slow: 0, fast: 0, sinceUp: 0 };
    return { ...q, fast, slow: Math.max(0, q.slow - 1), sinceUp };
  }
  return { ...q, slow: Math.max(0, q.slow - 1), sinceUp };
}
