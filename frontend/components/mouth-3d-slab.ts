// The rounded slab a part of the 3D mouth model is drawn as (components/mouth-3d-scene.ts). Kept
// apart from the scene (no DOM, no WebGL) so scripts/mouth-3d.test.mjs can build the same meshes
// and cast the same rays as the label check.

import * as THREE from "three";
import type { Material, Part } from "@/lib/mouth-3d";
import type { Pt } from "@/lib/mouth-shapes";

export type Palette = Record<Material | "line" | "air" | "nose" | "voice" | "block" | "ink", THREE.Color>;

const STRAIGHT = 14; // rings along the straight side of a slab (closer together near the cut)
const ROUND = 6; // rings around its rounded edge
const RINGS = STRAIGHT + ROUND;
const LAYER_STEP = 0.08; // how far a cut face sits in front of the one painted before it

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
export type SlabData = { pos: Float32Array; col: Float32Array; idx: number[]; edge: Float32Array };

export function slab(part: Part, pal: Palette, layer: number): SlabData {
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
