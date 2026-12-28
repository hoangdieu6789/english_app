// 3D mouth model (lib/mouth-3d.ts): the pure pose -> parts mapping the 3D view draws. Checks that the
// model shows the same facts as the 2D pictures and the steps (contacts, lips, jaw, soft palate),
// that its cut face is the 2D side view, and the camera rules. Run: npm run test:mouth3d
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// lib/mouth-3d.ts imports "./mouth-shapes" (no extension, like the app): resolve it to the .ts file.
// components/mouth-3d-dots.ts imports "@/lib/..." (the app's alias for the frontend folder).
const FRONTEND = new URL("..", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) spec = new URL(spec.slice(2), FRONTEND).href;
    try {
      return next(spec, ctx);
    } catch (err) {
      if ((spec.startsWith(".") || spec.startsWith("file:")) && !spec.endsWith(".ts")) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

const S = await import("../lib/mouth-shapes.ts");
const M = await import("../lib/mouth-3d.ts");
const { GUIDE } = await import("../lib/mouth-guide.ts");
const { sounds: viSounds } = await import("../lib/i18n/messages/vi/sounds.ts");
const { sounds: enSounds } = await import("../lib/i18n/messages/en/sounds.ts");
const { tips: viTips } = await import("../lib/i18n/messages/vi/tips.ts");
const { tips: enTips } = await import("../lib/i18n/messages/en/tips.ts");
const THREE = await import("three");
const D = await import("../components/mouth-3d-dots.ts");
const { slab } = await import("../components/mouth-3d-slab.ts");
const { MOUTH_SOUNDS, UPPER_INCISOR_TIP, UPPER_TOOTH, RIDGE, blendPose, jawOutline, lowerIncisorTip, lowerToothPoints, mouthSound, poseOf, roofY, sampleSmooth, shapeFacts, tonguePoints, upperOutline } = S;
const { buildModel, clampView, cameraDir, cutOutline, DEFAULT_VIEW, insideOutline, LABEL_CLEAR, LABEL_INSIDE, LABEL_PART, LABEL_W, LATERAL_DROP, lipShape, lookAt, openingAt, outlineMargin, PITCH_RANGE, presetOf, teethInnerW, TIP_REACH, VIEW_PRESETS, viewForDrag, viewForKey, YAW_RANGE } = M;

const shape = (p, i = 0) => mouthSound(p).shapes[i];
const pose = (p, i = 0) => poseOf(shape(p, i));
const model = (p, i = 0) => buildModel(pose(p, i), shape(p, i).air, shape(p, i).voiced);
const part = (m, id) => m.parts.find((x) => x.id === id);
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
/** Every point of a part's cut face (w = 0 or its start depth), through place(). */
const cutFace = (pt) => pt.outline.map(([u, v]) => pt.place(u, v, pt.from ?? 0));

test("every sound builds a model: finite numbers, one depth per outline point, all labels", () => {
  for (const s of MOUTH_SOUNDS) {
    s.shapes.forEach((sh, i) => {
      const m = buildModel(poseOf(sh), sh.air, sh.voiced);
      for (const pt of m.parts) {
        assert.ok(pt.outline.length >= 3, `${s.phoneme}#${i} ${pt.id}: outline`);
        assert.equal(pt.depth.length, pt.outline.length, `${s.phoneme}#${i} ${pt.id}: depths`);
        pt.outline.forEach(([u, v], k) => {
          for (const w of [0, pt.depth[k] / 2, pt.depth[k]]) for (const n of pt.place(u, v, w)) assert.ok(Number.isFinite(n), `${s.phoneme}#${i} ${pt.id}: NaN`);
          assert.ok(pt.depth[k] > (pt.from ?? 0), `${s.phoneme}#${i} ${pt.id}: depth ${pt.depth[k]}`);
        });
      }
      assert.deepEqual(m.labels.map((l) => l.id).sort(), ["lips", "ridge", "softPalate", "teeth", "tongueTip"]);
      assert.doesNotMatch(JSON.stringify(m.markers), /null|NaN/);
    });
  }
});

test("the cut face is the 2D side view (same outlines, same front teeth)", () => {
  for (const ph of ["th", "f", "p", "k", "r", "l", "aa", "uw"]) {
    const p = pose(ph);
    const m = model(ph);
    // Upper lip + palate, jaw and tongue: the 2D outlines, unchanged at the cut.
    const same = (got, want, what) => {
      assert.equal(got.length, want.length, `${ph}: ${what} points`);
      got.forEach(([x, y], k) => assert.ok(near(x, want[k][0], 1e-9) && near(y, want[k][1], 1e-9), `${ph}: ${what} point ${k}`));
    };
    same(cutFace(part(m, "upper")), upperOutline(p), "upper");
    same(cutFace(part(m, "jaw")), jawOutline(p), "jaw");
    same(cutFace(part(m, "tongue")), sampleSmooth(tonguePoints(p), true, 8), "tongue");
    // The middle front teeth: the 2D tooth outlines (the lower one turned with the jaw).
    cutFace(part(m, "upperTooth0")).forEach(([x, y], k) => assert.ok(near(x, UPPER_TOOTH[k][0], 1e-3) && near(y, UPPER_TOOTH[k][1], 1e-3), `${ph}: upper tooth`));
    const lower = lowerToothPoints(p);
    cutFace(part(m, "lowerTooth0")).forEach(([x, y], k) => assert.ok(near(x, lower[k][0], 1e-3) && near(y, lower[k][1], 1e-3), `${ph}: lower tooth ${x},${y} vs ${lower[k]}`));
  }
});

test("θ ð: the tongue tip sits between the upper and lower teeth, in front of them, and shows through the lips", () => {
  for (const ph of ["th", "dh"]) {
    const m = model(ph);
    const p = pose(ph);
    assert.ok(m.facts.tipBetweenTeeth, `${ph}: tip not between the teeth`);
    const tongue = cutFace(part(m, "tongue"));
    const tip = tongue.reduce((a, b) => (b[0] < a[0] ? b : a));
    const upperTooth = cutFace(part(m, "upperTooth0"));
    const toothFront = Math.min(...upperTooth.map((q) => q[0]));
    const upperEdge = Math.max(...upperTooth.map((q) => q[1]));
    const lowerEdge = lowerIncisorTip(p.jaw)[1];
    assert.ok(tip[0] < toothFront + 1, `${ph}: tip at x ${tip[0].toFixed(1)}, teeth front ${toothFront}`);
    assert.ok(tip[1] > UPPER_INCISOR_TIP[1] - 1 && tip[1] < lowerEdge + 1, `${ph}: tip y ${tip[1].toFixed(1)} not between ${upperEdge} and ${lowerEdge.toFixed(1)}`);
    // The tip is narrower than the mouth opening, so the front view shows it between the teeth.
    const tipDepth = part(m, "tongue").depth[tongue.indexOf(tip)];
    assert.ok(tipDepth < m.facts.lips.openHalf, `${ph}: tip ${tipDepth} wider than the opening ${m.facts.lips.openHalf}`);
  }
  for (const s of MOUTH_SOUNDS) for (const sh of s.shapes) if (sh.tip !== "dental") assert.equal(buildModel(poseOf(sh), sh.air, sh.voiced).facts.tipBetweenTeeth, false, s.phoneme);
});

test("f v: the upper front teeth rest on the lower lip", () => {
  for (const ph of ["f", "v"]) {
    const m = model(ph);
    assert.ok(m.facts.teethOnLip, ph);
    // The top of the lower lip (the jaw's cut face, near the front) touches the upper tooth's tip.
    const jaw = cutFace(part(m, "jaw")).filter(([x]) => x < 56);
    const top = jaw.reduce((a, b) => (b[1] < a[1] ? b : a));
    const d = Math.hypot(top[0] - UPPER_INCISOR_TIP[0], top[1] - UPPER_INCISOR_TIP[1]);
    assert.ok(d < 2.5, `${ph}: lower lip ${d.toFixed(1)} from the teeth`);
  }
  assert.equal(model("th").facts.teethOnLip, false);
  assert.equal(model("p").facts.teethOnLip, false);
});

test("lips: p b m closed all across; open lips close at the corners (the opening is an ellipse)", () => {
  for (const ph of ["p", "b", "m"]) {
    const m = model(ph);
    assert.ok(m.facts.lipsClosed, ph);
    assert.equal(m.facts.lips.openHalf, 0, ph);
    for (const w of [0, 5, 15, 30]) assert.equal(openingAt(m.facts.lips, w), 0);
  }
  for (const ph of ["th", "aa", "iy", "uw", "ae"]) {
    const p = pose(ph);
    const m = model(ph);
    assert.equal(m.facts.lipsClosed, false, ph);
    const up = part(m, "upper");
    const jaw = part(m, "jaw");
    const gap = (w) => jaw.place(p.lt[0], p.lt[1], w)[1] - up.place(p.ulb[0], p.ulb[1], w)[1];
    assert.ok(near(gap(0), p.lt[1] - p.ulb[1], 1e-6), `${ph}: the cut shows the 2D opening`);
    assert.ok(gap(m.facts.lips.openHalf * 0.5) > 0.5, `${ph}: closed too early`);
    assert.ok(Math.abs(gap(m.facts.lips.openHalf + 0.5)) < 1e-6, `${ph}: lips do not meet at the corner (${gap(m.facts.lips.openHalf + 0.5)})`);
  }
});

test("lips: u w rounded, narrow and pushed out; i spread and wide (same as the 2D front view)", () => {
  const neutral = lipShape(pose("ax"));
  for (const ph of ["uw", "w"]) {
    const l = lipShape(pose(ph));
    assert.ok(l.half < neutral.half - 8, `${ph}: lips ${l.half.toFixed(1)} not narrower than ə ${neutral.half.toFixed(1)}`);
    assert.ok(l.openHalf < neutral.openHalf / 2, `${ph}: opening not small`);
    assert.ok(l.front < neutral.front - 3, `${ph}: lips not pushed out (${l.front} vs ${neutral.front})`);
    assert.equal(shapeFacts(shape(ph)).lips, "roundedOut");
  }
  const i = lipShape(pose("iy"));
  assert.ok(i.half > neutral.half + 3 && i.openHalf > neutral.openHalf, "i not spread");
  assert.ok(i.front >= neutral.front, "i lips pushed out");
  // The red of the lips: full in the middle, none past the corners.
  const m = model("iy");
  const tint = part(m, "upper").tint;
  const p = pose("iy");
  assert.ok(tint.weight(p.ulb[0], p.ulb[1], 0) > 0.95);
  assert.equal(tint.weight(p.ulb[0], p.ulb[1], i.half + 3), 0);
});

test("k g ŋ: the back of the tongue touches the soft palate; the tip stays down", () => {
  for (const ph of ["k", "g", "ng"]) {
    const m = model(ph);
    const p = pose(ph);
    assert.ok(m.facts.backContact, `${ph}: no contact`);
    assert.ok(m.facts.minGap <= 1.5 && m.facts.minGap > -1.5, `${ph}: gap ${m.facts.minGap}`);
    assert.equal(m.facts.tipContact, false);
    // Where it touches: at the back (soft palate / back of the roof).
    const touch = sampleSmooth(tonguePoints(p), true, 24).filter(([x, y]) => roofY(x, p.velum) !== null && y - roofY(x, p.velum) <= 1.5);
    assert.ok(touch.length > 0 && touch.every(([x]) => x > 100), `${ph}: contact not at the back`);
  }
  for (const ph of ["t", "s", "iy", "uw", "r"]) assert.equal(model(ph).facts.backContact, false, ph);
});

test("r ɝ: tip curled back, touching nothing; l t d n: tip on the ridge", () => {
  for (const ph of ["r", "er"]) {
    const m = model(ph);
    assert.ok(m.facts.tipCurled, ph);
    assert.equal(m.facts.tipContact, false, ph);
    assert.ok(m.facts.minGap > 1.5, `${ph}: touches (${m.facts.minGap.toFixed(1)})`);
    assert.ok(pose(ph).tip[0] > RIDGE[0] + 8, `${ph}: tip not behind the ridge`);
  }
  for (const ph of ["l", "t", "d", "n"]) {
    const m = model(ph);
    assert.ok(m.facts.tipContact, `${ph}: tip not on the ridge`);
    assert.ok(Math.hypot(pose(ph).tip[0] - RIDGE[0], pose(ph).tip[1] - RIDGE[1]) < 3, `${ph}: tip not at the ridge`);
  }
  // l: the air goes around the sides of the tongue (dashed, like the 2D picture).
  assert.ok(model("l").markers.some((x) => x.kind === "air" && x.dashed));
  assert.ok(model("t").markers.some((x) => x.kind === "air" && !x.dashed));
});

test("æ ɑ: jaw wide open; i u: almost closed", () => {
  for (const ph of ["ae", "aa"]) {
    const m = model(ph);
    assert.ok(m.facts.jawDeg > 10, `${ph}: jaw ${m.facts.jawDeg}`);
    assert.ok(m.facts.lips.openHeight > 25, `${ph}: opening ${m.facts.lips.openHeight}`);
  }
  for (const ph of ["iy", "uw"]) assert.ok(model(ph).facts.jawDeg < 3, ph);
  // The lower teeth turn with the jaw: lower for an open jaw.
  const y = (ph) => Math.max(...cutFace(part(model(ph), "lowerTooth3")).map((q) => q[1]));
  assert.ok(y("aa") > y("iy") + 15);
});

test("nasals: soft palate lowered and air out of the nose; every other sound keeps it raised", () => {
  for (const s of MOUTH_SOUNDS) {
    s.shapes.forEach((sh, i) => {
      const m = buildModel(poseOf(sh), sh.air, sh.voiced);
      const nasal = s.group === "nasal";
      assert.equal(m.facts.velumLowered, nasal, `${s.phoneme}#${i}`);
      assert.equal(m.markers.some((x) => x.kind === "nose"), nasal, `${s.phoneme}#${i}: nose air`);
      assert.equal(m.facts.velumLowered, shapeFacts(sh).nose, `${s.phoneme}#${i}: words`);
    });
  }
  // The soft palate hangs lower (its lowest point) for /m/ than for /b/.
  const low = (ph) => Math.max(...part(model(ph), "velum").outline.map((q) => q[1]));
  assert.ok(low("m") > low("b") + 12, `velum ${low("m")} vs ${low("b")}`);
});

test("markers: voice on for voiced sounds, a block for stops and nasals, noise for stops / hiss / breath", () => {
  for (const s of MOUTH_SOUNDS) {
    const sh = s.shapes[0];
    const m = buildModel(poseOf(sh), sh.air, sh.voiced);
    const voice = m.markers.find((x) => x.kind === "voice");
    assert.equal(voice.on, sh.voiced, s.phoneme);
    assert.equal(m.markers.some((x) => x.kind === "block"), sh.air === "stop" || sh.air === "nasal", `${s.phoneme}: block`);
    assert.equal(m.markers.some((x) => x.kind === "noise"), ["stop", "friction", "glottal"].includes(sh.air), `${s.phoneme}: noise`);
  }
});

test("the model's facts say what the 2D words say, for every shape", () => {
  for (const s of MOUTH_SOUNDS) {
    s.shapes.forEach((sh, i) => {
      const f = buildModel(poseOf(sh), sh.air, sh.voiced).facts;
      const w = shapeFacts(sh);
      const id = `${s.phoneme}#${i}`;
      assert.equal(f.tipBetweenTeeth, w.tongue === "tipBetween", `${id}: between`);
      assert.equal(f.teethOnLip, w.lips === "teethOnLip", `${id}: teeth on lip`);
      assert.equal(f.lipsClosed, w.lips === "closed", `${id}: closed`);
      assert.equal(f.tipContact, w.tongue === "tipRidge" || w.tongue === "tipBehindRidgeTouch", `${id}: tip contact`);
      assert.equal(f.backContact, w.back === "velar", `${id}: back contact`);
      assert.equal(f.tipCurled, w.tongue === "tipCurled", `${id}: curled`);
      if (w.lips === "spread") assert.ok(f.lips.half > lipShape(pose("ax")).half, `${id}: spread`);
      if (w.lips === "roundedOut") assert.ok(f.lips.half < lipShape(pose("ax")).half - 8, `${id}: rounded`);
      if (w.jaw === "open") assert.ok(f.jawDeg > 8, `${id}: jaw open`);
      if (w.jaw === "closed") assert.ok(f.jawDeg < 3.2, `${id}: jaw closed`);
    });
  }
});

test("moving sounds: a blended pose builds a model between the two shapes", () => {
  for (const ph of ["ay", "ow", "w", "ch"]) {
    const [a, b] = [pose(ph, 0), pose(ph, 1)];
    const [fa, fb] = [model(ph, 0).facts, model(ph, 1).facts];
    const mid = buildModel(blendPose(a, b, 0.5), shape(ph).air, shape(ph).voiced).facts;
    const lo = Math.min(fa.jawDeg, fb.jawDeg);
    const hi = Math.max(fa.jawDeg, fb.jawDeg);
    assert.ok(mid.jawDeg >= lo - 1e-9 && mid.jawDeg <= hi + 1e-9, `${ph}: jaw`);
    assert.ok(mid.lips.half >= Math.min(fa.lips.half, fb.lips.half) - 1e-9 && mid.lips.half <= Math.max(fa.lips.half, fb.lips.half) + 1e-9, `${ph}: lips`);
  }
});

test("labels point at the parts the steps name", () => {
  const m = model("th");
  const at = Object.fromEntries(m.labels.map((l) => [l.id, l.at]));
  assert.ok(Math.hypot(at.tongueTip[0] - pose("th").tip[0], at.tongueTip[1] - pose("th").tip[1]) < 4, "tongue tip label near the tip");
  assert.ok(Math.hypot(at.ridge[0] - RIDGE[0], at.ridge[1] - RIDGE[1]) < 2.5, "ridge label just inside the palate at the ridge");
  assert.ok(Math.hypot(at.teeth[0] - UPPER_INCISOR_TIP[0], at.teeth[1] - UPPER_INCISOR_TIP[1]) < 3);
  // The soft palate label moves down with the soft palate (nasals).
  const soft = (ph) => model(ph).labels.find((l) => l.id === "softPalate").at[1];
  assert.ok(soft("m") > soft("b") + 5);
});

test("camera: limited turning, preset angles, arrow keys, drag, reset", () => {
  assert.deepEqual(clampView({ yaw: 500, pitch: -90 }), { yaw: YAW_RANGE[1], pitch: PITCH_RANGE[0] });
  assert.deepEqual(viewForKey(VIEW_PRESETS.side, "ArrowRight"), { yaw: 15, pitch: 0 });
  assert.deepEqual(viewForKey(VIEW_PRESETS.side, "ArrowUp"), { yaw: 0, pitch: 10 });
  assert.deepEqual(viewForKey({ yaw: YAW_RANGE[0], pitch: 0 }, "ArrowLeft"), { yaw: YAW_RANGE[0], pitch: 0 }, "stops at the limit");
  assert.deepEqual(viewForKey({ yaw: 70, pitch: 20 }, "Home"), DEFAULT_VIEW);
  assert.equal(viewForKey(DEFAULT_VIEW, "a"), null);
  assert.deepEqual(viewForDrag(VIEW_PRESETS.side, 10000, -10000), { yaw: YAW_RANGE[1], pitch: PITCH_RANGE[0] });
  assert.equal(presetOf(VIEW_PRESETS.front), "front");
  assert.equal(presetOf({ yaw: 41.5, pitch: 12 }), null);
  assert.equal(presetOf(DEFAULT_VIEW), "threeQuarter");
  // Side looks at the cut (from w < 0, like the 2D side view), front looks at the face (from x < 0).
  const [sx, sy, sw] = cameraDir(VIEW_PRESETS.side);
  assert.ok(near(sx, 0) && near(sy, 0) && near(sw, -1));
  const [fx, , fw] = cameraDir({ yaw: 90, pitch: 0 });
  assert.ok(near(fx, -1) && near(fw, 0));
  for (const id of Object.keys(VIEW_PRESETS)) assert.deepEqual(clampView(VIEW_PRESETS[id]), VIEW_PRESETS[id], `${id} inside the limits`);
  assert.ok(lookAt(VIEW_PRESETS.front)[2] > lookAt(VIEW_PRESETS.side)[2], "front view centres the half face");
});

/** Every pose the 3D view can show: each shape, and the blends of moving sounds. */
function* everyPose() {
  for (const s of MOUTH_SOUNDS) {
    for (const [i, sh] of s.shapes.entries()) yield { id: `${s.phoneme}#${i}`, p: poseOf(sh), sh };
    if (s.shapes[1]) for (let k = 1; k < 10; k++) yield { id: `${s.phoneme}@${k / 10}`, p: blendPose(poseOf(s.shapes[0]), poseOf(s.shapes[1]), k / 10), sh: s.shapes[0] };
  }
}

test("outline helpers: inside / margin", () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.ok(insideOutline([5, 5], sq));
  assert.ok(!insideOutline([11, 5], sq));
  assert.ok(near(outlineMargin([5, 2], sq), 2));
  assert.ok(near(outlineMargin([12, 5], sq), -2));
});

