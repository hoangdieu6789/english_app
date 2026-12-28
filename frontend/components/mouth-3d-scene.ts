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
import { LEADER_MIN, buildModel, labelPriority, layoutTexts, leaderEnd, turnSpeed, turningFast, type DotState, type LabelId, type Marker, type Model, type P3, type TextIn, type TextOut, type View } from "@/lib/mouth-3d";
import { shapeFacts, type Pose, type Pt, type Shape } from "@/lib/mouth-shapes";
import { DotRays, FOV, aimCamera, checkDots, placeRoot, type DotLabel } from "./mouth-3d-dots";
import { slab, type Palette, type SlabData } from "./mouth-3d-slab";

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
const MARK_W = -1.2; // markers float just in front of the cut
const TWEEN_MS = 380;
/** While the model moves, the labels are checked at most this often (only the middle of each dot). */
const OCCLUSION_MS = 200;
/** The model is still (no turn, no new pose) this long: a full check (rings too). */
const IDLE_MS = 250;
/** While it moves, every FULL_EVERY-th check is a full one anyway (a label can come back mid-drag). */
const FULL_EVERY = 3;
/** While the labels are hidden for a fast turn, a frame is drawn at least this often (ms): a drag
 *  that stops sends no more frames, and this one sees the view still and shows the labels again. */
