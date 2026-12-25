// Label dots of the 3D mouth model: is each dot on its own part, and where it goes (used by
// components/mouth-3d-scene.ts; no DOM, no WebGL, so scripts/mouth-3d.test.mjs runs the same code).
//
// A check casts a few dozen rays per label (lib/mouth-3d.ts findDotSpot). three.js tests a ray
// against every triangle of every part (about 19 000), which cost up to 85 ms a check with the CPU
// slowed 4x. DotRays projects the triangles to the screen once per check and keeps, for each label,
// only those near its dot: a ray then tests a few hundred. Every ray starts at the camera, so a
// ray through a pixel can only meet a triangle that covers that pixel on screen: the same hits.

import * as THREE from "three";
import { DOT_APART, DOT_MOVES, LOOK_AT, cameraDir, decideDot, dotContacts, dotMoves, findDotSpot, lookAt, type DotHit, type DotState, type LabelId, type ModelFacts, type View } from "@/lib/mouth-3d";

export const FOV = 30;

/** Model space (x right = toward the back of the head, y down, w into the head) -> world (y up,
 *  the open side of the cut toward +z): half a turn around x, the look-at point at the origin. */
export function placeRoot(root: THREE.Object3D, ...groups: THREE.Object3D[]) {
  root.rotation.x = Math.PI;
  for (const g of groups) g.position.set(-LOOK_AT[0], -LOOK_AT[1], -LOOK_AT[2]);
}

/** Puts the camera for a view: a distance that fits the mouth region (about the 2D side view's
 *  frame) at any aspect. */
export function aimCamera(camera: THREE.PerspectiveCamera, view: View) {
  const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  // From the front only half a face shows (it is cut down the middle): come closer.
  const front = Math.sin(THREE.MathUtils.degToRad(Math.max(0, Math.min(90, view.yaw))));
  const needH = 90 - 22 * front; // half height to show (side units): nose to voice box
  const needW = 98 - 40 * front;
  const dist = Math.max(needH / half, needW / (half * camera.aspect));
  const [dx, dy, dw] = cameraDir(view);
  const [lx, ly, lw] = lookAt(view);
  // Model -> world: (x - L, -(y - L), -(w - L)).
  const target = new THREE.Vector3(lx - LOOK_AT[0], -(ly - LOOK_AT[1]), -(lw - LOOK_AT[2]));
  camera.position.set(target.x + dx * dist, target.y - dy * dist, target.z - dw * dist);
  camera.up.set(0, 1, 0);
  camera.lookAt(target);
  camera.updateMatrixWorld();
}

/** How far (px) around a label point a check may cast: the farthest dot move, its ring, a margin. */
const REGION_PX = 6 + 3.5 + 1.5;
/** A screen box is grown by this much (px) so a ray on a triangle's edge is never missed. */
const EDGE_PX = 0.5;

type MeshData = { part: string; pos: ArrayLike<number>; idx: ArrayLike<number> | null; cull: number };

/** Rays from the camera through pixels near a few label points (see the top of the file). */
export class DotRays {
  private meshes: MeshData[] = [];
  private screen: Float32Array[] = [];
  /** Per region: the triangles near it (mesh, a, b, c: 4 numbers each) and their screen boxes (x0, y0, x1, y1). */
  private tris: number[][] = [];
  private boxes: number[][] = [];
  private regions: { x: number; y: number }[] = [];
  private toLocal = new THREE.Matrix4();
  private fromNdc = new THREE.Matrix4();
  private origin = new THREE.Vector3();
  private q = new THREE.Vector3();
  private w = 1;
  private h = 1;

