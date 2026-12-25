// The 3D mouth model (three.js, MIT). Loaded only when the learner opens the 3D tab of the sound
// guide (components/mouth-3d.tsx is imported on demand by components/mouth-diagram.tsx).
//
// Everything it draws comes from lib/mouth-3d.ts (buildModel), which is built from the same Pose
// as the 2D pictures: this file only turns outlines into rounded slabs, tubes and labels.
//
// Cost and safety (the patterns of components/games/broom-scene.ts): it renders on demand (a pose,
// view, size or colour change, a camera move), never in a constant loop; the pixel ratio is capped;
// a hidden tab draws nothing; a lost WebGL context is reported and redrawn when it comes back;
// dispose() frees every geometry and material and gives the context back at once.

import * as THREE from "three";
import { LOOK_AT, buildModel, cameraDir, lookAt, type LabelId, type Marker, type Material, type Model, type P3, type Part, type View } from "@/lib/mouth-3d";
import type { Pose, Pt, Shape } from "@/lib/mouth-shapes";

/** Theme colours (any CSS colour; read from the design tokens by the React side). */
export type MouthColors = {
  tissue: string;
  lips: string;
  teeth: string;
  tongue: string;
  inside: string;
  line: string;
  air: string;
  nose: string;
  voice: string;
  block: string;
  /** Outline of the block ring (the text colour: strongest contrast in every theme). */
  ink: string;
};

export const MAX_DPR = 2;
const FOV = 30;
const STRAIGHT = 14; // rings along the straight side of a slab (closer together near the cut)
const ROUND = 6; // rings around its rounded edge
const RINGS = STRAIGHT + ROUND;
const LAYER_STEP = 0.08; // how far a cut face sits in front of the one painted before it
const MARK_W = -1.2; // markers float just in front of the cut
const TWEEN_MS = 380;
const OCCLUSION_MS = 200;

/** Any CSS colour -> a THREE.Color (the browser parses it: hex, rgb(), oklch(), color-mix()...). */
function cssColor(ctx: CanvasRenderingContext2D | null, value: string, fallback = "gray"): THREE.Color {
  const c = new THREE.Color();
  if (!ctx) return c.set(fallback);
  ctx.fillStyle = fallback;
  ctx.fillStyle = value || fallback;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return c.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
}

type Palette = Record<Material | "line" | "air" | "nose" | "voice" | "block" | "ink", THREE.Color>;

function palette(colors: MouthColors): Palette {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  const col = (v: string) => cssColor(ctx, v);
  const tissue = col(colors.tissue);
  const line = col(colors.line);
  const lips = col(colors.lips);
  const inside = col(colors.inside);
  // Skin a little darker than the card so the head stands out in light themes; the cut face
  // a touch pinker (flesh), the gum between lips and skin, the inside of the cheek darker.
  const skin = tissue.clone().lerp(line, 0.12);
  return {
    skin,
    section: tissue.clone().lerp(lips, 0.14),
    lips,
    gum: lips.clone().lerp(tissue, 0.45),
    teeth: col(colors.teeth),
    tongue: col(colors.tongue),
    inside: tissue.clone().lerp(inside, 0.4),
    line,
    air: col(colors.air),
    nose: col(colors.nose),
    voice: col(colors.voice),
    block: col(colors.block),
    ink: col(colors.ink),
  };
}

// ---------------------------------------------------------------------------------------------
// Geometry builders
// ---------------------------------------------------------------------------------------------

