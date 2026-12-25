// Mouth shapes for every English sound the app scores (Azure en-US phonemes, lib/phonemes.ts),
// as articulation parameters (lips, jaw, tongue, voice, nose), and the geometry that turns them
// into two schematic SVG views: the lips from the front and a side (mid-sagittal) cut.
// No React and no runtime imports: scripts/mouth-shapes.test.mjs checks the data and geometry.
// Phonetics: General American (Ladefoged & Johnson, "A Course in Phonetics"; Rachel's English).
// Diagrams are schematic, not to scale; components/mouth-diagram.tsx draws them.

/** Where the tongue tip is. */
export type TipPlace =
  | "low" // resting behind the lower front teeth (vowels, k g ŋ, h)
  | "dental" // between the teeth (θ ð)
  | "alveolar" // touching the ridge behind the upper teeth (t d n l)
  | "nearAlveolar" // very close to the ridge, a narrow gap (s z)
  | "postalveolar" // just behind the ridge, blade raised, a wider gap (ʃ ʒ)
  | "postalveolarStop" // touching just behind the ridge (start of tʃ dʒ: like t, a bit further back)
  | "retroflex"; // curled up and back, not touching anything (r ɝ)

/** How the air goes out. */
export type Airflow =
  | "smooth" // vowels, w j r: open passage, no noise
  | "stop" // the air is blocked, then released in a burst (p b t d k g)
  | "friction" // a narrow gap makes a hiss (f v θ ð s z ʃ ʒ)
  | "nasal" // the mouth is closed somewhere, air goes out of the nose (m n ŋ)
  | "lateral" // air goes out around the sides of the tongue (l)
  | "glottal"; // a breath from the throat (h)

export type Shape = {
  /**
   * -1 spread (smile), 0 neutral, 1 rounded and pushed forward. From ROUND_SLIGHT the lips are
   * slightly rounded (ʊ ɔ ɝ r), from ROUND_OUT rounded and pushed out (u w ʃ ʒ tʃ dʒ, end of oʊ);
   * at SPREAD or below they are spread (i æ s j). In between: relaxed (ɪ ɛ ə ʌ ɑ).
   */
  lips: number;
  /** Both lips pressed together (p b m). */
  lipsClosed?: boolean;
  /** Upper front teeth resting on the lower lip (f v). */
  teethOnLip?: boolean;
  /** 0 teeth together .. 1 mouth wide open. */
  jaw: number;
  tip: TipPlace;
  /** Tongue body: 0 low .. 1 high (just under the roof of the mouth, not touching). */
  height: number;
  /** Tongue body: 0 back .. 1 front. */
  front: number;
  /** The back of the tongue touches the soft palate (k g ŋ). */
  velar?: boolean;
  voiced: boolean;
  /** The soft palate is down, so air also goes out of the nose. */
  nasal?: boolean;
  air: Airflow;
};

export const ROUND_SLIGHT = 0.3;
export const ROUND_OUT = 0.8;
export const SPREAD = -0.3;

export type SoundGroup = "vowel" | "diphthong" | "stop" | "fricative" | "affricate" | "nasal" | "approximant";

export const GROUPS: SoundGroup[] = ["vowel", "diphthong", "stop", "fricative", "affricate", "nasal", "approximant"];

// ---------------------------------------------------------------------------------------------
// Articulation data
// ---------------------------------------------------------------------------------------------

// Vowels: tongue height / frontness from the GA vowel chart; jaw follows height. Lips: spread only
// for the tense /i/ (and /e/, /æ/), relaxed for the lax /ɪ/ /ɛ/ ("don't smile"); slightly rounded
// for /ʊ/ /ɔ/ /ɝ/, rounded and pushed out for /u/. Only the tongue tip of /ɝ/ is not low.
const v = (height: number, front: number, lips: number, jaw: number): Shape => ({ lips, jaw, tip: "low", height, front, voiced: true, air: "smooth" });

const IY = v(0.95, 0.95, -1, 0.12); // i: sheep
const IH = v(0.78, 0.8, -0.15, 0.22); // ɪ: ship (lips relaxed)
const E = v(0.68, 0.9, -0.6, 0.25); // e: start of eɪ
const EH = v(0.5, 0.85, -0.15, 0.42); // ɛ: bed (lips relaxed)
const AE = v(0.15, 0.9, -0.8, 0.7); // æ: cat
const AA = v(0, 0.12, 0, 0.85); // ɑ: hot
const AO = v(0.25, 0.15, 0.55, 0.65); // ɔ: law
const AH = v(0.35, 0.45, 0, 0.5); // ʌ: cup
const AX = v(0.5, 0.5, 0, 0.3); // ə: about
const UH = v(0.75, 0.22, 0.5, 0.25); // ʊ: book
const UW = v(0.95, 0.1, 1, 0.15); // u: food
const O = v(0.6, 0.12, 0.6, 0.35); // o: start of oʊ (lightly rounded)
const OU = v(0.8, 0.2, 0.85, 0.2); // ʊ at the end of oʊ: the lips get rounder and push forward
const A = v(0.05, 0.55, -0.2, 0.8); // a: start of aɪ aʊ
const ER: Shape = { lips: 0.35, jaw: 0.28, tip: "retroflex", height: 0.55, front: 0.45, voiced: true, air: "smooth" }; // ɝ: bird

// Consonants: a relaxed tongue body (as for /ə/) unless the sound needs it somewhere else.
const c = (s: Partial<Shape> & Pick<Shape, "tip" | "voiced" | "air">): Shape => ({ lips: 0, jaw: 0.12, height: 0.45, front: 0.5, ...s });