// The 3D view shows a label only when the first thing in front of its point is its own part. A
// point outside its part (floating in front of the tongue tip, in the air in front of the lips) or
// under another part's cut face (the tongue tip behind the lower front tooth) would put the dot on
// the wrong part or hide it in the default view.
test("label points: inside their own part's cut face and clear of every cut face painted in front of it, for every pose", () => {
  for (const { id, p, sh } of everyPose()) {
    const m = buildModel(p, sh.air, sh.voiced);
    const cuts = m.parts.map((pt) => ({ pt, o: cutOutline(pt) })).filter((c) => c.o);
    for (const l of m.labels) {
      assert.equal(l.part, LABEL_PART[l.id], `${id} ${l.id}: part`);
      assert.equal(l.at[2], LABEL_W, `${id} ${l.id}: depth`);
      const own = cuts.find((c) => c.pt.id === l.part);
      assert.ok(own, `${id} ${l.id}: ${l.part} has a cut face`);
      const q = [l.at[0], l.at[1]];
      const inside = outlineMargin(q, own.o);
      assert.ok(inside >= LABEL_INSIDE - 1e-9, `${id} ${l.id}: ${inside.toFixed(2)} inside ${l.part}`);
      for (const c of cuts) {
        if (c.pt.id === l.part || c.pt.layer <= own.pt.layer) continue;
        const d = -outlineMargin(q, c.o);
        assert.ok(d >= LABEL_CLEAR - 1e-9, `${id} ${l.id}: ${d.toFixed(2)} from ${c.pt.id}, which is in front of ${l.part}`);
      }
    }
    const tip = m.labels.find((l) => l.id === "tongueTip").at;
    assert.ok(Math.hypot(tip[0] - p.tip[0], tip[1] - p.tip[1]) <= TIP_REACH + 1e-9, `${id}: tongue tip label far from the tip`);
  }
});

