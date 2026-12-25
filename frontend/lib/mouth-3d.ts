// The 3D mouth model (a half head cut down the middle, seen from the cut side), as plain numbers.
// It is built from the same Pose as the 2D pictures (lib/mouth-shapes.ts: poseOf, blendPose), so
// the cut face IS the 2D side view and the model can never disagree with it or with the steps.
// No three.js and no React here: components/mouth-3d-scene.ts only turns these parts into meshes,
// and scripts/mouth-3d.test.mjs checks the facts (contacts, lips, jaw, soft palate, camera).
//
// Coordinates: x, y are side-view units (viewBox 0 0 200 200, face to the left, y down; about
// 1 unit = 1 mm). w is the depth into the head from the cut (0 = the cut face, the middle of the
// head; larger = toward the cheek). The scene turns (x, y, w) into world space.

import {
  RIDGE,
  UPPER_INCISOR_TIP,
  UPPER_TOOTH,
  airRoute,
  frontGeometry,
  headOutline,
  jawOutline,
  jawPoint,
  lowerIncisorTip,
  lowerToothPoints,
  roofY,
  sampleSmooth,
  tonguePoints,
  upperOutline,
  velumCurve,
  MAX_JAW_DEG,
  type Airflow,
  type Pose,
  type Pt,
} from "./mouth-shapes";

export type P3 = [number, number, number];

/** What a part is made of (the scene picks the colour from the theme tokens). */
export type Material = "skin" | "section" | "lips" | "gum" | "teeth" | "tongue" | "inside";

/**
 * A rounded slab: a closed outline (the cut face) pushed into the head by depth[k] at each point,
 * with a rounded edge of radius `round`. place() turns an outline point and a depth into (x, y, w)
 * (most parts: unchanged; teeth: along the dental arch; face: lips close at the corners).
 */
export type Part = {
  id: string;
  material: Material;
  /** Colour of the cut face (default: "section" for skin, else the material). */
  cut?: Material;
  outline: Pt[];
  depth: number[];
  round: number;
  /** Starts at this depth instead of the cut (the cheek wall). */
  from?: number;
  /** Paint order at the cut, like the 2D side view (higher = in front where cut faces overlap). */
  layer: number;
  /** Same key as last time: the part has not changed (the scene skips it). No key: always rebuilt. */
  key?: string;
  place: (u: number, v: number, w: number) => P3;
  /** A second colour mixed in by weight 0..1 (the red of the lips, the gum above a tooth); cut: also on the cut face. */
  tint?: { material: Material; weight: (u: number, v: number, w: number) => number; cut?: boolean };
};

export type Marker =
  | { kind: "air"; pts: Pt[]; dashed: boolean }
  | { kind: "nose"; pts: Pt[] }
  | { kind: "noise"; lines: Pt[][] }
  | { kind: "block"; at: Pt }
  | { kind: "voice"; on: boolean; at: Pt };

export type LabelId = "lips" | "teeth" | "ridge" | "softPalate" | "tongueTip";
export type Label = { id: LabelId; at: P3 };

export type Model = { parts: Part[]; markers: Marker[]; labels: Label[]; facts: ModelFacts };

// ---------------------------------------------------------------------------------------------
// Sizes (side-view units, about 1 mm)
// ---------------------------------------------------------------------------------------------

/** Half width of the face at the mouth (cheek to cheek / 2). */
export const FACE_HALF = 36;
/** Half width of the tongue body. */
export const TONGUE_HALF = 17;
/** Half width of the soft palate. */
export const VELUM_HALF = 16;
/** Side units per front-view unit, sideways (the front view is drawn bigger than life). */
const LAT = 0.54;
/** How far the face curves back toward the cheeks (x += FACE_CURVE * w² near the front). */
export const FACE_CURVE = 0.016;

const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// ---------------------------------------------------------------------------------------------
// Lips from the front: width, opening, pushed out
// ---------------------------------------------------------------------------------------------

