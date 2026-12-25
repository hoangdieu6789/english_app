// 3D mouth model (lib/mouth-3d.ts): the pure pose -> parts mapping the 3D view draws. Checks that the
// model shows the same facts as the 2D pictures and the steps (contacts, lips, jaw, soft palate),
// that its cut face is the 2D side view, and the camera rules. Run: npm run test:mouth3d
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// lib/mouth-3d.ts imports "./mouth-shapes" (no extension, like the app): resolve it to the .ts file.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (spec.startsWith(".") && !spec.endsWith(".ts")) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

const S = await import("../lib/mouth-shapes.ts");
const M = await import("../lib/mouth-3d.ts");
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
