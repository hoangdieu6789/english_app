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

type Palette = Record<Material | "line" | "air" | "nose" | "voice" | "block", THREE.Color>;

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
function tubes(lines: Pt[][], radius: number, w: number, sides = 8): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const line of lines) {
    if (line.length < 2) continue;
    const start = pos.length / 3;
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
        pos.push(line[i][0] - ty * cs, line[i][1] + tx * cs, w + sn);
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
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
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

/** An arrow head at the end of a polyline, pointing along its last piece. */
function arrowHead(pts: Pt[], size: number, w: number): THREE.BufferGeometry {
  const end = pts[pts.length - 1];
  const prev = pts[Math.max(0, pts.length - 3)];
  const dir = new THREE.Vector3(end[0] - prev[0], end[1] - prev[1], 0).normalize();
  const geo = new THREE.ConeGeometry(size * 0.55, size * 1.3, 12);
  geo.translate(0, size * 0.45, 0);
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
  geo.translate(end[0], end[1], w);
  return geo;
}

// ---------------------------------------------------------------------------------------------
// The scene
// ---------------------------------------------------------------------------------------------

type LabelEl = { el: HTMLElement; at: P3 };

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
      if (el) this.labels.set(l.id, { el, at: l.at });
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
    this.clearGroup(this.marks);
    for (const m of model.markers) this.addMarker(m);
    this.bindLabels();
  }

  private addMarker(m: Marker) {
    const mats = this.mats;
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material) => this.marks.add(new THREE.Mesh(geo, mat));
    switch (m.kind) {
      case "air":
        add(tubes(m.dashed ? dashes(m.pts, 2.5, 3) : [m.pts], 1, MARK_W), mats.air);
        add(arrowHead(m.pts, 4.4, MARK_W), mats.air);
        break;
      case "nose":
        add(tubes(dashes(m.pts, 5, 3), 1, MARK_W), mats.nose);
        add(arrowHead(m.pts, 4.4, MARK_W), mats.nose);
        break;
      case "noise":
        add(tubes(m.lines, 0.75, MARK_W), mats.air);
        break;
      case "block": {
        const geo = new THREE.TorusGeometry(3.2, 0.75, 8, 28);
        geo.translate(m.at[0], m.at[1], MARK_W);
        add(geo, mats.block);
        break;
      }
      case "voice": {
        const [x, y] = m.at;
        const lines: Pt[][] = m.on
          ? [[[x - 12, y], [x - 9, y - 4], [x - 6, y + 4], [x - 3, y - 4], [x, y + 4], [x + 3, y - 4], [x + 6, y + 4], [x + 9, y - 4], [x + 12, y]]]
          : [[[x - 12, y], [x - 4, y]], [[x + 4, y], [x + 12, y]]];
        add(tubes(lines, 0.9, MARK_W), m.on ? mats.voice : mats.still);
        break;
      }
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

  /** Moves the HTML labels to their points; a label whose point is hidden behind the model fades out. */
  private placeLabels() {
    if (this.labels.size === 0) return;
    const meshes = this.parts.children.filter((o) => (o as THREE.Mesh).isMesh);
    const v = new THREE.Vector3();
    // Hidden behind the model? Ray casts are the costly part of a frame: at most every
    // OCCLUSION_MS; a skipped check is done by one more frame when the time is up.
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
    for (const [id, { el, at }] of this.labels) {
      v.set(at[0], at[1], at[2]);
      this.parts.localToWorld(v);
      if (check) {
        const dist = v.distanceTo(this.camera.position);
        this.raycaster.set(this.camera.position, v.clone().sub(this.camera.position).normalize());
        this.raycaster.far = dist + 1;
        const hit = this.raycaster.intersectObjects(meshes, false)[0];
        // (The points sit 1.5 into the head, so an oblique look at the cut still counts as seen.)
        this.occluded.set(id, !!hit && hit.distance < dist - 6);
      }
      const hidden = this.occluded.get(id) ?? false;
      v.project(this.camera);
      const x = (v.x * 0.5 + 0.5) * this.size.w;
      const y = (-v.y * 0.5 + 0.5) * this.size.h;
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      el.dataset.hidden = hidden ? "true" : "false";
    }
    this.keepLabelsInside();
  }

  /**
   * Keeps the label texts inside the box (narrow phone screens) and off each other: a text that
   * would cover one above it moves down (or up when there is no room below).
   */
  private keepLabelsInside() {
    if (!this.labelBox) return;
    const box = this.labelBox.getBoundingClientRect();
    const pad = 4;
    type Item = { text: HTMLElement; x: number; y: number; w: number; h: number; dx: number; dy: number };
    const items: Item[] = [];
    for (const { el } of this.labels.values()) {
      const text = el.querySelector<HTMLElement>(".mouth3d-text");
      if (!text || el.dataset.hidden === "true") continue;
      const r = text.getBoundingClientRect();
      // Where the text is without the last nudge.
      const x = r.left - (parseFloat(text.style.getPropertyValue("--nx")) || 0) - box.left;
      const y = r.top - (parseFloat(text.style.getPropertyValue("--ny")) || 0) - box.top;
      const dx = x < pad ? pad - x : x + r.width > box.width - pad ? box.width - pad - (x + r.width) : 0;
      const dy = y < pad ? pad - y : y + r.height > box.height - pad ? box.height - pad - (y + r.height) : 0;
      items.push({ text, x, y, w: r.width, h: r.height, dx, dy });
    }
    items.sort((a, b) => a.y + a.dy - (b.y + b.dy));
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      for (let j = 0; j < i; j++) {
        const b = items[j];
        const ax = a.x + a.dx;
        const bx = b.x + b.dx;
        const ay = a.y + a.dy;
        const by = b.y + b.dy;
        if (ax < bx + b.w + 2 && bx < ax + a.w + 2 && ay < by + b.h + 2 && by < ay + a.h + 2) {
          const down = by + b.h + 2 - ay;
          if (ay + down + a.h <= box.height - pad) a.dy += down;
          else a.dy -= ay + a.h + 2 - by;
        }
      }
    }
    for (const it of items) {
      it.text.style.setProperty("--nx", `${it.dx.toFixed(1)}px`);
      it.text.style.setProperty("--ny", `${it.dy.toFixed(1)}px`);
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
    this.clearGroup(this.parts);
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
  };
}