test("label points: the tongue tip one is on the tongue in front of the lower teeth's back edge for the sounds the review found (not on the tooth)", () => {
  for (const ph of ["f", "v", "p", "b", "m", "k", "g", "ng", "uw", "w", "iy", "ih", "eh", "ae", "aa", "ay", "l", "n", "t", "d"]) {
    const m = model(ph);
    const q = m.labels.find((l) => l.id === "tongueTip").at;
    const tooth = cutOutline(part(m, "lowerTooth0"));
    assert.ok(-outlineMargin([q[0], q[1]], tooth) >= LABEL_CLEAR, `${ph}: tongue tip label on the lower tooth`);
    assert.ok(insideOutline([q[0], q[1]], cutOutline(part(m, "tongue"))), `${ph}: tongue tip label off the tongue`);
  }
  for (const ph of ["f", "v", "iy", "ae", "aa"]) {
    const m = model(ph);
    const q = m.labels.find((l) => l.id === "lips").at;
    assert.ok(insideOutline([q[0], q[1]], cutOutline(part(m, "upper"))), `${ph}: lips label in the air`);
  }
});

test("tongue sides: t s k press against the side teeth; only /l/ lowers them (the air goes out over the sides)", () => {
  // Points along the top of the tongue beside the side teeth (premolars and molars).
  const sides = (ph) => {
    const m = model(ph);
    const tg = part(m, "tongue");
    const p = pose(ph);
    return tg.outline.map((q, k) => ({ q, d: tg.depth[k], tg })).filter(({ q }) => q[0] > 72 && q[0] < 100 && Math.hypot(q[0] - p.tip[0], q[1] - p.tip[1]) > 14 && q[1] < 100);
  };
  for (const ph of ["t", "d", "s", "z", "k", "g", "n", "sh"]) {
    const pts = sides(ph);
    assert.ok(pts.length > 2, ph);
    for (const { q, d, tg } of pts) {
      assert.ok(d >= teethInnerW(q[0]) + 1, `${ph}: tongue ${d.toFixed(1)} wide at x ${q[0].toFixed(0)}, teeth at ${teethInnerW(q[0]).toFixed(1)}`);
      // Not lowered: the side at the teeth is as high as the middle.
      assert.ok(near(tg.place(q[0], q[1], teethInnerW(q[0]))[1], q[1]), `${ph}: side lowered`);
    }
  }
  for (const { q, tg } of sides("l")) {
    const y = tg.place(q[0], q[1], teethInnerW(q[0]))[1];
    assert.ok(y - q[1] >= LATERAL_DROP * 0.6, `l: side at x ${q[0].toFixed(0)} only ${(y - q[1]).toFixed(1)} lower`);
  }
  // /l/ keeps the tip on the ridge and the cut face is still the 2D side view (checked above).
  assert.ok(model("l").facts.tipContact);
  // θ: the tip is still narrow (it shows between the teeth from the front).
  assert.ok(teethInnerW(48) === 0 && teethInnerW(100) > 15);
});