  /** Projects the parts for this camera and keeps the triangles near each region centre (px). */
  prepare(camera: THREE.Camera, parts: THREE.Object3D, meshes: THREE.Mesh[], w: number, h: number, regions: { x: number; y: number }[]) {
    this.w = w;
    this.h = h;
    this.regions = regions;
    parts.updateMatrixWorld();
    // Everything is worked out in the parts' own space (only a turn and a move from world space:
    // distances are the same).
    this.toLocal.copy(parts.matrixWorld).invert();
    this.origin.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.toLocal);
    const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(parts.matrixWorld);
    this.fromNdc.copy(m).invert();
    const e = m.elements;
    this.meshes = meshes.map((mesh) => {
      const geo = mesh.geometry;
      const mat = mesh.material as THREE.Material;
      return { part: String(mesh.userData.part), pos: geo.getAttribute("position").array, idx: geo.getIndex()?.array ?? null, cull: mat.side === THREE.FrontSide ? 1 : mat.side === THREE.BackSide ? -1 : 0 };
    });
    this.tris = regions.map(() => []);
    this.boxes = regions.map(() => []);
    if (!regions.length) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const r of regions) {
      minX = Math.min(minX, r.x - REGION_PX);
      minY = Math.min(minY, r.y - REGION_PX);
      maxX = Math.max(maxX, r.x + REGION_PX);
      maxY = Math.max(maxY, r.y + REGION_PX);
    }
    this.meshes.forEach((md, mi) => {
      const n = md.pos.length / 3;
      let s = this.screen[mi];
      if (!s || s.length < n * 3) s = this.screen[mi] = new Float32Array(n * 3);
      const p = md.pos;
      for (let i = 0; i < n; i++) {
        const x = p[i * 3];
        const y = p[i * 3 + 1];
        const z = p[i * 3 + 2];
        const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
        const cx = e[0] * x + e[4] * y + e[8] * z + e[12];
        const cy = e[1] * x + e[5] * y + e[9] * z + e[13];
        s[i * 3] = (cx / cw) * 0.5 * w + 0.5 * w;
        s[i * 3 + 1] = (-(cy / cw) * 0.5 + 0.5) * h;
        s[i * 3 + 2] = cw; // behind the camera when <= 0
      }
      const count = md.idx ? md.idx.length : n;
      for (let t = 0; t + 2 < count; t += 3) {
        const a = md.idx ? md.idx[t] : t;
        const b = md.idx ? md.idx[t + 1] : t + 1;
        const c = md.idx ? md.idx[t + 2] : t + 2;
        const behind = s[a * 3 + 2] <= 0 || s[b * 3 + 2] <= 0 || s[c * 3 + 2] <= 0;
        let x0 = -Infinity;
        let x1 = Infinity;
        let y0 = -Infinity;
        let y1 = Infinity;
        if (!behind) {
          x0 = Math.min(s[a * 3], s[b * 3], s[c * 3]) - EDGE_PX;
          x1 = Math.max(s[a * 3], s[b * 3], s[c * 3]) + EDGE_PX;
          y0 = Math.min(s[a * 3 + 1], s[b * 3 + 1], s[c * 3 + 1]) - EDGE_PX;
          y1 = Math.max(s[a * 3 + 1], s[b * 3 + 1], s[c * 3 + 1]) + EDGE_PX;
          if (x1 < minX || x0 > maxX || y1 < minY || y0 > maxY) continue;
        }
        regions.forEach((r, ri) => {
          if (x1 < r.x - REGION_PX || x0 > r.x + REGION_PX || y1 < r.y - REGION_PX || y0 > r.y + REGION_PX) return;
          this.tris[ri].push(mi, a, b, c);
          this.boxes[ri].push(x0, y0, x1, y1);
        });
      }
    });
  }

  /** The first part a ray through the pixel (px, py) meets, near region ri: its part and distance from the camera. */
  cast(ri: number, px: number, py: number): { part: string; distance: number } | null {
    const tris = this.tris[ri];
    const boxes = this.boxes[ri];
    if (!tris) return null;
    // The ray in the parts' space: from the camera through the pixel.
    const q = this.q.set((px / this.w) * 2 - 1, -(py / this.h) * 2 + 1, 0.5).applyMatrix4(this.fromNdc);
    const o = this.origin;
    let dx = q.x - o.x;
    let dy = q.y - o.y;
    let dz = q.z - o.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;
    let best = Infinity;
    let part: string | null = null;
    for (let k = 0, t = 0; t < tris.length; k += 4, t += 4) {
      if (px < boxes[k] || px > boxes[k + 2] || py < boxes[k + 1] || py > boxes[k + 3]) continue;
      const md = this.meshes[tris[t]];
      const p = md.pos;
      const a = tris[t + 1] * 3;
      const b = tris[t + 2] * 3;
      const c = tris[t + 3] * 3;
      // Moller-Trumbore, with three.js's culling (a FrontSide material is hit from the front only).
      const e1x = p[b] - p[a];
      const e1y = p[b + 1] - p[a + 1];
      const e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a];
      const e2y = p[c + 1] - p[a + 1];
      const e2z = p[c + 2] - p[a + 2];
      // Face normal (e1 x e2) against the ray: > 0 is the back of the triangle.
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const dn = dx * nx + dy * ny + dz * nz;
      if (dn === 0 || (md.cull === 1 && dn > 0) || (md.cull === -1 && dn < 0)) continue;
      const px2 = dy * e2z - dz * e2y;
      const py2 = dz * e2x - dx * e2z;
      const pz2 = dx * e2y - dy * e2x;
      const det = e1x * px2 + e1y * py2 + e1z * pz2;
      const inv = 1 / det;
      const tx = o.x - p[a];
      const ty = o.y - p[a + 1];
      const tz = o.z - p[a + 2];
      const u = (tx * px2 + ty * py2 + tz * pz2) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (dist >= 0 && dist < best) {
        best = dist;
        part = md.part;
      }
    }
    return part === null ? null : { part, distance: best };
  }
}