/** Signed area of an outline (u, v). */
function area(o: Pt[]): number {
  let a = 0;
  for (let i = 0; i < o.length; i++) {
    const [x1, y1] = o[i];
    const [x2, y2] = o[(i + 1) % o.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

/** Drops points that sit on top of the one before (they break the triangulation); keeps the depths paired. */
function clean(o: Pt[], depth: number[]): { o: Pt[]; depth: number[] } {
  const out: Pt[] = [];
  const d: number[] = [];
  o.forEach((p, i) => {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.05) {
      out.push(p);
      d.push(depth[i] ?? depth[0]);
    }
  });
  while (out.length > 3 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 0.05) {
    out.pop();
    d.pop();
  }
  return { o: out, depth: d };
}

/**
 * A rounded slab for a part: the cut face (flat, its own vertices so it stays crisp), RINGS rings
 * around the rounded side, and the far cap. Positions are model space (x, y down, w); the scene
 * root turns model space into world space.
 */
type SlabData = { pos: Float32Array; col: Float32Array; idx: number[]; edge: Float32Array };

function slab(part: Part, pal: Palette, layer: number): SlabData {
  const { o, depth } = clean(part.outline, part.depth);
  const ccw = area(o) > 0;
  const n = o.length;
  // Inward normal at each point (average of the two edge normals).
  const inward: Pt[] = o.map((p, i) => {
    const a = o[(i - 1 + n) % n];
    const b = o[(i + 1) % n];
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    // For a positive area, (dy, -dx) points out of the outline.
    return ccw ? [-dy, dx] : [dy, -dx];
  });
  const from = part.from ?? 0;
  const verts = n * (RINGS + 2);
  const pos = new Float32Array(verts * 3);
  const col = new Float32Array(verts * 3);
  const base = pal[part.material];
  const cutBase = pal[part.cut ?? (part.material === "skin" ? "section" : part.material)];
  const tint = part.tint ? pal[part.tint.material] : null;
  const c = new THREE.Color();
  const put = (vi: number, u: number, v: number, w: number, cut: boolean) => {
    const [x, y, z] = part.place(u, v, w);
    pos[vi * 3] = x;
    pos[vi * 3 + 1] = y;
    pos[vi * 3 + 2] = cut ? z - layer * LAYER_STEP : z;
    c.copy(cut ? cutBase : base);
    // The cut face keeps one colour (long triangles would smear a tint), except the gum on teeth.
    if (tint && part.tint && (!cut || part.tint.cut)) c.lerp(tint, Math.max(0, Math.min(1, part.tint.weight(u, v, w))));
    col[vi * 3] = c.r;
    col[vi * 3 + 1] = c.g;
    col[vi * 3 + 2] = c.b;
  };
  // 0: the cut face; 1..RINGS+1: rings from the cut (j = 0) to the far edge (j = RINGS).
  for (let k = 0; k < n; k++) put(k, o[k][0], o[k][1], from, true);
  // A straight side (even rings, so the lips and their corners have points all across), then a
  // quarter-round edge of radius r (inward by r, deeper by r).
  for (let j = 0; j <= RINGS; j++) {
    for (let k = 0; k < n; k++) {
      const d = depth[k];
      const r = Math.min(part.round, Math.max(0, d - from) * 0.95);
      const flat = Math.max(0, d - from - r);
      let off = 0;
      let w: number;
      if (j <= STRAIGHT) w = from + flat * (j / STRAIGHT) ** 1.6;
      else {
        const phi = ((j - STRAIGHT) / ROUND) * (Math.PI / 2);
        off = r * (1 - Math.cos(phi));
        w = from + flat + r * Math.sin(phi);
      }
      put(n * (j + 1) + k, o[k][0] + inward[k][0] * off, o[k][1] + inward[k][1] * off, w, false);
    }
  }
  // Triangles: the cut face and the far cap share one triangulation of the outline.
  const tris = THREE.ShapeUtils.triangulateShape(o.map(([x, y]) => new THREE.Vector2(x, y)), []);
  const idx: number[] = [];
  // Winding from the outline itself (model space is right-handed): a triangle with a positive
  // area in (u, v) faces +w, so it is turned round to face the open side (w < 0). For the side,
  // (edge along the outline) x (into the head) points out of the outline when its area is positive.
  let triArea = 0;
  for (const [a, b, cc] of tris) triArea += (o[b][0] - o[a][0]) * (o[cc][1] - o[a][1]) - (o[b][1] - o[a][1]) * (o[cc][0] - o[a][0]);
  const flipCut = triArea > 0;
  const far = n * (RINGS + 1);
  for (const [a, b, cc] of tris) {
    if (flipCut) idx.push(a, cc, b, far + a, far + b, far + cc);
    else idx.push(a, b, cc, far + a, far + cc, far + b);
  }
  const flipSide = !ccw;
  for (let j = 0; j < RINGS; j++) {
    const r0 = n * (j + 1);
    const r1 = n * (j + 2);
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      if (flipSide) idx.push(r0 + k, r1 + k, r0 + k1, r0 + k1, r1 + k, r1 + k1);
      else idx.push(r0 + k, r0 + k1, r1 + k, r0 + k1, r1 + k1, r1 + k);
    }
  }
  // The outline of the cut face, a hair in front of it (like the 2D strokes).
  const edge = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) edge.set([pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2] - 0.05], k * 3);
  return { pos, col, idx, edge };
}