// ---------------------------------------------------------------------------------------------
// Label texts on screen (layoutTexts): never on top of each other, the least important one hides
// ---------------------------------------------------------------------------------------------

const LABEL_IDS = ["lips", "teeth", "ridge", "softPalate", "tongueTip"];
/** The text sizes measured at 360 px (en). */
const TEXT_W = { lips: 44.7, teeth: 54.5, ridge: 86, softPalate: 89.8, tongueTip: 87.3 };
const prio = (ph) => M.labelPriority(S.shapeFacts(shape(ph)));
const items = (pts, w = TEXT_W) => LABEL_IDS.filter((id) => pts[id]).map((id) => ({ id, x: pts[id][0], y: pts[id][1], w: w[id], h: 25 }));
function assertClean(out, W, H, priority, what) {
  const vis = out.filter((b) => !b.hidden);
  for (let i = 0; i < vis.length; i++) {
    const a = vis[i];
    assert.ok(a.left >= M.TEXT_PAD - 0.01 && a.top >= M.TEXT_PAD - 0.01 && a.left + a.w <= W - M.TEXT_PAD + 0.01 && a.top + a.h <= H - M.TEXT_PAD + 0.01, `${what}: ${a.id} outside the box`);
    for (let j = i + 1; j < vis.length; j++) {
      const b = vis[j];
      const apart = a.left >= b.left + b.w || b.left >= a.left + a.w || a.top >= b.top + b.h || b.top >= a.top + a.h;
      assert.ok(apart, `${what}: ${a.id} on ${b.id} ${JSON.stringify([a, b])}`);
    }
  }
  // What hides is always the end of the priority list (of the labels that were shown).
  const rank = out.map((b) => priority.indexOf(b.id));
  const hiddenRanks = out.filter((b) => b.hidden).map((b) => priority.indexOf(b.id));
  const shownRanks = rank.filter((r) => !hiddenRanks.includes(r));
  if (hiddenRanks.length) assert.ok(Math.min(...hiddenRanks) > Math.max(...shownRanks), `${what}: hid ${hiddenRanks} but kept ${shownRanks}`);
}

