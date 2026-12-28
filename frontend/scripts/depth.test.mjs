// 3D depth maths (lib/depth.ts): card tilt, hero parallax, goal ring. Run: npm run test:depth
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FLAT,
  TILT_MAX_DEG,
  TILT_MAX_LIFT_PX,
  clamp,
  goalFill,
  maxTiltDeg,
  coinShift,
  goalSpinKey,
  isIOS,
  orientationOffset,
  projectedDiscCentre,
  screenTilt,
  TILT_SECTION_DEG,
  parallaxShift,
  pointerOffset,
  ringGeometry,
  shouldCelebrate,
  tiltFromPointer,
  tiltTransform,
} from "../lib/depth.ts";

const box = { left: 100, top: 50, width: 300, height: 120 };

test("clamp keeps values in range and centres NaN", () => {
  assert.equal(clamp(5, 0, 1), 1);
  assert.equal(clamp(-5, 0, 1), 0);
  assert.equal(clamp(0.3, 0, 1), 0.3);
  assert.equal(clamp(NaN, -1, 1), 0);
});

test("tilt cap: small cards get the full 6 degrees, big cards less", () => {
  assert.equal(maxTiltDeg(240, 110), TILT_MAX_DEG);
  const wide = maxTiltDeg(1120, 200);
  assert.ok(wide < 2 && wide > 1, `wide card ${wide}`);
  // A card's edge never moves more than TILT_MAX_LIFT_PX toward or away from the viewer.
  for (const w of [200, 360, 540, 800, 1120, 2000]) {
    const deg = maxTiltDeg(w, 100);
    assert.ok((w / 2) * Math.sin((deg * Math.PI) / 180) <= TILT_MAX_LIFT_PX + 0.05, `width ${w}: ${deg}`);
    assert.ok(deg <= TILT_MAX_DEG);
  }
  assert.ok(maxTiltDeg(0, 0) <= TILT_MAX_DEG); // no box: still capped, no NaN
});

test("tilt follows the pointer: the side under it goes down", () => {
  const m = 5;
  const centre = tiltFromPointer(250, 110, box, m);
  assert.deepEqual(centre, { rx: 0, ry: 0, gx: 50, gy: 50 });
  const right = tiltFromPointer(400, 110, box, m);
  assert.equal(right.ry, m); // CSS rotateY(+) = right edge away
  assert.equal(right.rx, 0);
  assert.equal(right.gx, 100);
  const top = tiltFromPointer(250, 50, box, m);
  assert.equal(top.rx, m); // CSS rotateX(+) = top edge away
  assert.equal(top.gy, 0);
  const bottomLeft = tiltFromPointer(100, 170, box, m);
  assert.deepEqual(bottomLeft, { rx: -m, ry: -m, gx: 0, gy: 100 });
});

test("tilt is clamped: pointer outside the card, or a cap above 6", () => {
  const far = tiltFromPointer(5000, -5000, box, 4);
  assert.deepEqual(far, { rx: 4, ry: 4, gx: 100, gy: 0 });
  const big = tiltFromPointer(400, 170, box, 45);
  assert.equal(Math.abs(big.rx), TILT_MAX_DEG);
  assert.equal(Math.abs(big.ry), TILT_MAX_DEG);
  assert.deepEqual(tiltFromPointer(1, 1, { left: 0, top: 0, width: 0, height: 10 }), FLAT);
  // Default cap comes from the box size.
  const auto = tiltFromPointer(400, 110, { left: 100, top: 50, width: 300, height: 120 });
  assert.equal(auto.ry, maxTiltDeg(300, 120));
});

test("tilt transform string", () => {
  assert.equal(tiltTransform({ rx: 1.5, ry: -2, gx: 0, gy: 0 }), "perspective(900px) rotateX(1.5deg) rotateY(-2deg)");
  assert.equal(tiltTransform(FLAT, 600), "perspective(600px) rotateX(0deg) rotateY(0deg)");
});

test("parallax: pointer and phone tilt map to -1..1, front layers move more", () => {
  assert.deepEqual(pointerOffset(250, 110, box), { x: 0, y: 0 });
  assert.deepEqual(pointerOffset(9999, -9999, box), { x: 1, y: -1 });
  assert.deepEqual(pointerOffset(1, 1, { left: 0, top: 0, width: 0, height: 0 }), { x: 0, y: 0 });
  assert.deepEqual(orientationOffset(50, 0, { x: 0, y: 50 }), { x: 0, y: 0 }); // held at 50°: centre
  assert.deepEqual(orientationOffset(90, -60, { x: 0, y: 50 }), { x: -1, y: 1 });
  assert.deepEqual(orientationOffset(55, 4, { x: 0, y: 50 }), { x: 0.2, y: 0.25 });
  assert.deepEqual(orientationOffset(null, 10, { x: 0, y: 0 }), { x: 0, y: 0 }); // desktop: no sensor
  const back = parallaxShift({ x: 1, y: -1 }, 0.2);
  const front = parallaxShift({ x: 1, y: -1 }, 1);
  assert.ok(Math.abs(front.x) > Math.abs(back.x));
  assert.deepEqual(front, { x: 14, y: -14 });
  assert.deepEqual(parallaxShift({ x: 1, y: 1 }, 5, 10), { x: 10, y: 10 }); // depth clamped
  assert.deepEqual(parallaxShift({ x: 0, y: 0 }, 1), { x: 0, y: 0 });
});