export type LipShape = {
  /** Half width of the red of the lips (spread wide, rounded narrow). */
  half: number;
  /** Half width of the mouth opening seen from the front (0 when the front view shows closed lips). */
  openHalf: number;
  /** Gap between the lips at the cut (the 2D side view). */
  openHeight: number;
  /** y of the middle of the opening (side view). */
  midY: number;
  /** How far the lips stick out in front (smallest x of the lips at the cut). */
  front: number;
};

/** The lips seen from the front, from the same numbers the 2D front view uses. */
export function lipShape(p: Pose): LipShape {
  const g = frontGeometry(p);
  const rnd = Math.max(p.round, 0);
  const spr = Math.max(-p.round, 0);
  const w = p.round >= 0 ? 92 - 40 * rnd : 92 + 16 * spr; // the front view's lip width
  const ow = w * (0.8 - 0.42 * rnd);
  const openHeight = Math.max(0, p.lt[1] - p.ulb[1]);
  return {
    half: (w / 2) * LAT,
    openHalf: g.closed ? 0 : (ow / 2) * LAT,
    openHeight,
    midY: (p.ulb[1] + p.lt[1]) / 2,
    front: Math.min(p.ulf[0], p.lf[0]),
  };
}

/**
 * Half height of the opening at depth w: an ellipse across the mouth, 0 past the corners. At the
 * cut (w 0) it is the 2D side view's gap; a gap too small for the front view closes at once.
 */
export function openingAt(l: LipShape, w: number): number {
  const k = w / Math.max(l.openHalf, 1.5);
  return k >= 1 ? 0 : (l.openHeight / 2) * Math.sqrt(1 - k * k);
}

/** The face curves back toward the cheeks (strongest at the lips, none behind the teeth). */
function faceCurve(x: number, w: number): number {
  return x + FACE_CURVE * w * w * clamp((75 - x) / 45);
}

// ---------------------------------------------------------------------------------------------
// The dental arch
// ---------------------------------------------------------------------------------------------

/** The front surface of the teeth seen from above: x at depth w (flat at the front, curving back). */
export function archX(w: number, front = UPPER_INCISOR_TIP[0] - 0.5): number {
  return front + 0.018 * w * w + 0.00008 * w ** 4;
}

/** Tooth widths along the arch, from the middle: incisors, canine, premolars, molars. */
export const TOOTH_WIDTHS = [8.5, 6.5, 7.5, 7, 7, 10, 10];

/** Arc length along the arch at depth w = i * ARCH_STEP (a table, made once). */
const ARCH_STEP = 0.25;
const ARCH_LEN: number[] = [0];
for (let i = 1; i <= 160; i++) ARCH_LEN.push(ARCH_LEN[i - 1] + Math.hypot(archX(i * ARCH_STEP) - archX((i - 1) * ARCH_STEP), ARCH_STEP));

/** Arc length -> depth, x and the unit tangent (x, w) on the arch. */
function archAt(s: number): { w: number; x: number; tx: number; tw: number } {
  let i = 1;
  while (i < ARCH_LEN.length - 1 && ARCH_LEN[i] < s) i++;
  const t = clamp((s - ARCH_LEN[i - 1]) / (ARCH_LEN[i] - ARCH_LEN[i - 1]));
  const w = (i - 1 + t) * ARCH_STEP;
  const dx = archX(w + 0.01) - archX(w);
  const n = Math.hypot(dx, 0.01);
  return { w, x: archX(w), tx: dx / n, tw: 0.01 / n };
}

type ToothSlot = { s0: number; width: number; index: number };
function toothSlots(): ToothSlot[] {
  const out: ToothSlot[] = [];
  let s = 0;
  TOOTH_WIDTHS.forEach((width, index) => {
    out.push({ s0: s, width, index });
    s += width + 0.4;
  });
  return out;
}

/** Back teeth: a crown (biting edge at `edge`) with its gum part up to `gum` (u 0 = cheek side). */
function backTooth(gum: number, edge: number, thick: number): Pt[] {
  const mid = gum + (edge - gum) * 0.55;
  return [
    [0.5, gum],
    [0, mid],
    [0.8, edge],
    [thick - 0.8, edge],
    [thick, mid],
    [thick - 0.5, gum],
  ];
}