const P = c({ lipsClosed: true, tip: "low", voiced: false, air: "stop" });
const T = c({ tip: "alveolar", jaw: 0.1, voiced: false, air: "stop" });
const K = c({ tip: "low", height: 1, front: 0.08, velar: true, jaw: 0.18, voiced: false, air: "stop" });
const F = c({ teethOnLip: true, tip: "low", voiced: false, air: "friction" });
const TH = c({ tip: "dental", jaw: 0.16, voiced: false, air: "friction" });
const S = c({ tip: "nearAlveolar", lips: -0.3, jaw: 0.05, height: 0.6, front: 0.65, voiced: false, air: "friction" });
const SH = c({ tip: "postalveolar", lips: 0.85, jaw: 0.08, height: 0.65, front: 0.7, voiced: false, air: "friction" });
const CH0 = c({ tip: "postalveolarStop", lips: 0.85, jaw: 0.08, height: 0.65, front: 0.7, voiced: false, air: "stop" });
const R = c({ tip: "retroflex", lips: 0.5, jaw: 0.18, height: 0.5, front: 0.4, voiced: true, air: "smooth" });
const L = c({ tip: "alveolar", jaw: 0.2, height: 0.35, front: 0.45, voiced: true, air: "lateral" });
const W0 = c({ tip: "low", lips: 1, jaw: 0.12, height: 0.97, front: 0.1, voiced: true, air: "smooth" });
const Y0 = c({ tip: "low", lips: -0.5, jaw: 0.1, height: 0.98, front: 0.95, voiced: true, air: "smooth" });
const H = c({ tip: "low", jaw: 0.35, voiced: false, air: "glottal" });

const voice = (s: Shape): Shape => ({ ...s, voiced: true });
const nasal = (s: Shape): Shape => ({ ...s, voiced: true, nasal: true, air: "nasal" });
// A glide or diphthong ends in a vowel; the airflow and voice of the first shape are used.
const glideEnd = (s: Shape, end: Shape): Shape => ({ ...end, voiced: s.voiced, air: s.air });

export type MouthSound = {
  phoneme: string; // Azure symbol
  ipa: string; // lib/phonemes.ts symbol, without slashes
  group: SoundGroup;
  /** One shape, or two for sounds that move (diphthongs, glides, affricates): start, end. */
  shapes: [Shape] | [Shape, Shape];
};

/** Every Azure en-US phoneme. "hh" is the same sound as "h" (Azure returns either). */
export const MOUTH_SOUNDS: MouthSound[] = [
  { phoneme: "iy", ipa: "i", group: "vowel", shapes: [IY] },
  { phoneme: "ih", ipa: "ɪ", group: "vowel", shapes: [IH] },
  { phoneme: "eh", ipa: "ɛ", group: "vowel", shapes: [EH] },
  { phoneme: "ae", ipa: "æ", group: "vowel", shapes: [AE] },
  { phoneme: "aa", ipa: "ɑ", group: "vowel", shapes: [AA] },
  { phoneme: "ao", ipa: "ɔ", group: "vowel", shapes: [AO] },
  { phoneme: "ah", ipa: "ʌ", group: "vowel", shapes: [AH] },
  { phoneme: "ax", ipa: "ə", group: "vowel", shapes: [AX] },
  { phoneme: "er", ipa: "ɝ", group: "vowel", shapes: [ER] },
  { phoneme: "uh", ipa: "ʊ", group: "vowel", shapes: [UH] },
  { phoneme: "uw", ipa: "u", group: "vowel", shapes: [UW] },
  { phoneme: "ey", ipa: "eɪ", group: "diphthong", shapes: [E, IH] },
  { phoneme: "ay", ipa: "aɪ", group: "diphthong", shapes: [A, IH] },
  { phoneme: "oy", ipa: "ɔɪ", group: "diphthong", shapes: [AO, IH] },
  { phoneme: "aw", ipa: "aʊ", group: "diphthong", shapes: [A, UH] },
  { phoneme: "ow", ipa: "oʊ", group: "diphthong", shapes: [O, OU] },
  { phoneme: "p", ipa: "p", group: "stop", shapes: [P] },
  { phoneme: "b", ipa: "b", group: "stop", shapes: [voice(P)] },
  { phoneme: "t", ipa: "t", group: "stop", shapes: [T] },
  { phoneme: "d", ipa: "d", group: "stop", shapes: [voice(T)] },
  { phoneme: "k", ipa: "k", group: "stop", shapes: [K] },
  { phoneme: "g", ipa: "ɡ", group: "stop", shapes: [voice(K)] },
  { phoneme: "f", ipa: "f", group: "fricative", shapes: [F] },
  { phoneme: "v", ipa: "v", group: "fricative", shapes: [voice(F)] },
  { phoneme: "th", ipa: "θ", group: "fricative", shapes: [TH] },
  { phoneme: "dh", ipa: "ð", group: "fricative", shapes: [voice(TH)] },
  { phoneme: "s", ipa: "s", group: "fricative", shapes: [S] },
  { phoneme: "z", ipa: "z", group: "fricative", shapes: [voice(S)] },
  { phoneme: "sh", ipa: "ʃ", group: "fricative", shapes: [SH] },
  { phoneme: "zh", ipa: "ʒ", group: "fricative", shapes: [voice(SH)] },
  { phoneme: "h", ipa: "h", group: "fricative", shapes: [H] },
  { phoneme: "hh", ipa: "h", group: "fricative", shapes: [H] },
  { phoneme: "ch", ipa: "tʃ", group: "affricate", shapes: [CH0, SH] },
  { phoneme: "jh", ipa: "dʒ", group: "affricate", shapes: [voice(CH0), voice(SH)] },
  { phoneme: "m", ipa: "m", group: "nasal", shapes: [nasal(P)] },
  { phoneme: "n", ipa: "n", group: "nasal", shapes: [nasal(T)] },
  { phoneme: "ng", ipa: "ŋ", group: "nasal", shapes: [nasal(K)] },
  { phoneme: "l", ipa: "l", group: "approximant", shapes: [L] },
  { phoneme: "r", ipa: "r", group: "approximant", shapes: [R] },
  { phoneme: "w", ipa: "w", group: "approximant", shapes: [W0, glideEnd(W0, AX)] },
  { phoneme: "y", ipa: "j", group: "approximant", shapes: [Y0, glideEnd(Y0, AX)] },
];

