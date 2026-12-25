// Pure maths for the dashboard's 3D depth effects (docs/design-system.md, "3D depth"):
// the pointer tilt of cards (components/tilt-card.tsx), the hero parallax
// (components/parallax-hero.tsx) and the 3D daily-goal ring (components/goal-ring-3d.tsx).
// No DOM here, so it runs in node tests: npm run test:depth.

/** Largest tilt of any card, in degrees. */
export const TILT_MAX_DEG = 6;
/** Largest distance (px) a card edge may move toward or away from the viewer while tilting. */
export const TILT_MAX_LIFT_PX = 14;

export function clamp(v: number, lo: number, hi: number): number {
  if (Number.isNaN(v)) return lo + (hi - lo) / 2;
  return Math.min(hi, Math.max(lo, v));
}

/**
 * The tilt cap for a card of this size. Big cards tilt less, so their edges never swing more
 * than TILT_MAX_LIFT_PX (a 6° tilt on a 1100px card would move its edges 57px).
 */
export function maxTiltDeg(width: number, height: number, cap = TILT_MAX_DEG, maxLift = TILT_MAX_LIFT_PX): number {
  const half = Math.max(width, height, 1) / 2;
  const deg = (Math.asin(Math.min(1, maxLift / half)) * 180) / Math.PI;
  return Math.round(Math.min(cap, deg) * 100) / 100;
}

export type Tilt = {
  /** rotateX in degrees (CSS: positive = top edge away from the viewer). */
  rx: number;
  /** rotateY in degrees (CSS: positive = right edge away from the viewer). */
  ry: number;
  /** Highlight position inside the card, 0–100 (%). */
  gx: number;
  gy: number;
};

export const FLAT: Tilt = { rx: 0, ry: 0, gx: 50, gy: 50 };

/**
 * Tilt for a pointer at (x, y) over a box (left, top, width, height), all in px. The side under
 * the pointer goes down (away from the viewer), like pressing a card that floats on water.
 * The result is clamped to maxDeg, also when the pointer is outside the box.
 */
export function tiltFromPointer(
  x: number,
  y: number,
  box: { left: number; top: number; width: number; height: number },
  maxDeg = maxTiltDeg(box.width, box.height),
): Tilt {
  if (!(box.width > 0) || !(box.height > 0)) return FLAT;
  const nx = clamp(((x - box.left) / box.width) * 2 - 1, -1, 1); // -1 left … 1 right
  const ny = clamp(((y - box.top) / box.height) * 2 - 1, -1, 1); // -1 top … 1 bottom
  const m = clamp(maxDeg, 0, TILT_MAX_DEG);
  const round = (v: number) => Math.round(v * 100) / 100 || 0; // no -0
  return {
    rx: round(-ny * m),
    ry: round(nx * m),
    gx: round((nx + 1) * 50),
    gy: round((ny + 1) * 50),
  };
}

/** CSS transform for a tilt (the card's back plate only; text never rotates). */
export function tiltTransform(t: Tilt, perspectivePx = 900): string {
  return `perspective(${perspectivePx}px) rotateX(${t.rx}deg) rotateY(${t.ry}deg)`;
}

/**
 * Pointer position over a box as -1…1 on each axis (0, 0 = centre), for the hero parallax.
 */
export function pointerOffset(x: number, y: number, box: { left: number; top: number; width: number; height: number }): { x: number; y: number } {
  if (!(box.width > 0) || !(box.height > 0)) return { x: 0, y: 0 };
  return {
    x: clamp(((x - box.left) / box.width) * 2 - 1, -1, 1),
    y: clamp(((y - box.top) / box.height) * 2 - 1, -1, 1),
  };
}

/**
 * Device tilt as -1…1 on each axis. gamma = left/right (-90…90), beta = front/back, measured
 * from the angle the phone had when the page started listening (baseBeta), so a phone held at
 * 50° reads as centre. ±range degrees reach the edge.
 */
export function orientationOffset(beta: number | null, gamma: number | null, baseBeta: number, range = 20): { x: number; y: number } {
  if (beta == null || gamma == null) return { x: 0, y: 0 };
  return { x: clamp(gamma / range, -1, 1), y: clamp((beta - baseBeta) / range, -1, 1) };
}

/** Move (px) of a parallax layer at depth 0 (back) … 1 (front) for an offset of -1…1. */
export function parallaxShift(offset: { x: number; y: number }, depth: number, maxPx = 14): { x: number; y: number } {
  const d = clamp(depth, 0, 1) * maxPx;
  const round = (v: number) => Math.round(v * 10) / 10 || 0;
  return { x: round(offset.x * d), y: round(offset.y * d) };
}

/** Today's goal as a 0–1 fill: never below 0 (bad data), never above 1 (extra answers). */
export function goalFill(done: number, goal: number): number {
  if (!(goal > 0) || !Number.isFinite(done)) return 0;
  return clamp(done / goal, 0, 1);
}

/** SVG ring numbers for a fill of 0–1: radius, circumference and the dash offset of the arc. */
export function ringGeometry(fill: number, size: number, stroke: number): { r: number; c: number; offset: number } {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return { r, c, offset: c * (1 - clamp(fill, 0, 1)) };
}

/**
 * Should the ring spin to celebrate? Yes when the goal is reached and either it was just reached
 * while the page was open (prevFill < 1) or it has not spun yet today on this device.
 */
export function shouldCelebrate(prevFill: number | null, fill: number, lastSpinDay: string | null, today: string): boolean {
  if (fill < 1) return false;
  if (prevFill != null && prevFill < 1) return true;
  return lastSpinDay !== today;
}
