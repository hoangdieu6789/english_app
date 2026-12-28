// Pure maths for the dashboard's 3D depth effects (docs/design-system.md, "3D depth"):
// the pointer tilt of cards (components/tilt-card.tsx), the hero parallax
// (components/parallax-hero.tsx) and the 3D daily-goal ring (components/goal-ring-3d.tsx).
// No DOM here, so it runs in node tests: npm run test:depth.

/** Largest tilt of any card, in degrees. */
export const TILT_MAX_DEG = 6;
/** Largest tilt of a card that is not a link (a section): smaller, so it does not look clickable. */
export const TILT_SECTION_DEG = 3;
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
 * Device tilt (beta = front/back, gamma = left/right, in degrees) in the screen's own axes:
 * x = right edge down, y = top edge toward the viewer. `angle` is screen.orientation.angle
 * (0 portrait, 90 / 270 landscape, 180 upside down): in landscape the two axes swap.
 */
export function screenTilt(beta: number, gamma: number, angle = 0): { x: number; y: number } {
  const a = (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
  const z = (v: number) => v || 0; // no -0
  if (a === 90) return { x: z(beta), y: z(-gamma) };
  if (a === 180) return { x: z(-gamma), y: z(-beta) };
  if (a === 270) return { x: z(-beta), y: z(gamma) };
  return { x: z(gamma), y: z(beta) };
}

/**
 * Device tilt as -1…1 on each screen axis, measured from `base` (screenTilt() of the first
 * reading after the panel came on screen or the screen turned), so the way the learner holds
 * the phone reads as centre. ±range degrees reach the edge.
 */
export function orientationOffset(
  beta: number | null,
  gamma: number | null,
  base: { x: number; y: number },
  angle = 0,
  range = 20,
): { x: number; y: number } {
  if (beta == null || gamma == null) return { x: 0, y: 0 };
  const t = screenTilt(beta, gamma, angle);
  const r = (v: number) => clamp(v / range, -1, 1) || 0;
  return { x: r(t.x - base.x), y: r(t.y - base.y) };
}

/**
 * True on iOS / iPadOS, where device orientation events only arrive after
 * DeviceOrientationEvent.requestPermission() (a prompt). We never prompt, so we skip it there.
 * (Chromium also has requestPermission now, but it does not need it: it is not a usable test.)
 */
export function isIOS(userAgent: string, maxTouchPoints: number): boolean {
  return /iP(hone|ad|od)/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/** Resting pose of the 3D goal ring (deg) and the depth (px, negative = away) of its coin. */
export const RING_REST = { rx: 14, ry: -20 } as const;
export const RING_COIN_Z = -6;
export const RING_PERSPECTIVE = 520;

type Rotations = Array<["x" | "y", number]>;

/** A point (px from the box centre; CSS axes: x right, y down, z toward the viewer) after CSS
 *  rotations (applied like a transform list, outermost first) and a perspective, on screen. */
function project(p: [number, number, number], rotations: Rotations, perspective: number): [number, number] {
  let [x, y, z] = p;
  for (let i = rotations.length - 1; i >= 0; i--) {
    const [axis, deg] = rotations[i];
    const a = (deg * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    if (axis === "x") [y, z] = [c * y - s * z, s * y + c * z];
    else [x, z] = [c * x + s * z, -s * x + c * z];
  }
  const k = perspective / (perspective - z);
  return [x * k, y * k];
}

/**
 * Where a flat disc (radius px, at depth z px, facing the viewer before the rotations) shows on
 * screen: the centre of its outline's bounding box, in px from the box centre. That is where the
 * eye puts the middle of the turned coin (perspective makes it differ from the projected centre
 * point). rotations: [["x", 14], ["y", -20]] = rotateX(14deg) rotateY(-20deg).
 */
export function projectedDiscCentre(radius: number, z: number, rotations: Rotations, perspective = RING_PERSPECTIVE): { x: number; y: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < 72; i++) {
    const t = (i * Math.PI) / 36;
    const [x, y] = project([radius * Math.cos(t), radius * Math.sin(t), z], rotations, perspective);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const round = (v: number) => Math.round(v * 100) / 100 || 0;
  return { x: round((minX + maxX) / 2), y: round((minY + maxY) / 2) };
}

/** The coin's radius as a share of the ring box (globals.css .g3d-coin: inset 9%). */
export const RING_COIN_SHARE = 0.41;

/** Screen offset (px) of the goal ring's coin centre for a parallax turn (rx, ry in deg), for a
 *  ring box of ringPx. The goal count (a flat layer) moves by this to stay centred on the coin. */
export function coinShift(rx: number, ry: number, ringPx = 136): { x: number; y: number } {
  return projectedDiscCentre(ringPx * RING_COIN_SHARE, RING_COIN_Z, [
    ["x", RING_REST.rx],
    ["y", RING_REST.ry],
    ["x", rx],
    ["y", ry],
  ]);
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

/** localStorage key of the last goal-ring spin day, per learner (two learners can share a browser). */
export function goalSpinKey(userId: string): string {
  return `speakup.goalSpin.${userId}`;
}

/**
 * Should the ring spin to celebrate? Yes when the goal is reached and either it was just reached
 * while the page was open (prevFill < 1) or it has not spun yet today on this device.
 * goalChanged: the daily goal itself changed since the last render (the learner lowered it, or
 * raised it and put it back): that is no new practice, so no second spin on a day it already spun.
 */
export function shouldCelebrate(prevFill: number | null, fill: number, lastSpinDay: string | null, today: string, goalChanged = false): boolean {
  if (fill < 1) return false;
  if (prevFill != null && prevFill < 1 && !(goalChanged && lastSpinDay === today)) return true;
  return lastSpinDay !== today;
}