const BY_PHONEME = new Map(MOUTH_SOUNDS.map((s) => [s.phoneme, s]));

/** The sound for an Azure phoneme (any case), or undefined when the app has no guide for it. */
export function mouthSound(phoneme: string): MouthSound | undefined {
  return BY_PHONEME.get(phoneme.toLowerCase());
}

/** The sounds shown in the guide: "hh" is left out (same as "h"). */
export const GUIDE_SOUNDS = MOUTH_SOUNDS.filter((s) => s.phoneme !== "hh");

// ---------------------------------------------------------------------------------------------
// Geometry. Side view: viewBox 0 0 200 200, the face looks left. Front view: viewBox 0 0 160 120.
// ---------------------------------------------------------------------------------------------

export type Pt = [number, number];

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const r1 = (n: number) => Math.round(n * 10) / 10;
const fmt = ([x, y]: Pt) => `${r1(x)} ${r1(y)}`;

/** The roof of the mouth, front to back: back of the upper teeth, ridge, hard palate. */
export const PALATE: Pt[] = [[56, 80], [61, 78], [65, 75], [72, 71], [86, 66], [100, 64], [114, 65], [126, 68]];
/** Where the soft palate hangs from. */
export const VELUM_ROOT: Pt = [126, 68];
/** The ridge behind the upper teeth (t d n l touch here). */
export const RIDGE: Pt = [61, 78];
export const UPPER_INCISOR_TIP: Pt = [50, 93];
/** The jaw turns around this point (schematic jaw joint). */
export const JAW_PIVOT: Pt = [165, 55];
export const MAX_JAW_DEG = 16;
/** The back wall of the throat. */
export const PHARYNX_X = 164;

/** Turns p around the jaw joint: opening the jaw moves the chin down. */
export function jawPoint(p: Pt, jaw: number): Pt {
  const a = (-jaw * MAX_JAW_DEG * Math.PI) / 180;
  const dx = p[0] - JAW_PIVOT[0];
  const dy = p[1] - JAW_PIVOT[1];
  return [JAW_PIVOT[0] + dx * Math.cos(a) - dy * Math.sin(a), JAW_PIVOT[1] + dx * Math.sin(a) + dy * Math.cos(a)];
}

function quad(p0: Pt, p1: Pt, p2: Pt, t: number): Pt {
  const u = 1 - t;
  return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
}

/** The soft palate as a quadratic curve [root, control, end]: raised (0) closes the way to the nose. */
export function velumCurve(velum: number): [Pt, Pt, Pt] {
  return [VELUM_ROOT, [lerp(146, 138, velum), lerp(68, 78, velum)], [lerp(158, 141, velum), lerp(80, 100, velum)]];
}

/** The y of the roof of the mouth (hard palate, then soft palate) at x, or null past it. */
export function roofY(x: number, velum = 0): number | null {
  for (let i = 0; i + 1 < PALATE.length; i++) {
    const [a, b] = [PALATE[i], PALATE[i + 1]];
    if (x >= a[0] && x <= b[0]) return lerp(a[1], b[1], (x - a[0]) / (b[0] - a[0]));
  }
  if (x > VELUM_ROOT[0]) {
    const [p0, p1, p2] = velumCurve(velum);
    let best: number | null = null;
    for (let i = 0; i <= 40; i++) {
      const p = quad(p0, p1, p2, i / 40);
      if (Math.abs(p[0] - x) < 0.6) best = best === null ? p[1] : Math.min(best, p[1]);
    }
    return best;
  }
  return null;
}

/** Every number the two views need; two poses can be blended (animation between two shapes). */
export type Pose = {
  round: number; // -1 spread .. 1 rounded
  jaw: number;
  ulb: Pt; // upper lip, lowest point
  ulf: Pt; // upper lip, front point
  lt: Pt; // lower lip, top point
  lf: Pt; // lower lip, front point
  tip: Pt;
  curl: number; // 0 tip forward .. 1 curled back
  body: Pt; // highest point of the tongue body
  velum: number; // 0 raised .. 1 lowered (air to the nose)
  teethOnLip: number; // 0..1
  tipDown: number; // 1 when the tip rests behind the lower teeth
};

const LIP_LINE = 91; // y where relaxed closed lips meet (side view)

/** The tongue tip target for a tip place, with the jaw open by jaw. */
function tipTarget(place: TipPlace, jaw: number): Pt {
  switch (place) {
    case "low":
      return jawPoint([61, 100], jaw);
    case "dental":
      return [48, (UPPER_INCISOR_TIP[1] + jawPoint([55, 92], jaw)[1]) / 2 + 0.5];
    case "alveolar":
      return [RIDGE[0] + 1, 77.7]; // on the ridge (roof at x 62: 77.25)
    case "nearAlveolar":
      return [RIDGE[0], RIDGE[1] + 3.4];
    case "postalveolar":
      return [69, 77];
    case "postalveolarStop":
      return [66, (roofY(66) ?? 74.4) + 0.4]; // just behind the ridge, touching
    case "retroflex":
      return [79, 80];
  }
}