test("label texts: the review case (360 px, yaw 56 pitch 35, /i/): Gum ridge is not under Soft palate", () => {
  const [W, H] = [316, 236.5];
  // The label points the reviewer measured (default view, ArrowUp x3).
  const pts = { lips: [152, 113.2], teeth: [174.7, 107.1], ridge: [185.8, 72.4], softPalate: [250.7, 15.1], tongueTip: [185.9, 112.6] };
  const out = M.layoutTexts(items(pts), W, H, 56, prio("iy"));
  assertClean(out, W, H, prio("iy"), "iy 56/35");
  assert.ok(out.every((b) => !b.hidden), "room for all five");
});

test("label texts: packed points in a 316 x 236 box never put a text on another (any yaw, any corner)", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const [W, H] = [316, 236];
  for (let n = 0; n < 3000; n++) {
    const yaw = -25 + rnd() * 125;
    const spread = 4 + rnd() * 60; // all five points within a few px .. 60 px
    const cx = rnd() * W;
    const cy = rnd() * H;
    const pts = Object.fromEntries(LABEL_IDS.map((id) => [id, [Math.min(W, Math.max(0, cx + (rnd() - 0.5) * spread)), Math.min(H, Math.max(0, cy + (rnd() - 0.5) * spread))]]));
    const w = Object.fromEntries(LABEL_IDS.map((id) => [id, 40 + rnd() * 70]));
    const ph = MOUTH_SOUNDS[n % MOUTH_SOUNDS.length].phoneme;
    const out = M.layoutTexts(items(pts, w), W, H, yaw, prio(ph));
    assertClean(out, W, H, prio(ph), `case ${n} yaw ${yaw.toFixed(1)}`);
    assert.ok(out.filter((b) => !b.hidden).length >= 4, `case ${n}: a 316 x 236 box has room for at least 4 texts`);
  }
});

test("label texts: a box too small for all hides the least important label (t d θ keep the tongue tip)", () => {
  const [W, H] = [150, 64];
  const pts = { lips: [70, 30], teeth: [74, 32], ridge: [78, 28], softPalate: [82, 30], tongueTip: [76, 34] };
  for (const ph of ["t", "d", "th"]) {
    const p = prio(ph);
    assert.equal(p[0], "tongueTip", `${ph}: the tongue tip matters most`);
    const out = M.layoutTexts(items(pts), W, H, 30, p);
    assertClean(out, W, H, p, ph);
    assert.ok(out.some((b) => b.hidden), `${ph}: something hides`);
    assert.equal(out.find((b) => b.id === "tongueTip").hidden, false, `${ph}: tongue tip kept`);
  }
  assert.equal(prio("k")[0], "softPalate");
  assert.equal(prio("f")[0], "teeth");
  for (const ph of ["p", "b", "m", "uw", "sh"]) assert.equal(prio(ph)[0], "lips", ph);
});

test("label priority: the label kept longest is a part the sound's steps or description name", () => {
  const RX = { tongueTip: /tongue tip|tip of (your|the) tongue/i, lips: /\blips?\b/i, teeth: /teeth|tooth/i, ridge: /ridge/i, softPalate: /soft palate/i };
  for (const s of MOUTH_SOUNDS) {
    const g = GUIDE[s.phoneme === "hh" ? "h" : s.phoneme];
    const f = S.shapeFacts(s.shapes[0]);
    const desc = [`lips.${f.lips}`, `tongue.${f.tongue}`, f.back && `back.${f.back}`].filter(Boolean).map((k) => enSounds[`sounds.desc.${k}`]).join(". ");
    const text = `${g.text.en.steps.join(" ")} ${desc}`;
    const top = M.labelPriority(f)[0];
    assert.match(text, RX[top], `${s.phoneme}: ${top} is not named in "${text}"`);
  }
});

test("label offsets: the side and front tables blend around FRONT_YAW (no jump of a text in one frame)", () => {
  for (const id of LABEL_IDS) {
    const left = (yaw) => {
      const o = M.labelOffset(id, yaw);
      return [o.dx - 90 * o.ax, o.dy - 25 * o.ay];
    };
    let prev = left(-25);
    for (let yaw = -24.75; yaw <= 100; yaw += 0.25) {
      const cur = left(yaw);
      assert.ok(Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) < 5, `${id} at ${yaw}: jumps ${cur} from ${prev}`);
      prev = cur;
    }
    assert.deepEqual(Object.values(M.labelOffset(id, 0)).slice(0, 2), M.LABEL_OFFSET[id]);
    assert.deepEqual(Object.values(M.labelOffset(id, 90)).slice(0, 2), M.LABEL_OFFSET_FRONT[id]);
  }
});

test("label texts: turning across the side / front switch moves no text more than a short hop per degree", () => {
  const [W, H] = [316, 236.5];
  const pts = { lips: [152, 96], teeth: [177, 97], ridge: [187, 61], softPalate: [244, 29], tongueTip: [190, 67] };
  for (const ph of ["t", "iy", "k"]) {
    for (const dir of [1, -1]) {
      let prev = [];
      let worst = 0;
      for (let k = 0; k <= 70; k++) {
        const yaw = dir > 0 ? 30 + k : 100 - k;
        const out = M.layoutTexts(items(pts), W, H, yaw, prio(ph), prev);
        assertClean(out, W, H, prio(ph), `${ph} walk ${yaw}`);
        for (const b of out) {
          const p = prev.find((q) => q.id === b.id && !q.hidden);
          if (p && !b.hidden) worst = Math.max(worst, Math.hypot(b.left - p.left, b.top - p.top));
        }
        prev = out;
      }
      assert.ok(worst < 90, `${ph} ${dir > 0 ? "to the front" : "to the side"}: a text hopped ${worst.toFixed(0)} px in one degree`);
    }
  }
});

test("label dots: a ray through the dot is fine on its own part, a touching part; not a part in front or one seen past the edge", () => {
  const ok = (hit, delta, own) => M.dotHitOk(hit, delta, own, 8);
  assert.ok(ok("tongue", -0.5, "tongue"), "own part at the point");
  assert.ok(ok("tongue", -6, "tongue"), "own part a little in front (front view: the tip is under the surface)");
  assert.ok(!ok("tongue", -9, "tongue"), "own part too far in front");
  assert.ok(ok("upperTooth1", 0.3, "upperTooth0"), "the next upper tooth counts for the teeth");
  assert.ok(!ok("lowerTooth0", 0.3, "upperTooth0") || M.DOT_TOUCH >= 0.3, "lower teeth are another row");
  assert.ok(!ok("lowerTooth0", -3, "tongue"), "the lower teeth in front of the tongue tip (the review case)");
  assert.ok(ok("upper", 0.5, "tongue"), "a part the tongue touches (tip on the ridge)");
  assert.ok(!ok("lowerTooth5", 32, "tongue"), "a tooth far behind: the dot hangs over the edge of the tongue");
  assert.ok(!ok("head", -40, "upper"), "the face in front of the ridge");
});