test("goal fill: 0..1, extra answers stay full, bad data stays empty", () => {
  assert.equal(goalFill(0, 10), 0);
  assert.equal(goalFill(6, 10), 0.6);
  assert.equal(goalFill(10, 10), 1);
  assert.equal(goalFill(25, 10), 1);
  assert.equal(goalFill(-3, 10), 0);
  assert.equal(goalFill(3, 0), 0);
  assert.equal(goalFill(NaN, 10), 0);
});

test("ring geometry: offset = empty part of the circumference", () => {
  const empty = ringGeometry(0, 136, 13);
  assert.equal(empty.r, 61.5);
  assert.equal(empty.offset, empty.c);
  const half = ringGeometry(0.5, 136, 13);
  assert.ok(Math.abs(half.offset - half.c / 2) < 1e-9);
  assert.equal(ringGeometry(1, 136, 13).offset, 0);
  assert.equal(ringGeometry(2, 136, 13).offset, 0);
  assert.equal(ringGeometry(-1, 136, 13).offset, empty.c);
});

test("celebrate: once a day, or when the goal is reached on the page", () => {
  assert.equal(shouldCelebrate(null, 0.9, null, "2026-12-25"), false);
  assert.equal(shouldCelebrate(null, 1, null, "2026-12-25"), true); // first look today
  assert.equal(shouldCelebrate(null, 1, "2026-12-25", "2026-12-25"), false); // already spun
  assert.equal(shouldCelebrate(null, 1, "2026-12-24", "2026-12-25"), true); // new day
  assert.equal(shouldCelebrate(0.9, 1, "2026-12-25", "2026-12-25"), true); // just reached
  assert.equal(shouldCelebrate(1, 1, "2026-12-25", "2026-12-25"), false); // refetch, no change
});

test("celebrate (review): a goal changed on the page does not spin again on a day it already spun", () => {
  const day = "2026-12-25";
  assert.equal(shouldCelebrate(0.5, 1, day, day, true), false, "goal lowered back after the spin: no second spin");
  assert.equal(shouldCelebrate(0.5, 1, "2026-12-24", day, true), true, "not spun today yet: spins");
  assert.equal(shouldCelebrate(0.5, 1, null, day, true), true, "never spun: spins");
  assert.equal(shouldCelebrate(0.8, 1, day, day, false), true, "same goal, more practice reached it again: spins");
});

test("phone tilt: landscape swaps the axes, the held pose reads as centre", () => {
  assert.deepEqual(screenTilt(40, 5, 0), { x: 5, y: 40 });
  assert.deepEqual(screenTilt(40, 5, 90), { x: 40, y: -5 });
  assert.deepEqual(screenTilt(40, 5, 180), { x: -5, y: -40 });
  assert.deepEqual(screenTilt(40, 5, 270), { x: -40, y: 5 });
  assert.deepEqual(screenTilt(40, 5, -90), { x: -40, y: 5 }); // same as 270
  // Landscape (90): tipping the screen's right edge down changes beta, not gamma.
  const base = screenTilt(2, -70, 90);
  assert.deepEqual(orientationOffset(2, -70, base, 90), { x: 0, y: 0 });
  assert.deepEqual(orientationOffset(12, -70, base, 90), { x: 0.5, y: 0 });
  assert.deepEqual(orientationOffset(2, -80, base, 90), { x: 0, y: 0.5 });
});

test("iOS detection: only iPhone / iPad (also iPadOS as Mac with touch)", () => {
  assert.equal(isIOS("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", 5), true);
  assert.equal(isIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", 5), true); // iPadOS
  assert.equal(isIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome", 0), false); // a Mac
  assert.equal(isIOS("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131 Mobile", 5), false);
});

test("goal ring: the count follows the coin centre, spin day is per learner", () => {
  assert.deepEqual(projectedDiscCentre(50, 0, []), { x: 0, y: 0 }); // not turned: centred
  assert.deepEqual(projectedDiscCentre(50, -6, [["x", 30]], 1e9), { x: 0, y: 3 }); // no perspective: depth only
  // Measured in Chromium (DOM.getContentQuads): the coin at rest sits 3.88px right, 2.58px down.
  const rest = coinShift(0, 0);
  assert.ok(Math.abs(rest.x - 3.88) < 0.05 && Math.abs(rest.y - 2.58) < 0.05, JSON.stringify(rest));
  const left = coinShift(0, -12);
  const right = coinShift(0, 12);
  assert.ok(right.x < rest.x && left.x > rest.x); // turns with the ring (the coin is behind the front face)
  assert.ok(Math.abs(right.x) < 8 && Math.abs(left.x) < 8);
  const small = coinShift(0, 0, 88); // phones: smaller ring, smaller shift
  assert.ok(small.x < rest.x && small.x > 0);
  assert.equal(goalSpinKey("u1"), "speakup.goalSpin.u1");
  assert.notEqual(goalSpinKey("u1"), goalSpinKey("u2"));
});

test("section cards tilt less than link cards", () => {
  assert.ok(TILT_SECTION_DEG < TILT_MAX_DEG);
  assert.equal(maxTiltDeg(300, 100, TILT_SECTION_DEG), TILT_SECTION_DEG);
});