/** How far the lips stick forward (side view units): a little for slight rounding, a lot from ROUND_OUT. */
export function lipPush(round: number): number {
  const rnd = Math.max(round, 0);
  return 2 * rnd + 4.5 * clamp((rnd - 0.5) / (ROUND_OUT - 0.5));
}

/** Shape -> Pose (numbers in view coordinates). */
export function poseOf(s: Shape): Pose {
  const round = clamp(s.lips, -1, 1);
  const rnd = Math.max(round, 0);
  const spr = Math.max(-round, 0);
  const fwd = lipPush(round);
  // Upper lip: pushed-out lips stick forward (slight rounding barely), spread pulls it back and up
  // (shows the top teeth).
  const ulb: Pt = [34 - fwd + 2 * spr, LIP_LINE - 1 - 2 * spr - 2 * s.jaw - (s.teethOnLip ? 3 : 0)];
  const ulf: Pt = [22 - fwd + 2 * spr, 82 - 1 * spr];
  // Lower lip rides on the jaw; rounding brings it up toward the upper lip (a small round hole).
  let lt = jawPoint([35, LIP_LINE + 1], s.jaw);
  lt = [lt[0] - fwd + 2 * spr, lerp(lt[1], ulb[1] + 3, 0.45 * rnd)];
  if (s.lipsClosed) lt = [ulb[0] + 1, ulb[1]];
  if (s.teethOnLip) lt = [UPPER_INCISOR_TIP[0] - 1.5, UPPER_INCISOR_TIP[1] + 1];
  const lfBase = jawPoint([24, 100], s.jaw);
  const lf: Pt = s.teethOnLip ? [lt[0] - 12, lt[1] + 6] : [lfBase[0] - fwd + 2 * spr, Math.max(lfBase[1], lt[1] + 5)];

  // Tongue body: x from front/back, y from height (1 = 6 under the roof; velar = touching it).
  const bx = 124 - clamp(s.front) * 34;
  const roof = roofY(bx, 0) ?? 66;
  const by = s.velar ? roof + 0.5 : lerp(112, roof + 6, clamp(s.height));
  return {
    round,
    jaw: clamp(s.jaw),
    ulb,
    ulf,
    lt,
    lf,
    tip: tipTarget(s.tip, s.jaw),
    curl: s.tip === "retroflex" ? 1 : 0,
    body: [bx, by],
    velum: s.nasal ? 1 : 0,
    teethOnLip: s.teethOnLip ? 1 : 0,
    tipDown: s.tip === "low" ? 1 : 0,
  };
}

const lerpPt = (a: Pt, b: Pt, t: number): Pt => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];

/** Blends two poses (t = 0: a, t = 1: b). */
export function blendPose(a: Pose, b: Pose, t: number): Pose {
  const k = clamp(t);
  return {
    round: lerp(a.round, b.round, k),
    jaw: lerp(a.jaw, b.jaw, k),
    ulb: lerpPt(a.ulb, b.ulb, k),
    ulf: lerpPt(a.ulf, b.ulf, k),
    lt: lerpPt(a.lt, b.lt, k),
    lf: lerpPt(a.lf, b.lf, k),
    tip: lerpPt(a.tip, b.tip, k),
    curl: lerp(a.curl, b.curl, k),
    body: lerpPt(a.body, b.body, k),
    velum: lerp(a.velum, b.velum, k),
    teethOnLip: lerp(a.teethOnLip, b.teethOnLip, k),
    tipDown: lerp(a.tipDown, b.tipDown, k),
  };
}

/** 0..1 within a cycle -> blend amount: hold, ease to the end shape, hold, ease back. */
export function cycleBlend(phase: number): number {
  const p = ((phase % 1) + 1) % 1;
  const ease = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * x);
  if (p < 0.2) return 0;
  if (p < 0.5) return ease((p - 0.2) / 0.3);
  if (p < 0.7) return 1;
  return 1 - ease((p - 0.7) / 0.3);
}