/** Puts slab data into a geometry: in place when the size is the same (no new GPU buffers). */
function fill(geo: THREE.BufferGeometry, d: SlabData) {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (pos && pos.array.length === d.pos.length) {
    (pos.array as Float32Array).set(d.pos);
    pos.needsUpdate = true;
    const col = geo.getAttribute("color") as THREE.BufferAttribute;
    (col.array as Float32Array).set(d.col);
    col.needsUpdate = true;
  } else {
    geo.setAttribute("position", new THREE.BufferAttribute(d.pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(d.col, 3));
    geo.deleteAttribute("normal");
  }
  const index = geo.getIndex();
  if (index && index.array.length === d.idx.length) {
    (index.array as Uint16Array | Uint32Array).set(d.idx);
    index.needsUpdate = true;
  } else geo.setIndex(d.idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}

function fillEdge(geo: THREE.BufferGeometry, edge: Float32Array) {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (pos && pos.array.length === edge.length) {
    (pos.array as Float32Array).set(edge);
    pos.needsUpdate = true;
  } else geo.setAttribute("position", new THREE.BufferAttribute(edge, 3));
  geo.computeBoundingSphere();
}

/** A round tube along polylines in the plane w (one geometry for several pieces, e.g. dashes). */
type TubeData = { pos: Float32Array; idx: number[] };
function tubes(lines: Pt[][], radius: number, w: number, sides = 8): TubeData {
  let count = 0;
  for (const line of lines) if (line.length >= 2) count += line.length * sides;
  const pos = new Float32Array(count * 3);
  const idx: number[] = [];
  let vi = 0;
  for (const line of lines) {
    if (line.length < 2) continue;
    const start = vi;
    for (let i = 0; i < line.length; i++) {
      const a = line[Math.max(0, i - 1)];
      const b = line[Math.min(line.length - 1, i + 1)];
      let tx = b[0] - a[0];
      let ty = b[1] - a[1];
      const len = Math.hypot(tx, ty) || 1;
      tx /= len;
      ty /= len;
      // Ring around the tangent: in-plane normal (-ty, tx, 0) and the w axis.
      for (let s = 0; s < sides; s++) {
        const ang = (s / sides) * Math.PI * 2;
        const cs = Math.cos(ang) * radius;
        const sn = Math.sin(ang) * radius;
        pos[vi * 3] = line[i][0] - ty * cs;
        pos[vi * 3 + 1] = line[i][1] + tx * cs;
        pos[vi * 3 + 2] = w + sn;
        vi++;
      }
    }
    for (let i = 0; i + 1 < line.length; i++) {
      for (let s = 0; s < sides; s++) {
        const a = start + i * sides + s;
        const b = start + i * sides + ((s + 1) % sides);
        idx.push(a, a + sides, b, b, a + sides, b + sides);
      }
    }
  }
  return { pos, idx };
}

/** Puts tube data into a geometry: in place when the size is the same (an animation frame
 *  moves the air path a little; no new GPU buffers for it). */
function fillTube(geo: THREE.BufferGeometry, d: TubeData) {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
  const index = geo.getIndex();
  if (pos && pos.array.length === d.pos.length && index && index.array.length === d.idx.length) {
    (pos.array as Float32Array).set(d.pos);
    pos.needsUpdate = true;
  } else {
    geo.setAttribute("position", new THREE.BufferAttribute(d.pos, 3));
    geo.deleteAttribute("normal");
    geo.setIndex(d.idx);
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}

/** Cuts a polyline into dashes (length dash, gap gap). */
function dashes(pts: Pt[], dash: number, gap: number): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [pts[0]];
  let on = true;
  let left = dash;
  for (let i = 1; i < pts.length; i++) {
    let a = pts[i - 1];
    const b = pts[i];
    let seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (seg > left) {
      const t = left / seg;
      const m: Pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (on) {
        cur.push(m);
        out.push(cur);
      } else cur = [m];
      on = !on;
      seg -= left;
      a = m;
      left = on ? dash : gap;
    }
    left -= seg;
    if (on) cur.push(b);
  }
  if (on && cur.length > 1) out.push(cur);
  return out;
}

/** An arrow head (a cone made once per marker slot): placed at the end of a polyline, pointing along its last piece. */
const ARROW = 4.4;
function arrowGeometry(): THREE.BufferGeometry {
  const geo = new THREE.ConeGeometry(ARROW * 0.55, ARROW * 1.3, 12);
  geo.translate(0, ARROW * 0.45, 0);
  return geo;
}
const UP = new THREE.Vector3(0, 1, 0);
function placeArrow(mesh: THREE.Mesh, pts: Pt[], w: number) {
  const end = pts[pts.length - 1];
  const prev = pts[Math.max(0, pts.length - 3)];
  const dir = new THREE.Vector3(end[0] - prev[0], end[1] - prev[1], 0).normalize();
  mesh.quaternion.setFromUnitVectors(UP, dir);
  mesh.position.set(end[0], end[1], w);
}

/** The block ring (where the air is stopped), and a thin ring in the text colour around it so it
 *  stands out on the pink tongue and soft palate in dark themes too. */
function ringGeometry(): THREE.BufferGeometry {
  return new THREE.TorusGeometry(3.2, 0.75, 8, 28);
}
function ringOutlineGeometry(): THREE.BufferGeometry {
  const geo = new THREE.TorusGeometry(3.2, 1.25, 8, 28);
  geo.translate(0, 0, 0.6); // just behind the ring
  return geo;
}

type MarkMat = "air" | "nose" | "block" | "voice" | "still";
/** One mesh of a marker: a tube (air path, noise, voice), an arrow head or the block ring. */
type Piece = { kind: "tube"; lines: Pt[][]; radius: number; mat: MarkMat } | { kind: "arrow"; pts: Pt[]; mat: MarkMat } | { kind: "ring"; at: Pt; mat: MarkMat };

function markerPieces(m: Marker): Piece[] {
  switch (m.kind) {
    case "air":
      return [
        { kind: "tube", lines: m.dashed ? dashes(m.pts, 2.5, 3) : [m.pts], radius: 1, mat: "air" },
        { kind: "arrow", pts: m.pts, mat: "air" },
      ];
    case "nose":
      return [
        { kind: "tube", lines: dashes(m.pts, 5, 3), radius: 1, mat: "nose" },
        { kind: "arrow", pts: m.pts, mat: "nose" },
      ];
    case "noise":
      return [{ kind: "tube", lines: m.lines, radius: 0.75, mat: "air" }];
    case "block":
      return [{ kind: "ring", at: m.at, mat: "block" }];
    case "voice": {
      const [x, y] = m.at;
      const lines: Pt[][] = m.on
        ? [[[x - 12, y], [x - 9, y - 4], [x - 6, y + 4], [x - 3, y - 4], [x, y + 4], [x + 3, y - 4], [x + 6, y + 4], [x + 9, y - 4], [x + 12, y]]]
        : [[[x - 12, y], [x - 4, y]], [[x + 4, y], [x + 12, y]]];
      return [{ kind: "tube", lines, radius: 0.9, mat: m.on ? "voice" : "still" }];
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The scene
// ---------------------------------------------------------------------------------------------

type LabelEl = { el: HTMLElement; at: P3; part: string };

/** Where each label's text sits from its point (CSS px): away from the mouth, not on top of each other. */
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
/** Past this yaw the labels use LABEL_OFFSET_FRONT. */
export const FRONT_YAW = 55;
/** A label shows only when the first thing in front of its point is its own part, at most this
 *  far in front (side units): the points sit just under the cut face (LABEL_W), and seen from the
 *  front the lip / teeth / tongue tip points are a few units behind the front surface. */
const OWN_HIT_AHEAD = 8;

type TextBox = { id: LabelId; el: HTMLElement; text: HTMLElement; leader: HTMLElement | null; x: number; y: number; w: number; h: number; dx: number; dy: number; left: number; top: number };

/** The point of a rectangle nearest to (x, y): where a leader line from (x, y) ends. */
function nearestOnRect(b: TextBox): [number, number] {
  return [Math.min(Math.max(b.x, b.left), b.left + b.w), Math.min(Math.max(b.y, b.top), b.top + b.h)];
}
/** Do the segments p1-p2 and q1-q2 cross (not just touch)? */
function crosses(p1: [number, number], p2: [number, number], q1: [number, number], q2: [number, number]): boolean {
  const o = (a: [number, number], b: [number, number], c: [number, number]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = o(q1, q2, p1);
  const d2 = o(q1, q2, p2);
  const d3 = o(p1, p2, q1);
  const d4 = o(p1, p2, q2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

export class MouthScene {
  onContextLost?: () => void;
  onContextRestored?: () => void;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 10, 2000);
  private root = new THREE.Group(); // model space -> world space
  private parts = new THREE.Group();
  private marks = new THREE.Group();
  private pal: Palette;
  private pose: Pose | null = null;
  private shape: Shape | null = null;
  private model: Model | null = null;
  private view: View = { yaw: 0, pitch: 0 };
  private tween: { from: View; to: View; start: number } | null = null;
  private size = { w: 1, h: 1 };
  private raf = 0;
  private lost = false;
  private disposed = false;
  private labels = new Map<LabelId, LabelEl>();
  private raycaster = new THREE.Raycaster();
  private dpr: number;
  private hemi = new THREE.HemisphereLight("white", "gray", 1.5);
  private mats: ReturnType<MouthScene["makeMaterials"]>;
  private meshes = new Map<string, { mesh: THREE.Mesh; line: THREE.LineLoop; key?: string }>();
  /** The marker meshes, kept from frame to frame (an animation updates their buffers in place). */
  private markSlots: { kind: Piece["kind"]; mesh: THREE.Mesh }[] = [];
  private dprQuery: MediaQueryList | null = null;
  /** When the label occlusion was last worked out (it is checked at most every OCCLUSION_MS while moving). */
  private occlusionAt = 0;
  private occluded = new Map<LabelId, boolean>();
  private settle = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    colors: MouthColors,
    private labelBox: HTMLElement | null,
  ) {
    this.pal = palette(colors);
    this.mats = this.makeMaterials();
    this.dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setClearColor("black", 0);

    // Model space (x right = toward the back of the head, y down, w into the head) -> world
    // (y up, the open side of the cut toward +z): turn half a turn around x.
    this.root.rotation.x = Math.PI;
    this.root.add(this.parts, this.marks);
    this.parts.position.set(-LOOK_AT[0], -LOOK_AT[1], -LOOK_AT[2]);
    this.marks.position.copy(this.parts.position);
    this.scene.add(this.root);

    // Soft light: sky/ground fill plus a key light that moves with the camera (same look from
    // every angle) and a weak rim from behind.
    this.scene.add(this.hemi);
    const key = new THREE.DirectionalLight("white", 1.6);
    key.position.set(-0.6, 0.9, 1);
    const fill = new THREE.DirectionalLight("white", 0.35);
    fill.position.set(1, -0.3, 0.4);
    this.camera.add(key, fill);
    this.scene.add(this.camera);

    canvas.addEventListener("webglcontextlost", this.handleLost, false);
    canvas.addEventListener("webglcontextrestored", this.handleRestored, false);
    document.addEventListener("visibilitychange", this.handleVisible);
    // Page zoom fires resize (the canvas's CSS size may not change); another screen fires the query.
    window.addEventListener("resize", this.handleDpr);
    this.watchDpr();
  }

  /** The window moved to a screen with another pixel ratio (or the page was zoomed): draw at the new one (capped). */
  private watchDpr() {
    this.dprQuery?.removeEventListener("change", this.handleDpr);
    this.dprQuery = typeof window.matchMedia === "function" ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`) : null;
    this.dprQuery?.addEventListener("change", this.handleDpr);
  }

  private handleDpr = () => {
    this.updateDpr();
    this.watchDpr();
  };

  private updateDpr() {
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    if (dpr === this.dpr) return;
    this.dpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.size.w, this.size.h, false);
    this.requestRender();
  }

  /** The pixel ratio the scene draws at (capped). */
  get pixelRatio() {
    return this.dpr;
  }

  /** The label elements (data-part="<id>") inside labelBox are moved to their points. */
  private bindLabels() {
    this.labels.clear();
    if (!this.labelBox || !this.model) return;
    for (const l of this.model.labels) {
      const el = this.labelBox.querySelector<HTMLElement>(`[data-part="${l.id}"]`);
      if (el) this.labels.set(l.id, { el, at: l.at, part: l.part });
    }
  }

  setPose(pose: Pose, shape: Shape) {
    this.pose = pose;
    this.shape = shape;
    this.rebuild();
    this.requestRender();
  }

  setColors(colors: MouthColors) {
    this.pal = palette(colors);
    this.disposeMaterials();
    this.mats = this.makeMaterials();
    for (const e of this.meshes.values()) {
      e.mesh.material = e.mesh.userData.teeth ? this.mats.teeth : this.mats.body;
      e.line.material = this.mats.edge;
      e.key = undefined; // new colours: refill every part
    }
    this.rebuild();
    this.requestRender();
  }

  /** Turns the camera; animate eases there (off with reduced motion). */
  setView(view: View, animate: boolean) {
    if (animate && !this.lost) {
      this.tween = { from: { ...this.view }, to: view, start: performance.now() };
    } else {
      this.tween = null;
      this.view = view;
    }
    this.requestRender();
  }

  resize(w: number, h: number) {
    this.size = { w: Math.max(1, w), h: Math.max(1, h) };
    this.dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.size.w, this.size.h, false);
    this.camera.aspect = this.size.w / this.size.h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  /** Frees every mesh in a group (geometries only: the materials are shared, see disposeMaterials). */
  private clearGroup(g: THREE.Group) {
    for (const o of [...g.children]) {
      (o as THREE.Mesh).geometry?.dispose();
      g.remove(o);
    }
  }

  /** The materials are made once (per colour set) and shared, so a new pose never compiles a shader. */
  private makeMaterials() {
    const pal = this.pal;
    const glow = (color: THREE.Color) => new THREE.MeshStandardMaterial({ color, roughness: 0.5, emissive: color, emissiveIntensity: 0.35 });
    return {
      body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 }),
      teeth: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0 }),
      edge: new THREE.LineBasicMaterial({ color: pal.line, transparent: true, opacity: 0.55 }),
      air: glow(pal.air),
      nose: glow(pal.nose),
      block: glow(pal.block),
      voice: glow(pal.voice),
      still: glow(pal.line),
      ringEdge: new THREE.MeshBasicMaterial({ color: pal.ink }),
    };
  }

  private disposeMaterials() {
    for (const m of Object.values(this.mats)) m.dispose();
  }

  /** Rebuilds the model for the current pose: the meshes are updated in place (a few thousand points). */
  private rebuild() {
    if (!this.pose || !this.shape || this.disposed) return;
    const model = buildModel(this.pose, this.shape.air, this.shape.voiced);
    this.model = model;
    const pal = this.pal;
    this.hemi.groundColor.copy(pal.line);
    const seen = new Set<string>();
    for (const part of model.parts) {
      seen.add(part.id);
      const known = this.meshes.get(part.id);
      if (known && part.key !== undefined && known.key === part.key) continue; // unchanged
      const d = slab(part, pal, part.layer);
      let entry = known;
      if (!entry) {
        const mesh = new THREE.Mesh(new THREE.BufferGeometry(), part.material === "teeth" ? this.mats.teeth : this.mats.body);
        mesh.userData.teeth = part.material === "teeth";
        mesh.userData.part = part.id;
        const line = new THREE.LineLoop(new THREE.BufferGeometry(), this.mats.edge);
        this.parts.add(mesh, line);
        entry = { mesh, line, key: part.key };
        this.meshes.set(part.id, entry);
      }
      entry.key = part.key;
      fill(entry.mesh.geometry, d);
      fillEdge(entry.line.geometry, d.edge);
    }
    for (const [id, e] of this.meshes) {
      if (seen.has(id)) continue;
      e.mesh.geometry.dispose();
      e.line.geometry.dispose();
      this.parts.remove(e.mesh, e.line);
      this.meshes.delete(id);
    }
    this.updateMarkers(model.markers);
    this.bindLabels();
  }

  /** The air path, noise, block and voice: the meshes from last time are reused (their buffers
   *  are filled in place when the size is the same), so an animation frame makes no new buffers. */
  private updateMarkers(markers: Marker[]) {
    const pieces = markers.flatMap(markerPieces);
    pieces.forEach((pc, i) => {
      let slot: (typeof this.markSlots)[number] | undefined = this.markSlots[i];
      if (slot && slot.kind !== pc.kind) {
        slot.mesh.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
        this.marks.remove(slot.mesh);
        slot = undefined;
      }
      if (!slot) {
        const geo = pc.kind === "arrow" ? arrowGeometry() : pc.kind === "ring" ? ringGeometry() : new THREE.BufferGeometry();
        slot = { kind: pc.kind, mesh: new THREE.Mesh(geo, this.mats[pc.mat]) };
        if (pc.kind === "ring") slot.mesh.add(new THREE.Mesh(ringOutlineGeometry(), this.mats.ringEdge));
        this.marks.add(slot.mesh);
        this.markSlots[i] = slot;
      }
      const mesh = slot.mesh;
      mesh.material = this.mats[pc.mat];
      if (pc.kind === "tube") fillTube(mesh.geometry, tubes(pc.lines, pc.radius, MARK_W));
      else if (pc.kind === "arrow") placeArrow(mesh, pc.pts, MARK_W);
      else {
        mesh.position.set(pc.at[0], pc.at[1], MARK_W);
        (mesh.children[0] as THREE.Mesh).material = this.mats.ringEdge;
      }
    });
    for (const slot of this.markSlots.splice(pieces.length)) {
      slot.mesh.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      this.marks.remove(slot.mesh);
    }
  }

  requestRender() {
    if (this.disposed || this.lost || this.raf) return;
    if (document.hidden) return; // drawn again when the tab is visible
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.raf = 0;
    if (this.disposed || this.lost) return;
    let more = false;
    if (this.tween) {
      const t = Math.min(1, (now - this.tween.start) / TWEEN_MS);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const { from, to } = this.tween;
      this.view = { yaw: from.yaw + (to.yaw - from.yaw) * e, pitch: from.pitch + (to.pitch - from.pitch) * e };
      if (t >= 1) this.tween = null;
      else more = true;
    }
    this.placeCamera();
    this.renderer.render(this.scene, this.camera);
    this.placeLabels();
    if (more) this.requestRender();
  };

  /** Distance that fits the mouth region (about the 2D side view's frame) at any aspect. */
  private placeCamera() {
    const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    // From the front only half a face shows (it is cut down the middle): come closer.
    const front = Math.sin(THREE.MathUtils.degToRad(Math.max(0, Math.min(90, this.view.yaw))));
    const needH = 90 - 22 * front; // half height to show (side units): nose to voice box
    const needW = 98 - 40 * front;
    const dist = Math.max(needH / half, needW / (half * this.camera.aspect));
    const [dx, dy, dw] = cameraDir(this.view);
    const [lx, ly, lw] = lookAt(this.view);
    // Model -> world: (x - L, -(y - L), -(w - L)).
    const target = new THREE.Vector3(lx - LOOK_AT[0], -(ly - LOOK_AT[1]), -(lw - LOOK_AT[2]));
    this.camera.position.set(target.x + dx * dist, target.y - dy * dist, target.z - dw * dist);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
  }

  /**
   * Moves the HTML labels to their points. A label shows only when the first part a ray from the
   * camera meets on the way to its point is the label's own part (LABEL_PART), close to the point:
   * a label whose point is behind another part (the lower teeth in front of the tongue tip, the
   * face in front of the ridge) fades out instead of marking the wrong part.
   */
  private placeLabels() {
    if (this.labels.size === 0) return;
    const meshes = this.parts.children.filter((o) => (o as THREE.Mesh).isMesh);
    const v = new THREE.Vector3();
    // Ray casts are the costly part of a frame: at most every OCCLUSION_MS; a skipped check is
    // done by one more frame when the time is up.
    const now = performance.now();
    const wait = OCCLUSION_MS - (now - this.occlusionAt);
    const check = wait <= 0;
    if (check) this.occlusionAt = now;
    else if (!this.settle) {
      this.settle = window.setTimeout(() => {
        this.settle = 0;
        this.requestRender();
      }, wait + 16);
    }
    const shown: { id: LabelId; el: HTMLElement; x: number; y: number }[] = [];
    for (const [id, { el, at, part }] of this.labels) {
      v.set(at[0], at[1], at[2]);
      this.parts.localToWorld(v);
      if (check) {
        const dist = v.distanceTo(this.camera.position);
        this.raycaster.set(this.camera.position, v.clone().sub(this.camera.position).normalize());
        this.raycaster.far = dist + 1;
        const hit = this.raycaster.intersectObjects(meshes, false)[0];
        const own = !!hit && hit.object.userData.part === part && hit.distance > dist - OWN_HIT_AHEAD;
        this.occluded.set(id, !own);
      }
      const hidden = this.occluded.get(id) ?? true;
      v.project(this.camera);
      const x = (v.x * 0.5 + 0.5) * this.size.w;
      const y = (-v.y * 0.5 + 0.5) * this.size.h;
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      el.dataset.hidden = hidden ? "true" : "false";
      if (!hidden) shown.push({ id, el, x, y });
    }
    this.layoutTexts(shown);
  }

  /**
   * Places the label texts: at their offset from the point, leaders that would cross swap places
   * (the texts then go in the same order as their points), inside the box (narrow phone screens),
   * off each other and off every label point (their own too); then each leader is drawn from the
   * point to the nearest edge of its text where the text really ended up.
   */
  private layoutTexts(shown: { id: LabelId; el: HTMLElement; x: number; y: number }[]) {
    const { w: W, h: H } = this.size;
    const pad = 4;
    const table = this.view.yaw > FRONT_YAW ? LABEL_OFFSET_FRONT : LABEL_OFFSET;
    // Read every size first, then write (one layout per frame).
    const boxes: TextBox[] = [];
    for (const s of shown) {
      const text = s.el.querySelector<HTMLElement>(".mouth3d-text");
      if (!text || !text.offsetWidth) continue;
      const [dx, dy] = table[s.id];
      boxes.push({ ...s, text, leader: s.el.querySelector<HTMLElement>(".mouth3d-leader"), w: text.offsetWidth, h: text.offsetHeight, dx, dy, left: 0, top: 0 });
    }
    const atOffset = (b: TextBox) => {
      b.left = b.x + b.dx - (b.dx < -5 ? b.w : b.dx > 5 ? 0 : b.w / 2);
      b.top = b.y + b.dy - (b.dy < -5 ? b.h : b.dy > 5 ? 0 : b.h / 2);
    };
    boxes.forEach(atOffset);
    // Leaders that cross: swap the two texts' vertical offsets (a few passes are enough for 5 labels).
    for (let pass = 0; pass < 4; pass++) {
      let swapped = false;
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const [a, b] = [boxes[i], boxes[j]];
          if (!crosses([a.x, a.y], nearestOnRect(a), [b.x, b.y], nearestOnRect(b))) continue;
          [a.dy, b.dy] = [b.dy, a.dy];
          atOffset(a);
          atOffset(b);
          swapped = true;
        }
      }
      if (!swapped) break;
    }
    // Inside the box.
    for (const b of boxes) {
      b.left = Math.min(Math.max(b.left, pad), Math.max(pad, W - pad - b.w));
      b.top = Math.min(Math.max(b.top, pad), Math.max(pad, H - pad - b.h));
    }
    const overlap = (l: number, t: number, w: number, h: number, l2: number, t2: number, w2: number, h2: number) => l < l2 + w2 && l2 < l + w && t < t2 + h2 && t2 < t + h;
    const fits = (top: number, h: number) => top >= pad && top + h <= H - pad;
    // Off each other: a text that would cover one above it moves down (or up when there is no room).
    boxes.sort((a, b) => a.top - b.top);
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i];
      for (let j = 0; j < i; j++) {
        const b = boxes[j];
        if (!overlap(a.left, a.top, a.w, a.h, b.left - 2, b.top - 2, b.w + 4, b.h + 4)) continue;
        const down = b.top + b.h + 2;
        a.top = fits(down, a.h) ? down : b.top - 2 - a.h;
      }
    }
    // Off every label point: a text on top of a point moves just above or below it (the nearer
    // side that fits and covers no other text).
    const DOT = 7;
    for (const a of boxes) {
      for (const d of boxes) {
        if (!overlap(a.left, a.top, a.w, a.h, d.x - DOT, d.y - DOT, DOT * 2, DOT * 2)) continue;
        const below = d.y + DOT;
        const above = d.y - DOT - a.h;
        const free = (top: number) => fits(top, a.h) && boxes.every((o) => o === a || !overlap(a.left, top, a.w, a.h, o.left, o.top, o.w, o.h));
        const order = Math.abs(below - a.top) < Math.abs(above - a.top) ? [below, above] : [above, below];
        a.top = order.find(free) ?? order.find((t) => fits(t, a.h)) ?? a.top;
      }
    }
    for (const b of boxes) {
      b.text.style.left = `${(b.left - b.x).toFixed(1)}px`;
      b.text.style.top = `${(b.top - b.y).toFixed(1)}px`;
      if (!b.leader) continue;
      const [nx, ny] = nearestOnRect(b);
      const len = Math.hypot(nx - b.x, ny - b.y);
      b.leader.style.width = `${len < 5 ? 0 : len.toFixed(1)}px`;
      b.leader.style.transform = `rotate(${((Math.atan2(ny - b.y, nx - b.x) * 180) / Math.PI).toFixed(1)}deg)`;
    }
  }

  private handleLost = (e: Event) => {
    e.preventDefault(); // tells the browser we want the context back
    this.lost = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.onContextLost?.();
  };

  private handleRestored = () => {
    // three.js sets its GL state up again and re-uploads the buffers on the next render.
    this.lost = false;
    this.onContextRestored?.();
    this.requestRender();
  };

  private handleVisible = () => {
    if (!document.hidden) this.requestRender();
  };

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.settle);
    this.raf = 0;
    this.canvas.removeEventListener("webglcontextlost", this.handleLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleRestored);
    document.removeEventListener("visibilitychange", this.handleVisible);
    this.dprQuery?.removeEventListener("change", this.handleDpr);
    window.removeEventListener("resize", this.handleDpr);
    this.clearGroup(this.parts);
    for (const slot of this.markSlots) slot.mesh.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    this.markSlots = [];
    this.clearGroup(this.marks);
    this.meshes.clear();
    this.disposeMaterials();
    this.scene.clear();
    this.renderer.dispose();
    // Give the context back now: browsers keep only about 16 alive and GC frees them late.
    this.renderer.forceContextLoss();
  }
}

/** True when this browser can draw WebGL (the test context is freed at once). */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    const gl = (c.getContext("webgl2") || c.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** Reads the theme colours from the design tokens on el (works in every theme and palette). */
export function readMouthColors(el: Element): MouthColors {
  const cs = getComputedStyle(el);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    tissue: v("--ds-surface-muted"),
    lips: v("--ds-pink"),
    teeth: v("--ds-game-star"),
    tongue: v("--ds-game-bad"),
    inside: v("--ds-game-castle"),
    line: v("--ds-text-muted"),
    air: v("--ds-info"),
    nose: v("--ds-primary"),
    voice: v("--ds-warning"),
    block: v("--ds-danger"),
    ink: v("--ds-text"),
  };
}