/** y where the crown of a back tooth meets the gum (upper / lower). */
export const CROWN_TOP = { upper: 80, lower: 104 };

/**
 * The teeth of one arch. The middle front tooth is the 2D tooth exactly (its cut face is the
 * side view's tooth); the others stand along the arch, turned to follow it. Lower teeth turn
 * with the jaw (jawPoint, the same rotation as the 2D lower tooth). Back teeth carry their gum.
 */
function teethParts(p: Pose, upper: boolean): Part[] {
  const parts: Part[] = [];
  // The 2D outlines, at jaw 0 for the lower tooth (the jaw turn is applied in place()).
  const front = upper ? UPPER_TOOTH : lowerToothPoints({ ...p, jaw: 0 });
  const frontX = Math.min(...front.map((q) => q[0]));
  const root = upper ? Math.min(...front.map((q) => q[1])) : Math.max(...front.map((q) => q[1]));
  const crown = upper ? CROWN_TOP.upper : CROWN_TOP.lower;
  for (const slot of toothSlots()) {
    // Profile in (u = from the outside of the arch toward the tongue, v = y).
    let profile: Pt[];
    if (slot.index <= 2) {
      // Incisors and canine: the front tooth's shape, a little shorter further back.
      const shrink = 1 - 0.05 * slot.index;
      profile = front.map(([x, y]) => [x - frontX, root + (y - root) * shrink]);
    } else {
      profile = upper ? backTooth(66, 91.5, 9) : backTooth(118, 93.5, 9);
    }
    const back = slot.index > 2;
    parts.push({
      id: `${upper ? "upper" : "lower"}Tooth${slot.index}`,
      key: upper ? "static" : `jaw ${p.jaw}`,
      material: "teeth",
      layer: upper ? 5 : 3,
      outline: profile,
      depth: profile.map(() => slot.width),
      round: 1.1,
      tint: back ? { material: "gum", cut: true, weight: (_u, v) => (upper ? 1 - smooth(crown - 2, crown + 1, v) : smooth(crown - 1, crown + 2, v)) } : undefined,
      place: (u, v, w) => {
        // The point on the arch at this tooth's arc length, then toward the tongue by u.
        const a = archAt(slot.s0 + clamp(w / slot.width) * slot.width);
        const x = frontX + (a.x - archX(0)) + u * a.tw;
        const ww = a.w - u * a.tx;
        const [jx, jy] = upper ? [x, v] : jawPoint([x, v], p.jaw);
        return [jx, jy, Math.max(0, ww)];
      },
    });
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------
// The parts
// ---------------------------------------------------------------------------------------------

/** A thick stroke around a polyline as a closed outline (round ends). */
function strokeOutline(pts: Pt[], half: number): Pt[] {
  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const n = Math.hypot(dx, dy) || 1;
    const [nx, ny] = [-dy / n, dx / n];
    left.push([pts[i][0] + nx * half, pts[i][1] + ny * half]);
    right.push([pts[i][0] - nx * half, pts[i][1] - ny * half]);
  }
  // Round end: half a circle from one side to the other, bulging forward (away from the line).
  const cap = (c: Pt, from: Pt, forward: Pt): Pt[] => {
    const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
    const test = a0 + Math.PI / 2;
    const dir = Math.cos(test) * forward[0] + Math.sin(test) * forward[1] > 0 ? 1 : -1;
    const out: Pt[] = [];
    for (let i = 1; i < 6; i++) {
      const a = a0 + (dir * Math.PI * i) / 6;
      out.push([c[0] + Math.cos(a) * half, c[1] + Math.sin(a) * half]);
    }
    return out;
  };
  const n = pts.length;
  const end = pts[n - 1];
  const start = pts[0];
  const fwdEnd: Pt = [end[0] - pts[n - 2][0], end[1] - pts[n - 2][1]];
  const fwdStart: Pt = [start[0] - pts[1][0], start[1] - pts[1][1]];
  const rightRev = [...right].reverse();
  return [...left, ...cap(end, left[n - 1], fwdEnd), ...rightRev, ...cap(start, right[0], fwdStart)];
}

/** The velum (soft palate) as sampled points along its curve. */
export function velumPoints(p: Pose, n = 14): Pt[] {
  const [a, b, c] = velumCurve(p.velum);
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * b[0] + t * t * c[0], u * u * a[1] + 2 * u * t * b[1] + t * t * c[1]]);
  }
  return out;
}