const FAST_POLL_MS = 60;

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
  geo.computeBoundingBox(); // label rays skip a part whose box they miss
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
type TubeData = { pos: Float32Array; idx: number[]; lens: string };
function tubes(lines: Pt[][], radius: number, w: number, sides = 8): TubeData {
  let count = 0;
  for (const line of lines) if (line.length >= 2) count += line.length * sides;
  const pos = new Float32Array(count * 3);
  const idx: number[] = [];
  const lens: number[] = [];
  let vi = 0;
  for (const line of lines) {
    if (line.length < 2) continue;
    lens.push(line.length);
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
  return { pos, idx, lens: lens.join(",") };
}

/** Puts tube data into a geometry: in place when every piece has the same number of points as
 *  last time (an animation frame moves the air path a little; no new GPU buffers for it). Same
 *  totals with another split (dashes 3+5 vs 4+4) get a new index, so a tube never joins the
 *  wrong points. */
function fillTube(geo: THREE.BufferGeometry, d: TubeData) {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (pos && geo.getIndex() && geo.userData.lens === d.lens) {
    (pos.array as Float32Array).set(d.pos);
    pos.needsUpdate = true;
  } else {
    geo.setAttribute("position", new THREE.BufferAttribute(d.pos, 3));
    geo.deleteAttribute("normal");
    geo.setIndex(d.idx);
    geo.userData.lens = d.lens;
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

type LabelEl = { el: HTMLElement; leader: HTMLElement | null; at: P3; part: string };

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
  /** Not used by the scene (it casts with DotRays): for QA scripts that check the dots in a browser. */
  readonly raycaster = new THREE.Raycaster();
  private dpr: number;
  private hemi = new THREE.HemisphereLight("white", "gray", 1.5);
  private mats: ReturnType<MouthScene["makeMaterials"]>;
  private meshes = new Map<string, { mesh: THREE.Mesh; line: THREE.LineLoop; key?: string }>();
  /** The marker meshes, kept from frame to frame (an animation updates their buffers in place). */
  private markSlots: { kind: Piece["kind"]; mesh: THREE.Mesh }[] = [];
  private dprQuery: MediaQueryList | null = null;
  /** When the labels were last checked (at most every OCCLUSION_MS while moving); 0: check now, a
   *  full check that keeps nothing from before (a new sound, a new size). */
  private occlusionAt = 0;
  /** Each label's dot after the last check (shown, moved how far onto its part). */
  private dots = new Map<LabelId, DotState>();
  private rays = new DotRays();
  /** When the view or the pose last changed; settled: a full check was done since. */
  private lastMove = 0;
  private settled = false;
  private cheapRun = 0;
  /** The shape before the current one (a moving sound flips between two: no new sound). */
  private prevShape: Shape | null = null;
  /** Where the texts were placed last frame (layoutTexts keeps them there when it can). */
  private lastTexts: TextOut[] = [];
  private settle = 0;
  /** The labels in the order they matter for the current shape (lib/mouth-3d.ts labelPriority). */
  private priority: LabelId[] = [];
  /** How fast the view turns (lib/mouth-3d.ts turnSpeed) and the view and time of the last frame. */
  private speed = 0;
  private lastView: View = { yaw: 0, pitch: 0 };
  private lastFrameAt = 0;
  /** The view turns fast (turningFast): the labels are faded out and not checked. */
  private fast = false;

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
    placeRoot(this.root, this.parts, this.marks);
    this.root.add(this.parts, this.marks);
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
    this.occlusionAt = 0;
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
      const leader = this.labelBox.querySelector<HTMLElement>(`[data-leader="${l.id}"]`);
      if (el) this.labels.set(l.id, { el, leader, at: l.at, part: l.part });
    }
  }

  setPose(pose: Pose, shape: Shape) {
    // A new sound: check which labels show at once, keeping nothing from the last sound. A moving
    // sound (a new blended pose each frame, flipping between its two shapes) is checked as the
    // model moves (no full check every frame, and no label flickering on and off).
    if (shape !== this.shape && shape !== this.prevShape) this.occlusionAt = 0;
    if (shape !== this.shape) this.prevShape = this.shape;
    this.pose = pose;
    this.shape = shape;
    this.priority = labelPriority(shapeFacts(shape));
    this.moved();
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
    this.moved();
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
    this.occlusionAt = 0;
    this.requestRender();
  }

  /** The view or the pose changed: the labels are checked again (a full check once it is still). */
  private moved() {
    this.lastMove = performance.now();
    this.settled = false;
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
    this.trackSpeed(now);
    this.placeCamera();
    this.renderer.render(this.scene, this.camera);
    this.placeLabels();
    if (more) this.requestRender();
  };

  private placeCamera() {
    aimCamera(this.camera, this.view);
  }

  /**
   * A fast turn (a quick drag, a preset easing in): the label checks run only every OCCLUSION_MS,
   * so a dot could sit on the wrong part for a moment. The labels fade out instead and are not
   * checked (no work); once the turn is slow again a full check runs before they show.
   */
  private trackSpeed(now: number) {
    const dt = this.lastFrameAt ? now - this.lastFrameAt : Infinity;
    this.speed = dt === Infinity ? 0 : turnSpeed(this.speed, this.lastView, this.view, dt);
    this.lastView = { ...this.view };
    this.lastFrameAt = now;
    const fast = turningFast(this.fast, this.speed);
    if (this.fast && !fast) this.occlusionAt = 0; // slow again: a full check now, keeping nothing
    this.fast = fast;
  }

  /**
   * Moves the HTML labels to their points. A label shows only when the middle of its dot is on the
   * label's own part (components/mouth-3d-dots.ts checkDots): a label whose point is behind
   * another part (the lower teeth in front of the tongue tip, the face in front of the ridge)
   * hides instead of marking the wrong part; a dot over the edge of its part moves a few px onto it.
   * Cost: checked at most every OCCLUSION_MS while the model moves, only the middle of each dot
   * (most of the time); the rings too once it is still (and on a new sound or size). Not checked
   * at all while it turns fast (trackSpeed): the labels are faded out then.
   */
  private placeLabels() {
    if (this.labels.size === 0 || !this.model) return;
    const now = performance.now();
    const forced = this.occlusionAt === 0;
    const moving = !!this.tween || now - this.lastMove < IDLE_MS;
    const check = !this.fast && (forced || (!this.settled && now - this.occlusionAt >= OCCLUSION_MS));
    const v = new THREE.Vector3();
    const cam = this.camera.position;
    const items: DotLabel[] = [];
    for (const [id, { at, part }] of this.labels) {
      v.set(at[0], at[1], at[2]);
      this.parts.localToWorld(v);
      const dist = v.distanceTo(cam);
      v.project(this.camera);
      items.push({ id, x: (v.x * 0.5 + 0.5) * this.size.w, y: (-v.y * 0.5 + 0.5) * this.size.h, part, dist });
    }
    if (check) {
      this.occlusionAt = now;
      const full = forced || !moving || ++this.cheapRun % FULL_EVERY === 0;
      const meshes = this.parts.children.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh);
      this.rays.prepare(this.camera, this.parts, meshes, this.size.w, this.size.h, items);
      this.dots = checkDots(this.rays, items, { priority: this.priority, facts: this.model.facts, full, forced, prev: this.dots });
      // Still, and no shown label waiting for a second failed check: nothing to check until it moves.
      if (full && !moving) this.settled = [...this.dots.values()].every((d) => d.fails === 0);
    }
    if (this.labelBox) {
      // Faded out while it turns fast (CSS in components/mouth-3d.tsx); shown after the check above.
      if (this.fast) this.labelBox.dataset.fast = "true";
      else delete this.labelBox.dataset.fast;
    }
    if ((this.fast || !this.settled) && !this.settle) {
      // One more frame when the next check is due (after a drag, a full check once it is still).
      const wait = this.fast ? FAST_POLL_MS : Math.max(OCCLUSION_MS - (now - this.occlusionAt), moving ? IDLE_MS - (now - this.lastMove) : 0);
      this.settle = window.setTimeout(() => {
        this.settle = 0;
        this.requestRender();
      }, wait + 16);
    }
    const shown: { id: LabelId; el: HTMLElement; x: number; y: number }[] = [];
    for (const it of items) {
      const { el, leader } = this.labels.get(it.id) as LabelEl;
      const d = this.dots.get(it.id);
      const x = it.x + (d?.spot[0] ?? 0);
      const y = it.y + (d?.spot[1] ?? 0);
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      if (d?.shown) shown.push({ id: it.id, el, x, y });
      else {
        el.dataset.hidden = "true";
        if (leader) leader.dataset.hidden = "true";
      }
    }
    this.placeTexts(shown);
  }

  /**
   * Places the label texts (lib/mouth-3d.ts layoutTexts: off each other, inside the box, the least
   * important label hidden when there is no room), then draws each leader from the point to the
   * nearest edge of its text where the text really ended up.
   */
  private placeTexts(shown: { id: LabelId; el: HTMLElement; x: number; y: number }[]) {
    // Read every size first, then write (one layout per frame).
    const els = new Map<LabelId, { el: HTMLElement; text: HTMLElement; leader: HTMLElement | null }>();
    const items: TextIn[] = [];
    for (const s of shown) {
      const text = s.el.querySelector<HTMLElement>(".mouth3d-text");
      const leader = this.labels.get(s.id)?.leader ?? null;
      if (!text || !text.offsetWidth) {
        s.el.dataset.hidden = "false";
        if (leader) leader.dataset.hidden = "true";
        continue;
      }
      els.set(s.id, { el: s.el, text, leader });
      items.push({ id: s.id, x: s.x, y: s.y, w: text.offsetWidth, h: text.offsetHeight });
    }
    this.lastTexts = layoutTexts(items, this.size.w, this.size.h, this.view.yaw, this.priority, this.lastTexts);
    for (const b of this.lastTexts) {
      const e = els.get(b.id);
      if (!e) continue;
      e.el.dataset.hidden = b.hidden ? "true" : "false";
      // The leaders are in their own layer under every label (components/mouth-3d.tsx): a text is
      // never crossed by another label's leader.
      const [nx, ny] = leaderEnd(b);
      const len = Math.hypot(nx - b.x, ny - b.y);
      if (e.leader) e.leader.dataset.hidden = b.hidden || len < LEADER_MIN ? "true" : "false";
      if (b.hidden) continue;
      e.text.style.left = `${(b.left - b.x).toFixed(1)}px`;
      e.text.style.top = `${(b.top - b.y).toFixed(1)}px`;
      if (!e.leader || len < LEADER_MIN) continue;
      e.leader.style.width = `${len.toFixed(1)}px`;
      e.leader.style.transform = `translate(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px) rotate(${((Math.atan2(ny - b.y, nx - b.x) * 180) / Math.PI).toFixed(1)}deg)`;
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