/** Catmull-Rom control points for the segment p1 -> p2. */
function ctrl(p0: Pt, p1: Pt, p2: Pt, p3: Pt): [Pt, Pt] {
  return [
    [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
    [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
  ];
}

function segments(pts: Pt[], closed: boolean): [Pt, Pt, Pt, Pt][] {
  const n = pts.length;
  const at = (i: number): Pt => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const out: [Pt, Pt, Pt, Pt][] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [c1, c2] = ctrl(at(i - 1), at(i), at(i + 1), at(i + 2));
    out.push([at(i), c1, c2, at(i + 1)]);
  }
  return out;
}

/** A smooth path through points (Catmull-Rom as cubic Béziers). closed joins the end to the start. */
export function smoothPath(pts: Pt[], closed = false): string {
  if (pts.length < 2) return "";
  const segs = segments(pts, closed);
  const d = `M${fmt(pts[0])}` + segs.map(([, c1, c2, p2]) => ` C${fmt(c1)} ${fmt(c2)} ${fmt(p2)}`).join("");
  return closed ? `${d} Z` : d;
}

/** The same smooth curve as a polyline (for the contact and gap checks). */
export function sampleSmooth(pts: Pt[], closed = false, per = 12): Pt[] {
  const out: Pt[] = [];
  for (const [p0, c1, c2, p3] of segments(pts, closed)) {
    for (let i = 0; i < per; i++) {
      const t = i / per;
      const u = 1 - t;
      out.push([
        u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p3[1],
      ]);
    }
  }
  return out;
}

/** The outline points of the tongue (closed), front part first: tip, blade, body, root, floor. */
export function tonguePoints(p: Pose): Pt[] {
  const [tx, ty] = p.tip;
  const [bx, by] = p.body;
  const back = clamp((bx - 90) / 34); // 0 front .. 1 back
  const low = clamp((by - 72) / 40); // 0 high .. 1 low
  // The root is the front wall of the throat: further back for back and low vowels.
  const root: Pt = [136 + 8 * back + 5 * low, lerp(136, 146, low)];
  const behindBody: Pt = [lerp(bx, root[0], 0.6) + 4, lerp(by, root[1], 0.45) - 2];
  // The blade, between the body and the tip; it sags when the tip is down, never goes through
  // the roof of the mouth.
  let blade: Pt = [lerp(bx, tx, 0.5), lerp(by, ty, 0.5) + 2.5 * p.tipDown];
  const roofAtBlade = roofY(blade[0]);
  if (roofAtBlade !== null) blade = [blade[0], Math.max(blade[1], roofAtBlade + 2.5)];
  // Curled back (r): the tip points up and back like a hook; the underside faces forward.
  if (p.curl > 0.5) blade = [tx + 9, ty + 7];
  const dental = tx < UPPER_INCISOR_TIP[0];
  const front: Pt[] = p.curl > 0.5 ? [[tx - 6, ty + 5], [tx - 9, ty + 15]] : dental ? [[tx + 1, ty + 2.6], [tx + 9, ty + 3]] : [[tx + 2.5, ty + 5.5]];
  const floor = jawPoint([64, 116], p.jaw);
  const floorMid = jawPoint([98, 136], p.jaw);
  return [[tx, ty], ...front, floor, floorMid, [124, 168], [root[0] - 2, root[1] + 16], root, behindBody, [bx, by], blade];
}

/** Lowest y of the tongue surface at x (its top), from the sampled outline; null past the tongue. */
export function tongueTopY(p: Pose, x: number): number | null {
  const pts = sampleSmooth(tonguePoints(p), true);
  let best: number | null = null;
  for (let i = 0; i < pts.length; i++) {
    const [a, b] = [pts[i], pts[(i + 1) % pts.length]];
    if ((a[0] - x) * (b[0] - x) > 0 || a[0] === b[0]) continue;
    const y = lerp(a[1], b[1], (x - a[0]) / (b[0] - a[0]));
    best = best === null ? y : Math.min(best, y);
  }
  return best;
}

export type SideGeometry = {
  head: string; // nose, nasal cavity roof, back of the throat (static)
  upper: string; // upper lip + palate shelf
  velum: string; // soft palate (a thick stroke)
  jaw: string; // lower lip, chin and floor of the mouth
  upperTooth: string;
  lowerTooth: string;
  tongue: string;
  /** Air path through the mouth (open curve), "" when no air goes out of the mouth. */
  air: string;
  /** Short noise / burst lines at the constriction or the lips. */
  noise: string;
  /** Air path out of the nose (nasal sounds), else "". */
  nose: string;
  /** Where the air is blocked (stops, nasals), else null. */
  block: Pt | null;
  /** Where the voice box is. */
  larynx: Pt;
};

/**
 * The lower jaw outline: lower lip, chin, the line under the jaw and where it meets the neck (a
 * smooth curve), then straight back along the floor of the mouth and a curve up to the lip. The
 * neck join turns with the jaw and the front of the neck follows a little, so an open jaw never
 * pulls the chin behind the neck (no self-crossing outline).
 */
function jawParts(p: Pose): { smooth: Pt[]; straight: Pt[]; qc: Pt; qEnd: Pt } {
  const J = (q: Pt) => jawPoint(q, p.jaw);
  return {
    smooth: [p.lt, p.lf, J([31, 111]), J([24, 126]), J([33, 142]), J([54, 149]), J([66, 160]), [lerp(70, 86, p.jaw), 200]],
    straight: [[128, 200], [126, 172], J([98, 138]), J([68, 116]), J([62, 106]), J([53, 106])],
    qc: J([44, 101]),
    qEnd: [p.lt[0] + 5, p.lt[1] + 3],
  };
}

/** The jaw outline as a closed polygon (the same curve sideGeometry draws), for the shape checks. */
export function jawOutline(p: Pose): Pt[] {
  const { smooth, straight, qc, qEnd } = jawParts(p);
  const from = straight[straight.length - 1];
  const q: Pt[] = [];
  for (let i = 1; i <= 8; i++) q.push(quad(from, qc, qEnd, i / 8));
  return [...sampleSmooth(smooth, false), smooth[smooth.length - 1], ...straight, ...q];
}

/** The upper lip, from under the nose, its front, its lowest point, back to the gum (smooth curve). */
export function upperLipPoints(p: Pose): Pt[] {
  const { ulb, ulf } = p;
  return [[28, 57], [ulf[0] + 2.5, 70], ulf, ulb, [ulb[0] + 9, ulb[1] - 4], [47, 81], [53, 79]];
}

/** Back of the palate shelf, its top (floor of the nose) as a quadratic curve to the front. */
const SHELF_BACK: Pt = [126, 62];
const SHELF_TOP: [Pt, Pt] = [[100, 57], [40, 58]];

/** Upper lip + palate shelf as a closed polygon (the same outline sideGeometry draws). */
export function upperOutline(p: Pose): Pt[] {
  const lip = upperLipPoints(p);
  const q: Pt[] = [];
  for (let i = 1; i <= 8; i++) q.push(quad(SHELF_BACK, SHELF_TOP[0], SHELF_TOP[1], i / 8));
  return [...sampleSmooth(lip, false), lip[lip.length - 1], ...PALATE, SHELF_BACK, ...q];
}

/** The static head (nose, nasal cavity roof, back wall of the throat): [start, ...segments]. */
type HeadSeg = { L: Pt } | { Q: [Pt, Pt] };
const HEAD_START: Pt = [30, 0];
const HEAD_SEGS: HeadSeg[] = [
  { L: [28, 22] },
  { Q: [[14, 42], [16, 50]] },
  { Q: [[18, 56], [28, 56]] },
  { L: [60, 50] },
  { Q: [[110, 38], [150, 46]] },
  { Q: [[164, 52], [164, 68]] },
  { L: [PHARYNX_X, 200] },
  { L: [200, 200] },
  { L: [200, 0] },
];

/** The static head outline as a closed polygon (quadratic parts sampled). */
export function headOutline(per = 8): Pt[] {
  const out: Pt[] = [HEAD_START];
  let at = HEAD_START;
  for (const s of HEAD_SEGS) {
    if ("L" in s) out.push((at = s.L));
    else {
      for (let i = 1; i <= per; i++) out.push(quad(at, s.Q[0], s.Q[1], i / per));
      at = s.Q[1];
    }
  }
  return out;
}

/** Upper front tooth outline (static) and the lower front tooth (rides on the jaw), side view. */
export const UPPER_TOOTH: Pt[] = [[53, 78], [49.5, 92], ...[0.25, 0.5, 0.75, 1].map((t) => quad([49.5, 92], [50, 94.5], [52.5, 94], t)), [59.5, 80]];
const LOWER_TOOTH_REST: Pt[] = [[55, 92], [58.5, 92.5], [61.5, 105], [53, 106]];
export function lowerToothPoints(p: Pose): Pt[] {
  return LOWER_TOOTH_REST.map((q) => jawPoint(q, p.jaw));
}

/** The point where the lower front tooth tip is. */
export const lowerIncisorTip = (jaw: number): Pt => jawPoint([55, 92], jaw);

export type AirRoute = {
  /** Air path through the mouth (or up the throat only, for nasals). */
  pts: Pt[];
  /** Air path out of the nose (nasal sounds), else []. */
  nose: Pt[];
  block: Pt | null;
  larynx: Pt;
  /** Where the stop burst is drawn (in front of the lips), the hiss (at the teeth) or the breath (throat). */
  burst: Pt | null;
  hiss: Pt | null;
  breath: Pt | null;
};

/** Where the air goes for a pose (the side view and the 3D model draw the same route). */
export function airRoute(p: Pose, air: Airflow): AirRoute {
  const { ulb } = p;
  const tpts = tonguePoints(p);
  // Air: from the voice box up the throat (between the tongue root and the back wall), then in
  // the middle of the gap between the tongue and the roof, out between the lips.
  const larynx: Pt = [152, 188];
  const root = tpts[tpts.length - 4]; // root point
  const throatX = (root[0] + PHARYNX_X) / 2;
  const mid = (x: number): Pt | null => {
    const roof = roofY(x, 0);
    const top = tongueTopY(p, x);
    return roof === null || top === null ? null : [x, (roof + Math.max(top, roof)) / 2];
  };
  const lipMid: Pt = [Math.min(ulb[0], p.lt[0]), (ulb[1] + p.lt[1]) / 2];
  const oral: Pt[] = [];
  for (const x of [118, 100, 84, 70]) {
    const m = mid(x);
    if (m && m[0] > p.tip[0] + 4) oral.push(m);
  }
  const atTeeth: Pt = p.teethOnLip > 0.5 ? [50, 94] : p.tip[0] < UPPER_INCISOR_TIP[0] + 2 ? [47, p.tip[1] - 2.2] : [48, Math.min(95, (UPPER_INCISOR_TIP[1] + jawPoint([55, 92], p.jaw)[1]) / 2)];
  const out: Pt = p.teethOnLip > 0.5 ? [30, 92] : [lipMid[0] - 12, lipMid[1]];
  const throat: Pt[] = [[throatX + 2, 180], [throatX, 140], [throatX - 4, 104], [VELUM_ROOT[0] - 2, (roofY(VELUM_ROOT[0] - 2, 0) ?? 68) + 9]];
  let airPts: Pt[] = [...throat, ...oral, atTeeth, out];
  let block: Pt | null = null;
  if (air === "stop" || air === "nasal") {
    const back = p.body[1] <= (roofY(p.body[0], 0) ?? 0) + 1.5;
    if (back) {
      block = [p.body[0] + 3, p.body[1] + 1];
      airPts = [...throat.slice(0, 3), [block[0] + 6, block[1] + 7]];
    } else if (p.tipDown > 0.5) {
      block = [lipMid[0] + 2, lipMid[1]]; // lips closed
      airPts = [...throat, ...oral, [lipMid[0] + 12, lipMid[1] + 1]];
    } else {
      block = [p.tip[0] + 1, p.tip[1]]; // tongue tip on the ridge
      airPts = [...throat, ...oral.filter((q) => q[0] > p.tip[0] + 14), [p.tip[0] + 12, p.tip[1] + 6]];
    }
    if (air === "nasal") airPts = [[throatX + 2, 180], [throatX, 140]];
  }
  const nose: Pt[] = air === "nasal" ? [[throatX + 2, 180], [throatX + 2, 130], [156, 76], [142, 54], [100, 49], [52, 53], [22, 62]] : [];
  return {
    pts: airPts,
    nose,
    block,
    larynx,
    burst: air === "stop" ? out : null,
    hiss: air === "friction" ? [atTeeth[0] - 4, atTeeth[1]] : null,
    breath: air === "glottal" ? [throatX, 172] : null,
  };
}

export function sideGeometry(p: Pose, air: Airflow): SideGeometry {
  let head = `M${fmt(HEAD_START)}`;
  for (const s of HEAD_SEGS) head += "L" in s ? ` L${fmt(s.L)}` : ` Q${fmt(s.Q[0])} ${fmt(s.Q[1])}`;
  head += " Z";
  // Upper lip, then the palate shelf (roof of the mouth below, floor of the nose above).
  const lip = smoothPath(upperLipPoints(p));
  const upper = `${lip} ${PALATE.map((q) => `L${fmt(q)}`).join(" ")} L${fmt(SHELF_BACK)} Q${fmt(SHELF_TOP[0])} ${fmt(SHELF_TOP[1])} Z`;
  const [v0, v1, v2] = velumCurve(p.velum);
  const velum = `M${fmt(v0)} Q${fmt(v1)} ${fmt(v2)}`;

  const jp = jawParts(p);
  const jaw = `${smoothPath(jp.smooth)} ${jp.straight.map((q) => `L${fmt(q)}`).join(" ")} Q${fmt(jp.qc)} ${fmt(jp.qEnd)} Z`;

  const upperTooth = "M53 78 L49.5 92 Q50 94.5 52.5 94 L59.5 80 Z";
  const lt = lowerToothPoints(p);
  const lowerTooth = `M${fmt(lt[0])} Q${fmt([lt[0][0] + 1.5, lt[0][1] - 1.5])} ${fmt(lt[1])} L${fmt(lt[2])} L${fmt(lt[3])} Z`;

  const tongue = smoothPath(tonguePoints(p), true);

  const r = airRoute(p, air);
  let noise = "";
  if (r.burst) {
    // A small burst in front of the lips when the closure opens.
    const [x, y] = r.burst;
    noise = `M${r1(x + 4)} ${r1(y - 6)} l-5 -3 M${r1(x + 3)} ${r1(y)} l-6 0 M${r1(x + 4)} ${r1(y + 6)} l-5 3`;
  }
  if (r.hiss) {
    // Hiss where the gap is narrow (teeth, lips).
    const [x, y] = r.hiss;
    noise = `M${r1(x)} ${r1(y - 4)} q-3 -2 -6 0 q-3 2 -6 0 M${r1(x)} ${r1(y + 4)} q-3 -2 -6 0 q-3 2 -6 0`;
  }
  if (r.breath) {
    const tx = r.breath[0];
    noise = `M${r1(tx - 6)} 176 q3 -3 6 0 q3 3 6 0 M${r1(tx - 6)} 169 q3 -3 6 0 q3 3 6 0`;
  }
  const nose = r.nose.length ? smoothPath(r.nose) : "";
  return { head, upper, velum, jaw, upperTooth, lowerTooth, tongue, air: smoothPath(r.pts), noise, nose, block: r.block, larynx: r.larynx };
}

export type FrontGeometry = {
  lips: string; // outer lip shape with the mouth opening cut out (even-odd)
  opening: string; // the mouth opening (dark inside); "" when the lips are closed
  seam: string; // the line between closed lips
  upperTeeth: { x: number; y: number; w: number; h: number } | null;
  lowerTeeth: { x: number; y: number; w: number; h: number } | null;
  /** 0..1: how much the lips are pushed out (from ROUND_OUT). Slight rounding: 0. */
  pucker: number;
  /** Small creases around the opening of pushed-out lips ("" when not pushed out). */
  creases: string;
  /** Tongue seen through the opening (an ellipse), drawn over the teeth when it is between them. */
  tongue: { cx: number; cy: number; rx: number; ry: number; overTeeth: boolean } | null;
  closed: boolean;
};

const FRONT_SCALE = 1.2;
const FCX = 80;
const FCY = 40;
/** Side-view y (mid line) -> front-view y. */
export const frontY = (sideY: number) => FCY + (sideY - LIP_LINE) * FRONT_SCALE;

export function frontGeometry(p: Pose): FrontGeometry {
  const rnd = Math.max(p.round, 0);
  const spr = Math.max(-p.round, 0);
  const w = p.round >= 0 ? 92 - 40 * rnd : 92 + 16 * spr; // lip width: rounded 52, spread 108
  const yu = frontY(p.ulb[1]);
  const yl = Math.max(yu, frontY(p.lt[1]));
  const oh = yl - yu;
  const closed = oh < 1 && p.teethOnLip < 0.5;
  const ow = w * (0.8 - 0.42 * rnd) * (closed ? 1 : 1);
  const upperThick = 13 - 3 * spr + 3 * rnd;
  const lowerThick = 15 - 3 * spr + 3 * rnd;
  const cy = (yu + yl) / 2;
  const top = yu - upperThick;
  const bottom = yl + lowerThick;
  const L: Pt = [FCX - w / 2, cy];
  const R: Pt = [FCX + w / 2, cy];
  // Cupid's bow on top, a full curve below; rounded lips bulge more at the corners.
  const outer =
    `M${fmt(L)} C${fmt([FCX - w * 0.36, top - 1 + 4 * rnd])} ${fmt([FCX - w * 0.14, top - 4])} ${fmt([FCX, top + 1.5])} ` +
    `C${fmt([FCX + w * 0.14, top - 4])} ${fmt([FCX + w * 0.36, top - 1 + 4 * rnd])} ${fmt(R)} ` +
    `C${fmt([FCX + w * (0.34 - 0.1 * rnd), bottom + 5])} ${fmt([FCX - w * (0.34 - 0.1 * rnd), bottom + 5])} ${fmt(L)} Z`;
  let opening = "";
  if (!closed) {
    const l: Pt = [FCX - ow / 2, cy];
    const r: Pt = [FCX + ow / 2, cy];
    const k = (4 / 3) * (oh / 2);
    const sx = ow * (0.12 + 0.12 * rnd); // rounded: a rounder hole
    opening =
      `M${fmt(l)} C${fmt([l[0] + sx, cy - k])} ${fmt([r[0] - sx, cy - k])} ${fmt(r)} ` +
      `C${fmt([r[0] - sx, cy + k])} ${fmt([l[0] + sx, cy + k])} ${fmt(l)} Z`;
  }
  const lips = opening ? `${outer} ${opening}` : outer;
  // Pushed-out lips (u w ʃ): thick, puckered, with creases running from the small hole outward.
  // Slightly rounded lips (ʊ ɔ ɝ r) only get narrower, without creases.
  const pucker = clamp((p.round - (ROUND_OUT - 0.15)) / 0.15);
  let creases = "";
  if (pucker > 0) {
    const hx = Math.max(ow / 2, 3) + 1.5;
    const hy = Math.max(oh / 2, 1.5) + 1.5;
    const parts: string[] = [];
    for (const deg of [-150, -115, -65, -30, 30, 65, 115, 150]) {
      const a = (deg * Math.PI) / 180;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      const outY = s < 0 ? cy - top : bottom - cy;
      const p0: Pt = [FCX + c * hx, cy + s * hy];
      const p1: Pt = [FCX + c * lerp(hx, w / 2, 0.42), cy + s * lerp(hy, outY, 0.5)];
      parts.push(`M${fmt(p0)} L${fmt(p1)}`);
    }
    creases = parts.join(" ");
  }
  const seam = closed ? `M${fmt([FCX - w * 0.42, cy])} Q${fmt([FCX, cy + 2])} ${fmt([FCX + w * 0.42, cy])}` : "";

  let upperTeeth: FrontGeometry["upperTeeth"] = null;
  let lowerTeeth: FrontGeometry["lowerTeeth"] = null;
  let tongue: FrontGeometry["tongue"] = null;
  if (!closed) {
    const tw = Math.min(ow * 0.86, 46);
    const upperEdge = p.teethOnLip > 0.5 ? yl + 1.6 : frontY(UPPER_INCISOR_TIP[1]);
    const uh = upperEdge - (yu - 8);
    if (uh > 0) upperTeeth = { x: FCX - tw / 2, y: yu - 8, w: tw, h: uh };
    const lowerEdge = frontY(jawPoint([55, 92], p.jaw)[1]);
    if (lowerEdge < yl && p.teethOnLip < 0.5) lowerTeeth = { x: FCX - tw / 2 + 2, y: lowerEdge, w: tw - 4, h: yl + 8 - lowerEdge };
    // The tongue: its tip between the teeth (θ ð), raised behind the top teeth (t d n l), or
    // low behind the lower teeth.
    const between = p.tip[0] < UPPER_INCISOR_TIP[0];
    const tipY = frontY(p.tip[1]);
    if (between) tongue = { cx: FCX, cy: tipY + 1, rx: Math.min(ow * 0.32, 15), ry: 4, overTeeth: true };
    else if (p.tipDown < 0.5 && p.curl < 0.5 && tipY < yl) tongue = { cx: FCX, cy: tipY + 4, rx: Math.min(ow * 0.3, 14), ry: 5, overTeeth: false };
    else tongue = { cx: FCX, cy: Math.max(yl - 2, frontY(p.tip[1]) + 3), rx: Math.min(ow * 0.38, 20), ry: 6, overTeeth: false };
  }
  return { lips, opening, seam, pucker, creases, upperTeeth, lowerTeeth, tongue, closed };
}

// ---------------------------------------------------------------------------------------------
// Words for the pictures (message keys sounds.desc.*), so a screen reader gets the same facts.
// ---------------------------------------------------------------------------------------------

export type ShapeFacts = {
  /** rounded: slightly rounded (ʊ ɔ ɝ r); roundedOut: rounded and pushed out (u w ʃ). */
  lips: "closed" | "teethOnLip" | "roundedOut" | "rounded" | "spread" | "neutral";
  jaw: "closed" | "half" | "open";
  tongue: "tipLow" | "tipBetween" | "tipRidge" | "tipNearRidge" | "tipBehindRidge" | "tipBehindRidgeTouch" | "tipCurled";
  back: "velar" | "highFront" | "highBack" | "mid" | "low" | null;
  voice: "on" | "off";
  nose: boolean;
  air: Airflow;
};

export function shapeFacts(s: Shape): ShapeFacts {
  const lips = s.lipsClosed ? "closed" : s.teethOnLip ? "teethOnLip" : s.lips >= ROUND_OUT ? "roundedOut" : s.lips >= ROUND_SLIGHT ? "rounded" : s.lips <= SPREAD ? "spread" : "neutral";
  const jaw = s.jaw < 0.2 ? "closed" : s.jaw < 0.55 ? "half" : "open";
  const tongue = ({ low: "tipLow", dental: "tipBetween", alveolar: "tipRidge", nearAlveolar: "tipNearRidge", postalveolar: "tipBehindRidge", postalveolarStop: "tipBehindRidgeTouch", retroflex: "tipCurled" } as const)[s.tip];
  let back: ShapeFacts["back"] = null;
  if (s.velar) back = "velar";
  else if (s.tip === "low" && s.air !== "glottal" && !s.lipsClosed && !s.teethOnLip) {
    back = s.height >= 0.7 ? (s.front >= 0.5 ? "highFront" : "highBack") : s.height >= 0.3 ? "mid" : "low";
  }
  return { lips, jaw, tongue, back, voice: s.voiced ? "on" : "off", nose: !!s.nasal, air: s.air };
}