/** Head outline for 3D: the 2D head (nose, nasal cavity roof, back of the throat) with a round
 *  skull and neck instead of the picture's straight right edge. */
export function head3dOutline(): Pt[] {
  const flat = headOutline();
  // Drop the picture frame (x 200 corners and the top edge), add the skull and the back of the neck.
  const body = flat.filter(([x, y]) => x < 199 && y > 0.5);
  const back: Pt[] = [[186, 200], [194, 160], [204, 110], [206, 60], [196, 22], [172, -6], [132, -22], [86, -22], [50, -12], [33, 4]];
  return [...body, ...back];
}

/**
 * Half width of the face seen from the front, at height y (forehead, nose, upper lip, mouth, chin,
 * neck). At the mouth it is the whole face: the lips close at the corners (the opening is an
 * ellipse, lipShape), and their red is drawn on it, so there is never a hole beside the lips.
 */
export function faceHalf(y: number): number {
  const pts: Pt[] = [[-30, 56], [10, 54], [24, 40], [40, 22], [58, 28], [76, FACE_HALF], [102, FACE_HALF], [116, 28], [140, 21], [160, 28], [200, 32]];
  if (y <= pts[0][0]) return pts[0][1];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    if (y <= b[0]) return lerp(a[1], b[1], smooth(a[0], b[0], y));
  }
  return pts[pts.length - 1][1];
}

/** Depth (half width) of the head: narrow nose, wide skull. */
function headDepth([x, y]: Pt): number {
  const nose = y > 18 && y < 58 && x < 34 ? lerp(5, 22, smooth(14, 34, x)) : Infinity;
  const front = Math.min(nose, faceHalf(y));
  return lerp(front, 66, smooth(30, 120, x));
}