test("label dots: a dot's middle must be on its own part; a touching part is fine only on the ring (review: Teeth dot on the tongue)", () => {
  // The middle of the Teeth dot on the tongue just behind the point: dotHitOk takes it (a touching
  // part), the middle check does not.
  assert.ok(M.dotHitOk("tongue", 0.5, "upperTooth0", 8));
  assert.ok(!M.dotOnOwn({ part: "tongue", delta: 0.5 }, "upperTooth0", 8));
  assert.ok(M.dotOnOwn({ part: "upperTooth3", delta: 0.2 }, "upperTooth0", 8), "any upper tooth");
  assert.ok(!M.dotOnOwn({ part: "lowerTooth0", delta: 0 }, "upperTooth0", 8), "the lower teeth are another row");
  assert.ok(!M.dotOnOwn(null, "tongue", 8), "background");
  // A cast: the label's own part only left of x = -1.5; a touching part elsewhere.
  const cast = (dx) => (dx < -1.5 ? { part: "upperTooth0", delta: 0 } : { part: "tongue", delta: 0.5 });
  const found = M.findDotSpot(cast, "upperTooth0", { ownAhead: 8, contacts: [], full: true });
  assert.ok(found.core && found.core[0] + 1 < -1.5, `moved onto its own part: ${found.core}`);
  // Nowhere on its own part: no spot at all (it hides), whatever touches it.
  const none = M.findDotSpot(() => ({ part: "tongue", delta: 0 }), "upperTooth0", { ownAhead: 8, contacts: ["tongue"], full: true });
  assert.deepEqual(none, { core: null, ring: null });
  // The ring may be a part in contact (the lower lip 12 units behind the upper teeth for f v).
  const lip = (dx, dy) => (Math.hypot(dx, dy) < 2 ? { part: "upperTooth0", delta: 0 } : { part: "jaw", delta: 12 });
  assert.equal(M.findDotSpot(lip, "upperTooth0", { ownAhead: 8, contacts: [], full: true }).ring, null, "12 behind: past DOT_BEHIND");
  assert.deepEqual(M.findDotSpot(lip, "upperTooth0", { ownAhead: 8, contacts: ["jaw"], full: true }).ring, [0, 0], "in contact: fine");
  assert.deepEqual(M.dotContacts(M.modelFacts(pose("f")), "teeth"), ["jaw"]);
  assert.deepEqual(M.dotContacts(M.modelFacts(pose("v")), "teeth"), ["jaw"]);
  assert.ok(!M.dotContacts(M.modelFacts(pose("iy")), "teeth").includes("jaw"));
  // 2 px and diagonal moves come before 4 px ones.
  assert.ok(M.DOT_MOVES.some(([x, y]) => Math.abs(x) > 1 && Math.abs(y) > 1 && Math.hypot(x, y) < 2.5), "a 2 px diagonal move");
  for (let i = 1; i < M.DOT_MOVES.length; i++) assert.ok(Math.hypot(...M.DOT_MOVES[i]) >= Math.hypot(...M.DOT_MOVES[i - 1]) - 1e-9, "nearest moves first");
});

test("label dots (review): contacts are keyed by label, so the lips and the ridge (both on 'upper') never take each other's", () => {
  // Fake facts: the tongue tip on the ridge AND the lips closed.
  const f = { ...M.modelFacts(pose("t")), tipContact: true, lipsClosed: true, teethOnLip: false, tipBetweenTeeth: false, backContact: false };
  assert.deepEqual(M.dotContacts(f, "ridge"), ["tongue"], "the ridge: the tongue tip on it");
  assert.deepEqual(M.dotContacts(f, "lips"), ["jaw"], "the lips: the lower lip, never the tongue");
  assert.ok(!M.dotContacts({ ...f, lipsClosed: false }, "lips").includes("tongue"), "tip contact alone gives the lips nothing");
  assert.ok(!M.dotContacts({ ...f, tipContact: false }, "ridge").includes("jaw"), "closed lips give the ridge nothing");
  assert.deepEqual(M.dotContacts({ ...f, backContact: true }, "softPalate"), ["tongue"]);
  assert.deepEqual(M.dotContacts({ ...f, backContact: true }, "tongueTip"), ["upper", "velum"]);
  // In a check: the lips ring over the tongue (just behind the point) fails, the ridge ring passes.
  const cast = (dx, dy) => (Math.hypot(dx, dy) < 2 ? { part: "upper", delta: 0 } : { part: "tongue", delta: 12 });
  assert.equal(M.findDotSpot(cast, "upper", { ownAhead: 8, contacts: M.dotContacts(f, "lips"), full: true, moves: [[0, 0]] }).ring, null);
  assert.deepEqual(M.findDotSpot(cast, "upper", { ownAhead: 8, contacts: M.dotContacts(f, "ridge"), full: true, moves: [[0, 0]] }).ring, [0, 0]);
});

test("label dots (review): a core ray on a seam between two triangles of the part still counts (rays 0.25 px to each side)", () => {
  // A crack along x = 0.5 (a shared edge both triangles miss): everything else is the tongue.
  const seam = (dx) => (Math.abs(dx - 0.5) < 1e-6 ? null : { part: "tongue", delta: 0 });
  assert.ok(!M.dotOnOwn(seam(0.5, 0), "tongue", 8), "the ray on the edge misses");
  assert.ok(M.coreRayOk(seam, 0.5, 0, "tongue", 8), "both neighbours hit: a seam, it counts");
  assert.deepEqual(M.findDotSpot(seam, "tongue", { ownAhead: 8, contacts: [], full: false }).core, [0, 0], "the dot stays at its point");
  // A diagonal crack (y = x) is crossed by both pairs.
  const diag = (dx, dy) => (Math.abs(dx - dy) < 1e-6 ? null : { part: "tongue", delta: 0 });
  assert.ok(M.coreRayOk(diag, 0.5, 0.5, "tongue", 8));
  // A real edge of the part: one neighbour is on another part, so the ray does not count.
  const edge = (dx) => (dx < 0.5 ? { part: "tongue", delta: 0 } : dx === 0.5 ? null : { part: "lowerTooth0", delta: -2 });
  assert.ok(!M.coreRayOk(edge, 0.5, 0, "tongue", 8), "an outer edge is not a seam");
  assert.ok(!M.coreRayOk(() => null, 0, 0, "tongue", 8), "background");
  assert.equal(M.DOT_SEAM_PX, 0.25);
});

