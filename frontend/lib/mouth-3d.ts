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
  type ShapeFacts,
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
/** at: the point the label marks; part: the id of the part it sits on (the scene hides the label
 *  when the first thing in front of the point is another part). */
export type Label = { id: LabelId; at: P3; part: string };

/** The part each label sits on. */
export const LABEL_PART: Record<LabelId, string> = {
  lips: "upper",
  teeth: "upperTooth0",
  ridge: "upper",
  softPalate: "velum",
  tongueTip: "tongue",
};

export type Model = { parts: Part[]; markers: Marker[]; labels: Label[]; facts: ModelFacts };

// ---------------------------------------------------------------------------------------------
// Sizes (side-view units, about 1 mm)
// ---------------------------------------------------------------------------------------------

/** Half width of the face at the mouth (cheek to cheek / 2). */
export const FACE_HALF = 36;
/** Half width of the tongue body (at least: behind the tip it is as wide as the teeth, TONGUE_SEAL). */
export const TONGUE_HALF = 17;
/** The sides of the tongue go this far past the tongue side of the upper teeth: they press against
 *  them (t, s, k: the air can only go over the middle of the tongue). */
export const TONGUE_SEAL = 1.5;
/** For /l/ the sides of the tongue come down this far (the air goes out over them). */
export const LATERAL_DROP = 7;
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

/** x of the front of the middle upper front tooth. */
const UPPER_TOOTH_FRONT = Math.min(...UPPER_TOOTH.map((q) => q[0]));
/** How thick the teeth are from the outside of the arch to the tongue side. */
const TOOTH_THICK = 9;
/** The tongue side of the upper teeth seen from above, as (x, w) points from the middle back. */
const TEETH_INNER: Pt[] = [];
for (let s = 0; s <= 64; s++) {
  const a = archAt(s);
  TEETH_INNER.push([UPPER_TOOTH_FRONT + (a.x - archX(0)) + TOOTH_THICK * a.tw, Math.max(0, a.w - TOOTH_THICK * a.tx)]);
}
/** Depth (w) of the tongue side of the upper teeth at x: 0 behind the middle front teeth, about
 *  17 at the molars (what the sides of the tongue press against). */
export function teethInnerW(x: number): number {
  if (x <= TEETH_INNER[0][0]) return 0;
  for (let i = 1; i < TEETH_INNER.length; i++) {
    const [a, b] = [TEETH_INNER[i - 1], TEETH_INNER[i]];
    if (x <= b[0]) return lerp(a[1], b[1], (x - a[0]) / (b[0] - a[0] || 1));
  }
  return TEETH_INNER[TEETH_INNER.length - 1][1];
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
  // A narrow tip, then as wide as the teeth: the sides of the tongue touch the side teeth.
  const tipDist = (x: number, y: number) => Math.hypot(x - tip[0], y - tip[1]);
  const tongueHalf = (x: number, y: number) => {
    const d = tipDist(x, y);
    return Math.max(lerp(5, TONGUE_HALF, smooth(0, 30, d)), (teethInnerW(x) + TONGUE_SEAL) * smooth(2, 9, d));
  };
  const tongueDepth = tongue.map(([x, y]) => tongueHalf(x, y));
  // /l/: the tip stays on the ridge but the sides come down, away from the side teeth (the air
  // goes out there: the 3D view shows what the 2D side view can only draw as a dashed line).
  const lateral = air === "lateral";
  const tonguePlace = (u: number, v: number, w: number): P3 => {
    if (!lateral) return [u, v, w];
    const half = tongueHalf(u, v);
    const drop = LATERAL_DROP * smooth(0.35 * half, 0.85 * half, w) * smooth(5, 14, tipDist(u, v)) * (1 - smooth(112, 132, u));
    return [u, v + drop, w];
  };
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
    { id: "tongue", layer: 2, material: "tongue", outline: tongue, depth: tongueDepth, round: 7, place: tonguePlace },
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
  const labels = placeLabels(p, parts, vp);
  return { parts, markers, labels, facts };
}

// ---------------------------------------------------------------------------------------------
// Label points: on their own part, where no other part's cut face is in front of them
// ---------------------------------------------------------------------------------------------