/** Everything the 3D view draws for one pose. */
export function buildModel(p: Pose, air: Airflow, voiced: boolean): Model {
  const lips = lipShape(p);
  const facts = modelFacts(p);

  // Lips close at the corners: the lower edge of the upper lip comes down to the middle of the
  // opening (and the top of the lower lip up) where the opening ellipse is narrower than at the cut.
  const lipBand = (y: number, edge: number, dir: 1 | -1) => clamp(1 - ((edge - y) * dir) / 9);
  const upperPlace = (u: number, v: number, w: number): P3 => {
    let y = v;
    if (u < p.ulb[0] + 18 && v > p.ulb[1] - 9) {
      const target = lips.midY - openingAt(lips, w);
      const shift = Math.max(0, target - p.ulb[1]);
      y = v + shift * lipBand(v, p.ulb[1], 1) * smooth(p.ulb[0] + 18, p.ulb[0] + 10, u);
    }
    return [faceCurve(u, w), y, w];
  };
  const jawPlace = (u: number, v: number, w: number): P3 => {
    let y = v;
    if (u < p.lt[0] + 18 && v < p.lt[1] + 9) {
      const target = lips.midY + openingAt(lips, w);
      const shift = Math.min(0, target - p.lt[1]);
      y = v + shift * lipBand(v, p.lt[1], -1) * smooth(p.lt[0] + 18, p.lt[0] + 10, u);
    }
    return [faceCurve(u, w), y, w];
  };
  // Red of the lips: an ellipse around the mouth seen from the front (wide for spread lips, small
  // for rounded), from the lip line up to the upper lip's front point and down to the lower one's.
  const upTh = Math.max(4, lips.midY - p.ulf[1] + 2);
  const loTh = Math.max(4, p.lf[1] + 3 - lips.midY);
  const lipRed = (u: number, v: number, w: number): number => {
    const th = v < lips.midY ? upTh : loTh;
    const r = Math.hypot(w / lips.half, (v - lips.midY) / th);
    return (1 - smooth(0.9, 1.04, r)) * smooth(56, 44, u);
  };

  const upper = upperOutline(p);
  const jaw = jawOutline(p);
  const tongue = sampleSmooth(tonguePoints(p), true, 8);
  const velum = strokeOutline(velumPoints(p), 3.6);
  const head = head3dOutline();
  const tip = p.tip;
  const tongueDepth = tongue.map(([x, y]) => {
    const d = Math.hypot(x - tip[0], y - tip[1]);
    return lerp(5, TONGUE_HALF, smooth(0, 30, d));
  });
  // Front points get the face's width at their height (measured with the jaw closed), the rest
  // the width of the cheeks.
  const jawDepth = jaw.map((q) => {
    const [x, y] = jawPoint(q, -p.jaw);
    return lerp(faceHalf(y), FACE_HALF + 4, smooth(30, 70, x));
  });
  const upperDepth = upper.map(([x, y]) => lerp(faceHalf(y), FACE_HALF + 4, smooth(30, 62, x)));
  // The cheek: the side wall of the mouth (from the gum line down to the jaw), behind the cut.
  const J = (q: Pt) => jawPoint(q, p.jaw);
  const cheekOutline: Pt[] = [[44, 64], [96, 58], [150, 60], [160, 100], J([140, 128]), J([90, 132]), J([48, 118]), J([40, 100])];
  const cheekPlace = (u: number, v: number, w: number): P3 => [faceCurve(u, w), v, w];
  // The side wall of the throat (behind the airway), so the throat reads as a tube, not a hole.
  const throat: Pt[] = [[132, 50], [150, 44], [168, 50], [170, 200], [118, 200], [120, 150], [132, 104]];

  const parts: Part[] = [
    { id: "head", key: "static", layer: 0, material: "skin", outline: head, depth: head.map(headDepth), round: 16, place: (u, v, w) => [faceCurve(u, w), v, w] },
    { id: "upper", layer: 4, material: "skin", outline: upper, depth: upperDepth, round: 7, place: upperPlace, tint: { material: "lips", weight: lipRed } },
    { id: "jaw", layer: 1, material: "skin", outline: jaw, depth: jawDepth, round: 9, place: jawPlace, tint: { material: "lips", weight: lipRed } },
    { id: "cheek", key: `jaw ${p.jaw}`, layer: 0, material: "skin", cut: "inside", outline: cheekOutline, depth: cheekOutline.map(() => FACE_HALF + 10), from: FACE_HALF - 6, round: 6, place: cheekPlace },
    { id: "throat", key: "static", layer: 0, material: "skin", cut: "inside", outline: throat, depth: throat.map(() => 44), from: 11, round: 6, place: (u, v, w) => [u, v, w] },
    { id: "velum", key: `velum ${p.velum}`, layer: 6, material: "skin", outline: velum, depth: velum.map(() => VELUM_HALF), round: 2.4, place: (u, v, w) => [u, v, w] },
    { id: "tongue", layer: 2, material: "tongue", outline: tongue, depth: tongueDepth, round: 12, place: (u, v, w) => [u, v, w] },
    ...teethParts(p, true),
    ...teethParts(p, false),
  ];

  // Air, nose air, noise, block and voice: the same route as the 2D side view.
  const r = airRoute(p, air);
  const markers: Marker[] = [];
  if (r.pts.length > 1) markers.push({ kind: "air", pts: sampleSmooth(r.pts, false, 8), dashed: air === "lateral" });
  if (r.nose.length) markers.push({ kind: "nose", pts: sampleSmooth(r.nose, false, 8) });
  const wave = (x: number, y: number, dir: -1 | 1, len = 12): Pt[] => {
    const out: Pt[] = [];
    for (let i = 0; i <= 12; i++) out.push([x + (dir * len * i) / 12, y + Math.sin((i / 12) * Math.PI * 2) * 1.6]);
    return out;
  };
  if (r.burst) {
    const [x, y] = r.burst;
    markers.push({ kind: "noise", lines: [[[x + 4, y - 6], [x - 1, y - 9]], [[x + 3, y], [x - 3, y]], [[x + 4, y + 6], [x - 1, y + 9]]] });
  }
  if (r.hiss) markers.push({ kind: "noise", lines: [wave(r.hiss[0], r.hiss[1] - 4, -1), wave(r.hiss[0], r.hiss[1] + 4, -1)] });
  if (r.breath) markers.push({ kind: "noise", lines: [wave(r.breath[0] - 6, 176, 1), wave(r.breath[0] - 6, 169, 1)] });
  if (r.block) markers.push({ kind: "block", at: r.block });
  markers.push({ kind: "voice", on: voiced, at: r.larynx });

  const vp = velumPoints(p);
  const labels: Label[] = [
    // A little into the head: seen from the front, a point inside the mouth is then hidden.
    { id: "lips", at: [p.ulf[0] + 3, p.ulf[1] + 3, 1.5] },
    { id: "teeth", at: [UPPER_INCISOR_TIP[0] + 1.5, UPPER_INCISOR_TIP[1] - 0.5, 2] },
    { id: "ridge", at: [RIDGE[0] + 1, RIDGE[1] - 1, 1.5] },
    { id: "softPalate", at: [vp[7][0], vp[7][1], 1.5] },
    { id: "tongueTip", at: [tip[0], tip[1] + 1, 1.5] },
  ];
  return { parts, markers, labels, facts };
}