test("label dots (review): labels fade during a fast turn and come back below a slower speed (hysteresis)", () => {
  const a = { yaw: 0, pitch: 0 };
  // A drag of 4 degrees a frame at 60 Hz: 240 degrees a second.
  let sp = 0;
  for (let i = 0; i < 4; i++) sp = M.turnSpeed(sp, { yaw: i * 4, pitch: 0 }, { yaw: (i + 1) * 4, pitch: 0 }, 16);
  assert.ok(sp > 200 && sp < 260, `fast drag: ${sp.toFixed(0)} deg/s`);
  assert.ok(M.turningFast(false, sp), "fast: hidden");
  // Slowed to 60 deg/s: between the two limits, stays hidden; a slow turn never hides them.
  assert.ok(M.turningFast(true, 60) && !M.turningFast(false, 60), "between the limits: no change");
  assert.ok(!M.turningFast(true, M.SLOW_TURN - 1), "below SLOW_TURN: shown again");
  assert.ok(M.FAST_TURN > M.SLOW_TURN);
  // The drag stops: the next frame (60 ms later, no change) brings the speed to near 0 at once.
  const still = M.turnSpeed(sp, a, a, 60);
  assert.ok(still < M.SLOW_TURN, `after a 60 ms pause: ${still.toFixed(1)} deg/s`);
  // A single keyboard step after a long pause is no fast turn.
  assert.ok(!M.turningFast(false, M.turnSpeed(0, a, { yaw: 15, pitch: 0 }, 2000)));
});

test("label dots: hide only after two failed checks; at once when the middle is off its part; the top label stays", () => {
  const ringFail = { core: [0, 0], ring: null };
  const fine = { core: [0, 0], ring: [0, 0] };
  const off = { core: null, ring: null };
  const o = { full: true, first: false, forced: false };
  let st = M.decideDot(fine, undefined, o);
  assert.ok(st.shown);
  st = M.decideDot(ringFail, st, o);
  assert.ok(st.shown && st.fails === 1, "one failed check: still shown");
  assert.ok(!M.decideDot(ringFail, st, o).shown, "two in a row: hidden");
  assert.ok(M.decideDot(fine, st, o).shown && M.decideDot(fine, st, o).fails === 0, "a good check resets the count");
  assert.ok(!M.decideDot(off, { shown: true, spot: [0, 0], fails: 0 }, o).shown, "middle off its part: hidden at once");
  assert.ok(!M.decideDot(ringFail, { shown: true, spot: [0, 0], fails: 0 }, { ...o, forced: true }).shown, "a new sound keeps nothing");
  assert.ok(!M.decideDot(ringFail, undefined, o).shown, "a hidden label does not show on a failed ring");
  assert.ok(M.decideDot(ringFail, undefined, { ...o, first: true }).shown, "the label that matters most is not hidden by the ring alone");
  assert.ok(!M.decideDot(off, undefined, { ...o, first: true }).shown, "...but never with its middle off its part");
  // Cheap check (while moving): shown labels stay where their middle fits; hidden ones wait.
  assert.ok(M.decideDot({ core: [2, 0], ring: null }, { shown: true, spot: [0, 0], fails: 0 }, { ...o, full: false }).shown);
  assert.ok(!M.decideDot({ core: [0, 0], ring: null }, { shown: false, spot: [0, 0], fails: 0 }, { ...o, full: false }).shown);
});

test("label dots: two dots nearer than 8 px: the less important one moves along its part", () => {
  const rays = { cast: () => ({ part: "tongue", distance: 100 }) };
  const labels = [
    { id: "tongueTip", x: 100, y: 100, part: "tongue", dist: 100 },
    { id: "teeth", x: 102, y: 101, part: "tongue", dist: 100 },
  ];
  const out = D.checkDots(rays, labels, { priority: ["tongueTip", "teeth", "lips", "ridge", "softPalate"], facts: M.modelFacts(pose("t")), full: true, forced: true, prev: new Map() });
  const a = out.get("tongueTip");
  const b = out.get("teeth");
  assert.deepEqual(a.spot, [0, 0], "the more important dot stays");
  const gap = Math.hypot(102 + b.spot[0] - 100, 101 + b.spot[1] - 100);
  assert.ok(gap >= M.DOT_APART, `apart: ${gap.toFixed(1)} px`);
  assert.ok(Math.hypot(...b.spot) <= 6.01, "moved only a little");
});

// The real meshes and the real rays (three.js runs without WebGL for this): the scene's label check.
const W360 = 316;
const H360 = 236.5;
const GRAY = new Proxy({}, { get: () => new THREE.Color("gray") });
function rig(ph, i = 0) {
  const sh = shape(ph, i);
  const m = buildModel(poseOf(sh), sh.air, sh.voiced);
  const root = new THREE.Group();
  const parts = new THREE.Group();
  D.placeRoot(root, parts);
  root.add(parts);
  const mat = new THREE.MeshStandardMaterial();
  const meshes = m.parts.map((p) => {
    const d = slab(p, GRAY, p.layer);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(d.pos, 3));
    g.setIndex(d.idx);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const mesh = new THREE.Mesh(g, mat);
    mesh.userData.part = p.id;
    parts.add(mesh);
    return mesh;
  });
  root.updateMatrixWorld(true);
  return { sh, m, parts, meshes };
}
function viewCheck(r, view, W = W360, H = H360) {
  const cam = new THREE.PerspectiveCamera(D.FOV, W / H, 10, 2000);
  D.aimCamera(cam, view);
  const labels = r.m.labels.map((l) => {
    const v = new THREE.Vector3(...l.at);
    r.parts.localToWorld(v);
    const dist = v.distanceTo(cam.position);
    v.project(cam);
    return { id: l.id, x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H, part: l.part, dist };
  });
  const rays = new D.DotRays();
  rays.prepare(cam, r.parts, r.meshes, W, H, labels);
  const dots = D.checkDots(rays, labels, { priority: M.labelPriority(S.shapeFacts(r.sh)), facts: r.m.facts, full: true, forced: true, prev: new Map() });
  // What three.js's own Raycaster sees at a pixel (independent of DotRays).
  const rc = new THREE.Raycaster();
  const first = (px, py) => {
    const q = new THREE.Vector3((px / W) * 2 - 1, -(py / H) * 2 + 1, 0.5).unproject(cam).sub(cam.position).normalize();
    rc.set(cam.position, q);
    return rc.intersectObjects(r.meshes, false)[0] ?? null;
  };
  return { cam, labels, rays, dots, first };
}

test("label dots: DotRays meets the same part at the same distance as three.js's Raycaster", () => {
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let n = 0;
  for (const [ph, view] of [["dh", { yaw: 60, pitch: 22 }], ["f", { yaw: 0, pitch: 0 }], ["k", { yaw: 90, pitch: 4 }], ["uw", { yaw: -25, pitch: 35 }]]) {
    const c = viewCheck(rig(ph), view);
    c.labels.forEach((l, i) => {
      for (let k = 0; k < 60; k++) {
        const px = l.x + (rnd() - 0.5) * 20;
        const py = l.y + (rnd() - 0.5) * 20;
        const a = c.rays.cast(i, px, py);
        const h = c.first(px, py);
        assert.equal(a?.part ?? null, h?.object.userData.part ?? null, `${ph} ${l.id} at ${px.toFixed(2)}, ${py.toFixed(2)}`);
        if (a) assert.ok(Math.abs(a.distance - h.distance) < 1e-3);
        n++;
      }
    });
  }
  assert.ok(n >= 1000);
});