/** A label for a check: its point on screen (px), its part, and the point's distance from the camera. */
export type DotLabel = { id: LabelId; x: number; y: number; part: string; dist: number };

/** A label shows only when its own part is the first thing in front of its point, at most this far
 *  in front (side units): the points sit just under the cut face, and seen from the front the lip /
 *  teeth / tongue tip points are a few units behind the front surface. */
export const OWN_HIT_AHEAD = 8;

/** Moves a dot may take to keep apart from a more important one: the dot moves, and 6 px. */
const SPREAD_MOVES: [number, number][] = [...DOT_MOVES];
for (const d of [6]) {
  const k = d * Math.SQRT1_2;
  SPREAD_MOVES.push([0, -d], [0, d], [-d, 0], [d, 0], [-k, -k], [k, -k], [-k, k], [k, k]);
}

/**
 * One label check: for each label, where its dot goes and whether it shows (lib/mouth-3d.ts
 * findDotSpot, decideDot). full: rings too (idle, a new sound); else only the middle of each dot
 * (cheap, while the model moves). forced: a new sound or a jump of the view (no keeping a label
 * that fails). Then a dot nearer than DOT_APART to a more important one moves along its part.
 * rays must have been prepared with one region per label, in the same order.
 */
export function checkDots(rays: DotRays, labels: DotLabel[], opts: { priority: LabelId[]; facts: ModelFacts; full: boolean; forced: boolean; prev: Map<LabelId, DotState> }): Map<LabelId, DotState> {
  const out = new Map<LabelId, DotState>();
  const casts = labels.map((l, i) => {
    const memo = new Map<number, DotHit>();
    return (dx: number, dy: number): DotHit => {
      const key = Math.round(dx * 100) * 100000 + Math.round(dy * 100);
      let hit = memo.get(key);
      if (hit === undefined) {
        const h = rays.cast(i, l.x + dx, l.y + dy);
        hit = h ? { part: h.part, delta: h.distance - l.dist } : null;
        memo.set(key, hit);
      }
      return hit;
    };
  });
  const ringOk = new Map<LabelId, boolean>();
  labels.forEach((l, i) => {
    const prev = opts.prev.get(l.id);
    const contacts = dotContacts(opts.facts, l.part);
    const found = findDotSpot(casts[i], l.part, { ownAhead: OWN_HIT_AHEAD, contacts, full: opts.full, moves: dotMoves(prev?.shown ? prev.spot : undefined) });
    const st = decideDot(found, prev, { full: opts.full, first: opts.priority[0] === l.id, forced: opts.forced });
    out.set(l.id, st);
    ringOk.set(l.id, !!found.ring && st.shown && st.spot === found.ring);
  });
  // Dots too near each other: the less important one moves (most important first keeps its spot).
  const rank = (id: LabelId) => (opts.priority.indexOf(id) + 6) % 6; // not in the list: last
  const order = labels.map((l, i) => ({ l, i })).sort((a, b) => rank(a.l.id) - rank(b.l.id));
  const placed: [number, number][] = [];
  for (const { l, i } of order) {
    const st = out.get(l.id) as DotState;
    if (!st.shown) continue;
    const at = (m: [number, number]): [number, number] => [l.x + m[0], l.y + m[1]];
    const apart = (m: [number, number]) => Math.min(Infinity, ...placed.map((p) => Math.hypot(at(m)[0] - p[0], at(m)[1] - p[1])));
    if (apart(st.spot) < DOT_APART) {
      const contacts = dotContacts(opts.facts, l.part);
      const needRing = opts.full && (ringOk.get(l.id) ?? false);
      let best = st.spot;
      let bestApart = apart(st.spot);
      for (const m of SPREAD_MOVES) {
        const d = apart(m);
        if (d <= bestApart + 0.5) continue;
        const fit = findDotSpot(casts[i], l.part, { ownAhead: OWN_HIT_AHEAD, contacts, full: needRing, moves: [m] });
        if (!(needRing ? fit.ring : fit.core)) continue;
        best = m;
        bestApart = d;
        if (d >= DOT_APART) break; // the nearest move (they are in order of size) that is enough
      }
      st.spot = best;
    }
    placed.push(at(st.spot));
  }
  return out;
}