// ---------------------------------------------------------------------------------------------
// Facts the 3D model shows (tests check them against the steps; the screen reader uses the 2D words)
// ---------------------------------------------------------------------------------------------

export type ModelFacts = {
  /** The tongue tip is in front of the back of the upper teeth and between the upper and lower teeth. */
  tipBetweenTeeth: boolean;
  /** The upper front teeth rest on the lower lip. */
  teethOnLip: boolean;
  /** The lips touch all across (no opening from the front). */
  lipsClosed: boolean;
  /** The tongue tip touches the roof of the mouth (ridge or just behind it). */
  tipContact: boolean;
  /** The back of the tongue touches the soft palate / back of the roof. */
  backContact: boolean;
  /** Smallest gap between the tongue and the roof (negative: through it). */
  minGap: number;
  /** The tip is curled up and back. */
  tipCurled: boolean;
  /** The soft palate is down (air also goes through the nose). */
  velumLowered: boolean;
  /** Jaw opening in degrees. */
  jawDeg: number;
  lips: LipShape;
};

/** Gap between the tongue outline and the roof (hard palate, then soft palate) where both exist. */
export function tongueRoofGap(p: Pose, fromX = 0, toX = 150): number {
  let min = Infinity;
  for (const [x, y] of sampleSmooth(tonguePoints(p), true, 24)) {
    if (x < fromX || x > toX) continue;
    const roof = roofY(x, p.velum);
    if (roof !== null) min = Math.min(min, y - roof);
  }
  return min;
}

export function modelFacts(p: Pose): ModelFacts {
  const lips = lipShape(p);
  const lower = lowerIncisorTip(p.jaw);
  const upperBack = Math.max(...UPPER_TOOTH.map((q) => q[0]));
  const tipBetweenTeeth = p.tip[0] < UPPER_INCISOR_TIP[0] && p.tip[0] < upperBack && p.tip[1] > UPPER_INCISOR_TIP[1] && p.tip[1] < lower[1];
  const teethOnLip = Math.hypot(p.lt[0] - UPPER_INCISOR_TIP[0], p.lt[1] - UPPER_INCISOR_TIP[1]) < 2.5;
  const roofAtTip = roofY(p.tip[0]);
  const tipContact = p.curl < 0.5 && roofAtTip !== null && Math.abs(p.tip[1] - roofAtTip) <= 1.2;
  const minGap = tongueRoofGap(p);
  const backContact = tongueRoofGap(p, 100, 150) <= 1.5;
  return {
    tipBetweenTeeth,
    teethOnLip,
    lipsClosed: lips.openHalf === 0 && Math.abs(p.lt[1] - p.ulb[1]) < 0.5,
    tipContact,
    backContact,
    minGap,
    tipCurled: p.curl > 0.5,
    velumLowered: p.velum > 0.5,
    jawDeg: p.jaw * MAX_JAW_DEG,
    lips,
  };
}