test("label dots (review): Teeth shows for f v in the Side view at 360 px, its middle on the teeth", () => {
  for (const ph of ["f", "v"]) {
    const r = rig(ph);
    assert.equal(M.labelPriority(S.shapeFacts(r.sh))[0], "teeth", `${ph}: the teeth matter most`);
    const c = viewCheck(r, { yaw: 0, pitch: 0 });
    const st = c.dots.get("teeth");
    assert.ok(st.shown, `${ph}: Teeth hidden in the Side view`);
    const l = c.labels.find((x) => x.id === "teeth");
    const h = c.first(l.x + st.spot[0], l.y + st.spot[1]);
    assert.match(h.object.userData.part, /^upperTooth/, `${ph}: the dot's middle is on ${h.object.userData.part}`);
  }
});

test("label dots (review): a shown dot's middle is on its own part (3 x 3 sub-pixel grid, three.js rays), every sound", () => {
  const views = [
    { yaw: 60, pitch: 22 }, // the review case: /ð/ Teeth on the tongue
    { yaw: 0, pitch: 0 },
    { yaw: 40, pitch: 12 },
    { yaw: 90, pitch: 4 },
    { yaw: 56, pitch: 35 },
    { yaw: -25, pitch: -20 },
  ];
  const bad = [];
  let shown = 0;
  for (const s of MOUTH_SOUNDS) {
    const r = rig(s.phoneme);
    for (const view of views) {
      const c = viewCheck(r, view);
      for (const l of c.labels) {
        const st = c.dots.get(l.id);
        if (!st.shown) continue;
        shown++;
        let own = 0;
        for (const gx of [-1 / 3, 0, 1 / 3]) {
          for (const gy of [-1 / 3, 0, 1 / 3]) {
            const h = c.first(l.x + st.spot[0] + gx, l.y + st.spot[1] + gy);
            if (h && M.partRow(h.object.userData.part) === M.partRow(l.part)) own++;
          }
        }
        if (own < 5) bad.push(`${s.phoneme} ${view.yaw}/${view.pitch} ${l.id}`);
      }
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(shown > MOUTH_SOUNDS.length * views.length * 3, `most labels show (${shown})`);
});

test("label texts: segmentHitsRect; layoutTexts keeps leaders from running under other texts", () => {
  const r = { left: 10, top: 10, w: 20, h: 10 };
  assert.ok(M.segmentHitsRect([0, 15], [40, 15], r), "straight through");
  assert.ok(!M.segmentHitsRect([0, 0], [40, 0], r), "above it");
  assert.ok(!M.segmentHitsRect([0, 10], [40, 10], r), "along its edge");
  assert.ok(M.segmentHitsRect([0, 0], [20, 15], r), "into it");
  assert.ok(!M.segmentHitsRect([0, 0], [9, 9], r), "short of it");
  // Leaders under another text, over the packed cases of the test above: 157 000 px of them
  // without the cost (layoutTexts), about 108 000 with it.
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const [W, H] = [316, 236];
  let under = 0;
  for (let n = 0; n < 3000; n++) {
    const yaw = -25 + rnd() * 125;
    const spread = 4 + rnd() * 60;
    const cx = rnd() * W;
    const cy = rnd() * H;
    const pts = Object.fromEntries(LABEL_IDS.map((id) => [id, [Math.min(W, Math.max(0, cx + (rnd() - 0.5) * spread)), Math.min(H, Math.max(0, cy + (rnd() - 0.5) * spread))]]));
    const w = Object.fromEntries(LABEL_IDS.map((id) => [id, 40 + rnd() * 70]));
    const ph = MOUTH_SOUNDS[n % MOUTH_SOUNDS.length].phoneme;
    const vis = M.layoutTexts(items(pts, w), W, H, yaw, prio(ph)).filter((b) => !b.hidden);
    for (const a of vis) {
      const end = M.leaderEnd(a);
      if (Math.hypot(end[0] - a.x, end[1] - a.y) < M.LEADER_MIN) continue;
      for (const b of vis) if (b !== a) under += M.segmentInRect([a.x, a.y], end, b);
    }
  }
  assert.ok(under < 125000, `leaders under texts: ${under.toFixed(0)} px`);
});

// ---------------------------------------------------------------------------------------------
// The 3D labels use the same Vietnamese names as the steps, tips and descriptions
// ---------------------------------------------------------------------------------------------

test("vi part labels: each is the word the steps / tips / descriptions use for that part; no second name", () => {
  const norm = (t) => t.normalize("NFC").toLocaleLowerCase("vi");
  const EN = { lips: /\blips?\b/i, teeth: /\bteeth\b|\btooth\b/i, ridge: /\bridge\b/i, softPalate: /soft palate/i, tongueTip: /tongue tip|tip of (your|the) tongue/i };
  // en/vi pairs of the same text: guide steps, mistakes, fixes, notes; descriptions; tips.
  const pairs = [];
  for (const e of Object.values(GUIDE)) {
    const [en, vi] = [e.text.en, e.text.vi];
    en.steps.forEach((t, i) => pairs.push([t, vi.steps[i] ?? ""]));
    for (const k of ["mistake", "fix", "note"]) if (en[k]) pairs.push([en[k], vi[k] ?? ""]);
  }
  for (const k of Object.keys(viSounds)) if (k.startsWith("sounds.desc.")) pairs.push([enSounds[k], viSounds[k]]);
  for (const k of Object.keys(viTips)) pairs.push([enTips[k], viTips[k]]);
  for (const id of LABEL_IDS) {
    const label = norm(viSounds[`sounds.part.${id}`]);
    const mention = pairs.filter(([en]) => EN[id].test(en));
    assert.ok(mention.length > 0, `${id}: no text names it`);
    assert.ok(mention.some(([, vi]) => norm(vi).includes(label)), `${id}: "${label}" is in none of the ${mention.length} vi texts that name the part`);
  }
  assert.equal(norm(viSounds["sounds.part.ridge"]), "lợi trên");
  assert.equal(norm(viSounds["sounds.part.softPalate"]), "vòm mềm");
  // The rejected variants appear nowhere in the app's source (messages, guide, pairs, components).
  const files = [];
  const walk = (dir) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f)) files.push(p);
    }
  };
  const root = new URL("..", import.meta.url).pathname;
  walk(join(root, "lib"));
  walk(join(root, "components"));
  walk(join(root, "app"));
  assert.ok(files.length > 20);
  for (const f of files) assert.doesNotMatch(norm(readFileSync(f, "utf8")), /nướu|ngạc mềm/, f);
});