/** Point in a closed outline (even-odd). */
export function insideOutline([x, y]: Pt, o: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = o.length - 1; i < o.length; j = i++) {
    const [xi, yi] = o[i];
    const [xj, yj] = o[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Distance from a point to a closed outline: positive inside, negative outside. */
export function outlineMargin(q: Pt, o: Pt[]): number {
  let d = Infinity;
  for (let i = 0; i < o.length; i++) {
    const a = o[i];
    const b = o[(i + 1) % o.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = clamp(((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1));
    d = Math.min(d, Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy));
  }
  return insideOutline(q, o) ? d : -d;
}

/** A part's cut face as (x, y) when it lies on the cut (w about 0), else null (teeth further along the arch, cheek, throat). */
export function cutOutline(part: Part): Pt[] | null {
  const pts = part.outline.map(([u, v]) => part.place(u, v, part.from ?? 0));
  if (pts.some((q) => q[2] > 0.5)) return null;
  return pts.map((q): Pt => [q[0], q[1]]);
}

/** How deep (w) the label points sit: just under the cut face, so a look at the cut from an angle sees them. */
export const LABEL_W = 0.5;
/** A label point is at least this far inside its own part's cut face... */
export const LABEL_INSIDE = 0.8;
/** ...and at least this far from the cut face of any part painted in front of it. */
export const LABEL_CLEAR = 1.5;
/** The tongue tip label stays this close to the tip. */
export const TIP_REACH = 10;

/** How well q works for a label on `own`: the smaller of its margin inside own and its distance
 *  from every cut face painted in front of own (layer), minus nothing else. */
function labelScore(q: Pt, own: Pt[], front: Pt[][]): number {
  let s = outlineMargin(q, own) - LABEL_INSIDE;
  for (const o of front) s = Math.min(s, -outlineMargin(q, o) - LABEL_CLEAR);
  return s;
}

/** The first candidate that is inside own and clear of the parts in front, else the best one. */
function pickPoint(cands: Pt[], own: Pt[], front: Pt[][]): Pt {
  let best = cands[0];
  let bestScore = -Infinity;
  for (const q of cands) {
    const s = labelScore(q, own, front);
    if (s >= 0) return q;
    if (s > bestScore) [best, bestScore] = [q, s];
  }
  return best;
}

function placeLabels(p: Pose, parts: Part[], vp: Pt[]): Label[] {
  const cuts = new Map<string, { o: Pt[]; layer: number }>();
  for (const pt of parts) {
    const o = cutOutline(pt);
    if (o) cuts.set(pt.id, { o, layer: pt.layer });
  }
  const own = (id: string) => cuts.get(id)?.o ?? [];
  const inFront = (id: string) => [...cuts.entries()].filter(([k, c]) => k !== id && c.layer > (cuts.get(id)?.layer ?? 0)).map(([, c]) => c.o);
  const at = (id: LabelId, q: Pt): Label => ({ id, at: [q[0], q[1], LABEL_W], part: LABEL_PART[id] });

  // Tongue tip: from the tip toward the blade (and a little down into the tongue) until the point
  // is inside the tongue and clear of the teeth and lips; above the lower teeth's edge when it can
  // be (then the 3/4 and front views see it over the lower teeth).
  const tongue = tonguePoints(p);
  const blade = tongue[tongue.length - 1];
  const tipCands: Pt[] = [];
  for (let k = 0; k <= 20; k++) {
    const t = k / 20;
    const q: Pt = [lerp(p.tip[0], blade[0], t), lerp(p.tip[1], blade[1], t)];
    for (const down of [1, 1.8, 2.6, 3.4]) tipCands.push([q[0], q[1] + down]);
  }
  // Never far from the tip (a dot on the middle of the tongue would not be the tip).
  const near = tipCands.filter((q) => Math.hypot(q[0] - p.tip[0], q[1] - p.tip[1]) <= TIP_REACH);
  const edge = lowerIncisorTip(p.jaw)[1];
  const above = near.filter((q) => q[1] < edge - 0.5);
  const tongueFront = inFront("tongue");
  const ownTongue = own("tongue");
  let tipAt = pickPoint(above.length ? above : near, ownTongue, tongueFront);
  if (labelScore(tipAt, ownTongue, tongueFront) < 0) tipAt = pickPoint(near, ownTongue, tongueFront);

  // Lips: the middle of the upper lip's front (between its front and lowest points), moved back
  // into the lip until it is inside.
  const mid: Pt = [(p.ulf[0] + p.ulb[0]) / 2, (p.ulf[1] + p.ulb[1]) / 2];
  const lipCands: Pt[] = [];
  for (let k = 0; k <= 16; k++) lipCands.push([mid[0] + k * 0.5, mid[1] - k * 0.15]);
  const lipAt = pickPoint(lipCands, own("upper"), inFront("upper"));

  return [
    at("lips", lipAt),
    at("teeth", [UPPER_INCISOR_TIP[0] + 1.5, UPPER_INCISOR_TIP[1] - 0.5]),
    at("ridge", [RIDGE[0] + 1, RIDGE[1] - 2]),
    at("softPalate", vp[7]),
    at("tongueTip", tipAt),
  ];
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

// ---------------------------------------------------------------------------------------------
// Label dots: is the dot on its own part?
// ---------------------------------------------------------------------------------------------

/** A ray through the dot may meet another part at most this far behind the label point (side
 *  units): farther, the ray went past the edge of the label's part (the dot hangs over it). */
export const DOT_BEHIND = 10;
/** ...and at most this far in front of it (a part touching it, like the tongue tip on the ridge). */
export const DOT_TOUCH = 1;

/**
 * Is the first hit of a ray through a pixel of a label's dot fine for that label? Its own part
 * (any tooth of the same row counts for the teeth) not more than ownAhead in front of the point,
 * or another part about as deep as the point (they touch). Another part in front of the point
 * (the lower teeth before the tongue tip) or far behind it (the dot hangs over the edge of its
 * part) is not; no hit at all (the background) is checked by the caller.
 * delta = hit distance - point distance (negative: in front of the point).
 */
export function dotHitOk(hitPart: string, delta: number, ownPart: string, ownAhead: number): boolean {
  if (partRow(hitPart) === partRow(ownPart)) return delta > -ownAhead;
  return delta >= -DOT_TOUCH && delta <= DOT_BEHIND;
}

/** The row of a part: every tooth of a row counts as one part (upperTooth0..6 -> upperTooth). */
export function partRow(id: string): string {
  return id.replace(/\d+$/, "");
}

/** The first part a ray through a pixel of a dot meets (delta: its distance - the point's), or null (background). */
export type DotHit = { part: string; delta: number } | null;

/** Rays through the middle of the dot (a 3 x 3 grid 0.5 px apart) and 1 px around it must all
 *  meet its OWN part: the dot's middle is never on another part (a dot moved onto the tongue, the
 *  lower teeth, a thin seam between two parts...). */
export const DOT_CORE_PX = 1;
/** Rays on a ring this far out (the 8 px dot): its own part, a part touching it, or a part in
 *  contact with it (dotContacts). */
export const DOT_RING_PX = 3.5;
/** A part in contact with the label's part (the lower lip under the upper teeth for f v) may be
 *  this far behind the point at the ring: it is the part the steps name it touching. */
export const DOT_CONTACT_BEHIND = 16;
const CORE: [number, number][] = [
  [0, 0],
  [DOT_CORE_PX, 0],
  [-DOT_CORE_PX, 0],
  [0, DOT_CORE_PX],
  [0, -DOT_CORE_PX],
  [0.5, 0],
  [-0.5, 0],
  [0, 0.5],
  [0, -0.5],
  [0.5, 0.5],
  [-0.5, 0.5],
  [0.5, -0.5],
  [-0.5, -0.5],
];
const RING: [number, number][] = Array.from({ length: 8 }, (_, k) => [DOT_RING_PX * Math.cos((k * Math.PI) / 4), DOT_RING_PX * Math.sin((k * Math.PI) / 4)]);
/** Where a dot may go (px from its point) when it does not fit there: 2 px, then 4 px, straight and diagonal. */
export const DOT_MOVES: [number, number][] = [[0, 0]];
for (const d of [2, 4]) {
  const k = d * Math.SQRT1_2;
  DOT_MOVES.push([0, -d], [0, d], [-d, 0], [d, 0], [-k, -k], [k, -k], [-k, k], [k, k]);
}

/** Is a ray's first hit the label's own part (or the same tooth row), not more than ownAhead in front of the point? */
export function dotOnOwn(hit: DotHit, ownPart: string, ownAhead: number): boolean {
  return !!hit && partRow(hit.part) === partRow(ownPart) && hit.delta > -ownAhead;
}

/** Is a ray on the dot's ring fine: dotHitOk, or a part in contact with the label's part (dotContacts)? */
export function dotRingOk(hit: DotHit, ownPart: string, ownAhead: number, contacts: readonly string[]): boolean {
  if (!hit) return false;
  if (dotHitOk(hit.part, hit.delta, ownPart, ownAhead)) return true;
  return contacts.includes(partRow(hit.part)) && hit.delta >= -DOT_TOUCH && hit.delta <= DOT_CONTACT_BEHIND;
}

/**
 * The parts (rows) in contact with a label for this pose (what the steps say touches it). Keyed by
 * the label, not its part: the lips and the ridge are both on the "upper" part, and the tongue on
 * the ridge must not count for the lips (nor the closed lower lip for the ridge).
 */
export function dotContacts(f: ModelFacts, id: LabelId): string[] {
  const out: string[] = [];
  switch (id) {
    case "teeth":
      if (f.teethOnLip) out.push("jaw"); // f v: the upper teeth on the lower lip
      if (f.tipBetweenTeeth) out.push("tongue", "lowerTooth");
      break;
    case "tongueTip":
      if (f.tipBetweenTeeth) out.push("upperTooth", "lowerTooth");
      if (f.tipContact) out.push("upper");
      if (f.backContact) out.push("velum");
      break;
    case "lips":
      if (f.lipsClosed) out.push("jaw");
      break;
    case "ridge":
      if (f.tipContact) out.push("tongue");
      break;
    case "softPalate":
      if (f.backContact) out.push("tongue");
      break;
  }
  return out;
}

/** A core ray that misses its part is tried again this far (px) to each side: a ray exactly on the
 *  edge two triangles of the part share can miss both (rounding), which is not a hole in the part. */
export const DOT_SEAM_PX = 0.25;

/** Is the core ray at (x, y) on the label's own part: the ray itself, or both rays DOT_SEAM_PX to
 *  its left and right, or both above and below it (a seam inside the part, never its outer edge:
 *  across a real edge one of the two lands on the other part). */
export function coreRayOk(cast: (dx: number, dy: number) => DotHit, x: number, y: number, ownPart: string, ownAhead: number): boolean {
  const on = (dx: number, dy: number) => dotOnOwn(cast(x + dx, y + dy), ownPart, ownAhead);
  if (on(0, 0)) return true;
  const s = DOT_SEAM_PX;
  return (on(-s, 0) && on(s, 0)) || (on(0, -s) && on(0, s));
}

/**
 * Where a label's dot can go. cast(dx, dy): the first hit through the pixel (dx, dy) px from the
 * label point. core: the first move whose middle rays (DOT_CORE_PX) all meet the label's own part
 * (coreRayOk: a ray on a seam inside the part counts);
 * ring: the first move that also has every ring ray fine (dotRingOk), or null. With full false
 * only the core is checked (cheap: while the model moves) and ring is null.
 * moves: the order to try (the spot the dot was at first keeps it still).
 */
export function findDotSpot(
  cast: (dx: number, dy: number) => DotHit,
  ownPart: string,
  opts: { ownAhead: number; contacts: readonly string[]; full: boolean; moves?: readonly [number, number][] },
): { core: [number, number] | null; ring: [number, number] | null } {
  let core: [number, number] | null = null;
  for (const [nx, ny] of opts.moves ?? DOT_MOVES) {
    if (!CORE.every(([ox, oy]) => coreRayOk(cast, nx + ox, ny + oy, ownPart, opts.ownAhead))) continue;
    core ??= [nx, ny];
    if (!opts.full) break;
    if (RING.every(([ox, oy]) => dotRingOk(cast(nx + ox, ny + oy), ownPart, opts.ownAhead, opts.contacts))) return { core, ring: [nx, ny] };
  }
  return { core, ring: null };
}

/** Moves to try for a dot, the one it was at first (deduped). */
export function dotMoves(first: [number, number] | undefined): [number, number][] {
  if (!first) return DOT_MOVES;
  return [first, ...DOT_MOVES.filter(([x, y]) => Math.abs(x - first[0]) > 0.01 || Math.abs(y - first[1]) > 0.01)];
}

/** The view turns faster than this (degrees a second): the labels fade out (a check every 200 ms
 *  would leave a dot on the wrong part for a moment)... */
export const FAST_TURN = 90;
/** ...and show again (after a full check) once it turns slower than this (no flicker around one speed). */
export const SLOW_TURN = 40;

/** How fast the view turns (degrees a second) after a frame dt ms after the last one: smoothed over
 *  about two frames at 60 Hz, so a long pause (no frame for 100 ms) brings it to about 0 at once. */
export function turnSpeed(prevSpeed: number, from: View, to: View, dt: number): number {
  const ms = Math.max(8, dt);
  const now = (Math.hypot(to.yaw - from.yaw, to.pitch - from.pitch) / ms) * 1000;
  const keep = Math.pow(0.4, ms / 16);
  return prevSpeed * keep + now * (1 - keep);
}

/** Are the labels hidden for a fast turn: on above FAST_TURN, off again only below SLOW_TURN. */
export function turningFast(wasFast: boolean, speed: number): boolean {
  return wasFast ? speed >= SLOW_TURN : speed > FAST_TURN;
}

/** Two dots nearer than this (px) are hard to tell apart: the less important one moves along its part. */
export const DOT_APART = 8;

/** A label's dot after a check: shown, where (px from its point), and how many full checks in a row
 *  found only its middle on its part (a shown dot hides after DOT_FAILS of them: no flicker). */
export type DotState = { shown: boolean; spot: [number, number]; fails: number };
export const DOT_FAILS = 2;

/**
 * What a check decides for one label (pure; the scene casts the rays).
 * - middle not on its own part anywhere: hidden at once (never a dot on another part);
 * - middle and ring fine: shown there;
 * - middle fine, ring not: shown when the label matters most for the sound (labelPriority first:
 *   the teeth for f v), or for up to DOT_FAILS - 1 more checks when it was shown (not on a
 *   forced check: a new sound or a jump of the view); else hidden.
 * In a cheap check (full false: the ring is not known) a shown label stays shown where its middle
 * fits; a hidden one shows only when it matters most.
 */
export function decideDot(found: { core: [number, number] | null; ring: [number, number] | null }, prev: DotState | undefined, opts: { full: boolean; first: boolean; forced: boolean }): DotState {
  if (!found.core) return { shown: false, spot: [0, 0], fails: 0 };
  if (!opts.full) {
    const keep = opts.first || (!!prev?.shown && !opts.forced);
    return { shown: keep, spot: found.core, fails: prev?.fails ?? 0 };
  }
  if (found.ring) return { shown: true, spot: found.ring, fails: 0 };
  if (opts.first) return { shown: true, spot: found.core, fails: 0 };
  const fails = (prev?.shown ? prev.fails : DOT_FAILS) + 1;
  if (prev?.shown && !opts.forced && fails < DOT_FAILS) return { shown: true, spot: found.core, fails };
  return { shown: false, spot: [0, 0], fails: 0 };
}

// ---------------------------------------------------------------------------------------------
// Label texts: where each text goes on screen (pure; the scene measures the texts and calls it)
// ---------------------------------------------------------------------------------------------

/** Where each label's text sits from its point (CSS px), seen from the side: away from the mouth. */
export const LABEL_OFFSET: Record<LabelId, [number, number]> = {
  lips: [-38, 6],
  teeth: [-26, -34],
  ridge: [14, -40],
  softPalate: [30, -30],
  tongueTip: [16, 38],
};
/** From the front the cut is on the right and the face on the left: labels go to the empty right side. */
export const LABEL_OFFSET_FRONT: Record<LabelId, [number, number]> = {
  lips: [56, 34],
  teeth: [56, -34],
  ridge: [56, -60],
  softPalate: [56, -84],
  tongueTip: [56, 66],
};
/** Around this yaw the labels move from LABEL_OFFSET to LABEL_OFFSET_FRONT... */
export const FRONT_YAW = 56;
/** ...blended over this many degrees on each side (no jump of the texts in one frame). */
export const FRONT_BLEND = 8;
/** Space kept free at the edge of the box, between two texts, and around a label point (half size). */
export const TEXT_PAD = 4;
export const TEXT_GAP = 2;
export const TEXT_DOT = 7;

/** How much of a text lies on the far side of its offset: 1 (text left of / above the point) to
 *  0 (right of / below it), 0.5 for an offset near 0 (text centred on the line). */
export function offsetAnchor(d: number): number {
  return clamp(0.5 - d / 10);
}

/**
 * A label's text offset at a yaw: dx, dy from the point and the anchors ax, ay (offsetAnchor).
 * The side table is blended into the front one around FRONT_YAW, anchors too, so the text
 * slides across in a few degrees instead of jumping from one side of the point to the other.
 */
export function labelOffset(id: LabelId, yaw: number): { dx: number; dy: number; ax: number; ay: number } {
  const k = smooth(FRONT_YAW - FRONT_BLEND, FRONT_YAW + FRONT_BLEND, yaw);
  const [a, b] = [LABEL_OFFSET[id], LABEL_OFFSET_FRONT[id]];
  return { dx: lerp(a[0], b[0], k), dy: lerp(a[1], b[1], k), ax: lerp(offsetAnchor(a[0]), offsetAnchor(b[0]), k), ay: lerp(offsetAnchor(a[1]), offsetAnchor(b[1]), k) };
}

/**
 * Which label matters most for a shape (first = keep it longest when the box is too small for
 * all the texts): the parts its description and steps name most. t d θ: the tongue tip; k g: the
 * soft palate; f v: the teeth; p b m, vowels and ʃ ʒ: the lips.
 */
export function labelPriority(f: ShapeFacts): LabelId[] {
  const score: Record<LabelId, number> = { tongueTip: 0, lips: 0, teeth: 0, ridge: 0, softPalate: 0 };
  if (f.tongue === "tipLow") {
    score.tongueTip += 1;
    score.teeth += 0.5; // "tip behind the lower teeth"
  } else {
    // A tip that touches (t d n l, θ ð, tʃ dʒ) matters more than one that only comes close (s z ʃ ʒ).
    score.tongueTip += f.tongue === "tipRidge" || f.tongue === "tipBetween" || f.tongue === "tipBehindRidgeTouch" ? 4 : 3;
    if (f.tongue === "tipBetween") score.teeth += 2;
    else if (f.tongue !== "tipCurled") score.ridge += 2;
  }
  if (f.lips === "closed") score.lips += 4;
  else if (f.lips === "teethOnLip") {
    score.teeth += 4;
    score.lips += 3;
  } else if (f.lips === "roundedOut") score.lips += 3.5;
  else if (f.lips === "neutral") score.lips += 1.5; // "relax your lips"
  else score.lips += 2;
  if (f.back === "velar") score.softPalate += 4;
  if (f.nose) score.softPalate += 2.5;
  const order: LabelId[] = ["tongueTip", "lips", "teeth", "ridge", "softPalate"];
  return [...order].sort((a, b) => score[b] - score[a] || order.indexOf(a) - order.indexOf(b));
}

/** A shown label: its point (x, y) and the size of its text (CSS px). */
export type TextIn = { id: LabelId; x: number; y: number; w: number; h: number };
/** Where its text goes (left, top in box px); hidden: no room left for it (the whole label hides). */
export type TextOut = { id: LabelId; x: number; y: number; w: number; h: number; left: number; top: number; hidden: boolean };

type Rect = { left: number; top: number; w: number; h: number };
const rectsOverlap = (a: Rect, b: Rect, gap = 0) => a.left < b.left + b.w + gap && b.left < a.left + a.w + gap && a.top < b.top + b.h + gap && b.top < a.top + a.h + gap;
/** Do two label texts overlap (they must keep at least TEXT_GAP between them)? */
export function textsOverlap(a: Rect, b: Rect): boolean {
  return rectsOverlap(a, b, TEXT_GAP - 0.01);
}
/** The point of a text nearest to its label point: where the leader line ends. */
export function leaderEnd(b: { x: number; y: number } & Rect): [number, number] {
  return [Math.min(Math.max(b.x, b.left), b.left + b.w), Math.min(Math.max(b.y, b.top), b.top + b.h)];
}
/** Do the segments p1-p2 and q1-q2 cross (not just touch)? */
export function segmentsCross(p1: [number, number], p2: [number, number], q1: [number, number], q2: [number, number]): boolean {
  const o = (a: [number, number], b: [number, number], c: [number, number]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return o(q1, q2, p1) * o(q1, q2, p2) < 0 && o(p1, p2, q1) * o(p1, p2, q2) < 0;
}
/** How long a piece of the segment p1-p2 runs inside a rect (0: it misses it or only touches its edge). */
export function segmentInRect(p1: [number, number], p2: [number, number], r: Rect): number {
  // Liang-Barsky: clip the segment to the rect shrunk by a hair.
  const e = 0.5;
  const [x0, y0] = p1;
  const dx = p2[0] - x0;
  const dy = p2[1] - y0;
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [
    [-dx, x0 - (r.left + e)],
    [dx, r.left + r.w - e - x0],
    [-dy, y0 - (r.top + e)],
    [dy, r.top + r.h - e - y0],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return 0;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return 0;
  }
  return (t1 - t0) * Math.hypot(dx, dy);
}
/** Does the segment p1-p2 pass through the inside of a rect (not just touch its edge)? */
export function segmentHitsRect(p1: [number, number], p2: [number, number], r: Rect): boolean {
  return segmentInRect(p1, p2, r) > 0;
}
/** A leader shorter than this is not drawn (components/mouth-3d-scene.ts). */
export const LEADER_MIN = 5;
/** layoutTexts: cost per px of a leader under another label's text (more makes texts hop: 1.5 already
 *  moved one 144 px in a degree in the turning test). */
const LEADER_UNDER_COST = 1;

/**
 * Places the label texts in a W x H box. Each text starts at its offset from its point, kept
 * inside the box. Then, from the top down,
 * every text takes the free spot nearest to where it wanted to be: never on another text (at
 * least TEXT_GAP apart), inside the box, and if it can be, off every label point and with a leader
 * that crosses no other leader (texts pushed to the same edge stack in a column). When a text
 * finds no free spot, the label that matters least (the end of `priority`) is hidden and the
 * texts are placed again, so a text is never drawn on top of another one.
 * prev: last frame's result. Between two free spots about as near, a text keeps the one nearer
 * to where it was (no flipping from above to below while the model turns). Crossing leaders
 * cost a lot instead of swapping two texts outright (a swap made texts jump ~130 px in one degree);
 * a leader running under another text costs a little per px (the texts are drawn above it).
 */
export function layoutTexts(items: TextIn[], W: number, H: number, yaw: number, priority: LabelId[], prev: TextOut[] = []): TextOut[] {
  const pad = TEXT_PAD;
  const fitL = (l: number, w: number) => Math.min(Math.max(l, pad), Math.max(pad, W - pad - w));
  const fitT = (t: number, h: number) => Math.min(Math.max(t, pad), Math.max(pad, H - pad - h));
  type B = TextOut & { dx: number; dy: number; ax: number; ay: number; wantL: number; wantT: number };
  const boxes: B[] = items.map((it) => ({ ...it, ...labelOffset(it.id, yaw), left: 0, top: 0, wantL: 0, wantT: 0, hidden: false }));
  const atOffset = (b: B) => {
    b.left = b.x + b.dx - b.w * b.ax;
    b.top = b.y + b.dy - b.h * b.ay;
  };
  boxes.forEach(atOffset);
  for (const b of boxes) {
    b.wantL = fitL(b.left, b.w);
    b.wantT = fitT(b.top, b.h);
  }
  const rank = (id: LabelId) => {
    const i = priority.indexOf(id);
    return i < 0 ? priority.length : i;
  };
  const before = new Map(prev.filter((b) => !b.hidden).map((b) => [b.id, b]));
  const inBox = (r: Rect) => r.left >= pad - 0.01 && r.top >= pad - 0.01 && r.left + r.w <= W - pad + 0.01 && r.top + r.h <= H - pad + 0.01;

  /** Places the shown texts top-down; returns false when one finds no free spot. */
  const place = (shown: B[]): boolean => {
    const order = [...shown].sort((a, b) => a.wantT - b.wantT || a.wantL - b.wantL);
    const done: B[] = [];
    for (const a of order) {
      const lefts = new Set([a.wantL]);
      const tops = new Set([a.wantT]);
      // Where the text was last frame (same place next to its point).
      const was = before.get(a.id);
      const wasL = was ? fitL(a.x + was.left - was.x, a.w) : null;
      const wasT = was ? fitT(a.y + was.top - was.y, a.h) : null;
      if (wasL !== null && wasT !== null) {
        lefts.add(wasL);
        tops.add(wasT);
      }
      for (const b of done) {
        lefts.add(fitL(b.left + b.w + TEXT_GAP, a.w)).add(fitL(b.left - TEXT_GAP - a.w, a.w)).add(fitL(b.left, a.w));
        tops.add(fitT(b.top + b.h + TEXT_GAP, a.h)).add(fitT(b.top - TEXT_GAP - a.h, a.h));
      }
      for (const d of shown) {
        const m = TEXT_DOT + 0.5; // a hair off the dot (no flip on rounding)
        lefts.add(fitL(d.x + m, a.w)).add(fitL(d.x - m - a.w, a.w));
        tops.add(fitT(d.y + m, a.h)).add(fitT(d.y - m - a.h, a.h));
      }
      let best: Rect | null = null;
      let bestCost = Infinity;
      for (const left of lefts) {
        for (const top of tops) {
          const r = { left, top, w: a.w, h: a.h };
          if (!inBox(r) && (left !== a.wantL || top !== a.wantT)) continue; // a text bigger than the box keeps its spot
          if (done.some((b) => textsOverlap(r, b))) continue;
          let cost = Math.abs(left - a.wantL) * 1.2 + Math.abs(top - a.wantT);
          if (wasL !== null && wasT !== null) cost += (Math.abs(left - wasL) * 1.2 + Math.abs(top - wasT)) * 0.3;
          for (const d of shown) if (rectsOverlap(r, { left: d.x - TEXT_DOT, top: d.y - TEXT_DOT, w: TEXT_DOT * 2, h: TEXT_DOT * 2 })) cost += 400;
          const end = leaderEnd({ x: a.x, y: a.y, ...r });
          const drawn = Math.hypot(end[0] - a.x, end[1] - a.y) >= LEADER_MIN;
          for (const b of done) {
            const bEnd = leaderEnd(b);
            if (segmentsCross([a.x, a.y], end, [b.x, b.y], bEnd)) cost += 150;
            // A leader under another text (the texts are drawn above every leader, so it looks
            // cut): a cost for every px of it under the text (it grows smoothly: no jumps).
            if (drawn) cost += segmentInRect([a.x, a.y], end, b) * LEADER_UNDER_COST;
            if (Math.hypot(bEnd[0] - b.x, bEnd[1] - b.y) >= LEADER_MIN) cost += segmentInRect([b.x, b.y], bEnd, r) * LEADER_UNDER_COST;
          }
          if (cost < bestCost) [best, bestCost] = [r, cost];
        }
      }
      if (!best) return false;
      a.left = (best as Rect).left;
      a.top = (best as Rect).top;
      done.push(a);
    }
    return true;
  };

  let shown = [...boxes];
  while (shown.length && !place(shown)) {
    const drop = shown.reduce((m, b) => (rank(b.id) > rank(m.id) ? b : m));
    drop.hidden = true;
    shown = shown.filter((b) => b !== drop);
  }
  // Last check over every pair (never expected to fire): the less important of two texts that
  // still overlap hides.
  for (let again = true; again; ) {
    again = false;
    const vis = boxes.filter((b) => !b.hidden);
    for (let i = 0; i < vis.length && !again; i++) {
      for (let j = i + 1; j < vis.length && !again; j++) {
        if (!textsOverlap(vis[i], vis[j])) continue;
        (rank(vis[i].id) > rank(vis[j].id) ? vis[i] : vis[j]).hidden = true;
        again = true;
      }
    }
  }
  return boxes.map(({ id, x, y, w, h, left, top, hidden }) => ({ id, x, y, w, h, left, top, hidden }));
}