// ---------------------------------------------------------------------------------------------
// Camera: turn around the model (limited), preset angles, arrow keys
// ---------------------------------------------------------------------------------------------

/** yaw: 0 = from the side (the 2D side view, looking at the cut), 90 = from the front. */
export type View = { yaw: number; pitch: number };
export const YAW_RANGE: [number, number] = [-25, 100];
export const PITCH_RANGE: [number, number] = [-20, 35];
export const VIEW_PRESETS = {
  side: { yaw: 0, pitch: 0 },
  threeQuarter: { yaw: 40, pitch: 12 },
  front: { yaw: 90, pitch: 4 },
} as const satisfies Record<string, View>;
export type PresetId = keyof typeof VIEW_PRESETS;
export const DEFAULT_VIEW: View = VIEW_PRESETS.threeQuarter;
export const KEY_STEP = { yaw: 15, pitch: 10 };

export function clampView(v: View): View {
  return { yaw: clamp(v.yaw, YAW_RANGE[0], YAW_RANGE[1]), pitch: clamp(v.pitch, PITCH_RANGE[0], PITCH_RANGE[1]) };
}

/** Arrow keys turn the model; Home resets. null: not a key the model uses. */
export function viewForKey(v: View, key: string): View | null {
  switch (key) {
    case "ArrowLeft":
      return clampView({ ...v, yaw: v.yaw - KEY_STEP.yaw });
    case "ArrowRight":
      return clampView({ ...v, yaw: v.yaw + KEY_STEP.yaw });
    case "ArrowUp":
      return clampView({ ...v, pitch: v.pitch + KEY_STEP.pitch });
    case "ArrowDown":
      return clampView({ ...v, pitch: v.pitch - KEY_STEP.pitch });
    case "Home":
      return DEFAULT_VIEW;
    default:
      return null;
  }
}

/** Dragging: degrees per CSS pixel. */
export const DRAG_DEG = 0.45;
export function viewForDrag(v: View, dx: number, dy: number): View {
  return clampView({ yaw: v.yaw + dx * DRAG_DEG, pitch: v.pitch + dy * DRAG_DEG });
}

/** The preset a view is at (within a degree), else null. */
export function presetOf(v: View): PresetId | null {
  for (const [id, p] of Object.entries(VIEW_PRESETS) as [PresetId, View][]) if (Math.abs(p.yaw - v.yaw) < 1 && Math.abs(p.pitch - v.pitch) < 1) return id;
  return null;
}

/**
 * Camera direction in model space (x, y down, w into the head) for a view: yaw 0 looks at the cut
 * from the open side (w < 0), yaw 90 looks at the face from the front (x < 0).
 */
export function cameraDir(v: View): P3 {
  const y = (v.yaw * Math.PI) / 180;
  const p = (v.pitch * Math.PI) / 180;
  return [-Math.sin(y) * Math.cos(p), -Math.sin(p), -Math.cos(y) * Math.cos(p)];
}

/** Where the camera looks (the middle of the mouth, a little into the head). */
export const LOOK_AT: P3 = [88, 114, 6];
/** The look-at point for a view: from the front the half face is centred (its middle is deeper). */
export function lookAt(v: View): P3 {
  const k = Math.sin((clamp(v.yaw, 0, 90) * Math.PI) / 180);
  return [LOOK_AT[0] - 30 * k, LOOK_AT[1], LOOK_AT[2] + 16 * k];
}
