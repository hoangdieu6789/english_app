"use client";

// Today's goal as a 3D ring (docs/design-system.md, "3D depth"): a thick ring built from
// stacked SVG copies (CSS 3D, no WebGL: a tiny object that only needs to turn a little, so
// plain layers are cheaper and sharper than a canvas), on a coin that holds the count. The
// arc fills to today's progress when the page opens, follows the hero parallax (data-depth,
// components/parallax-hero.tsx) and spins once when the goal is reached: when it is reached
// while the page is open, or the first time this learner sees it that day on this device.
// The count is a flat layer above the 3D object, so it stays sharp; it moves with the centre of
// the coin (data-parallax="coin", lib/depth.ts coinShift), so it stays centred while the ring turns. Reduced motion: no fill
// animation, no turn, no spin. High contrast: flat ring with strong outlines.

import { useEffect, useLayoutEffect, useRef } from "react";
import { RING_COIN_Z, RING_PERSPECTIVE, RING_REST, coinShift, goalFill, goalSpinKey, ringGeometry, shouldCelebrate } from "@/lib/depth";
import { depthIsStill } from "@/components/tilt-card";
import { SPARK } from "@/components/parallax-hero";

const SIZE = 136; // viewBox; the ring is drawn at var(--ring) (136px, 88px on phones)
const STROKE = 13;
const LAYERS = 6; // edge copies behind the front face, 2px apart (12px thick)

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function Ring({ className, offset, c, r, z = 0 }: { className: string; offset: number; c: number; r: number; z?: number }) {
  const cx = SIZE / 2;
  return (
    <svg className={className} viewBox={`0 0 ${SIZE} ${SIZE}`} focusable="false" aria-hidden style={z ? { transform: `translateZ(${z}px)` } : undefined}>
      <circle className="g3d-track" cx={cx} cy={cx} r={r} fill="none" strokeWidth={STROKE} />
      <circle
        className="g3d-arc"
        cx={cx}
        cy={cx}
        r={r}
        fill="none"
        strokeWidth={STROKE}
        strokeLinecap="round"
        strokeDasharray={c}
        transform={`rotate(-90 ${cx} ${cx})`}
        style={{ strokeDashoffset: offset, visibility: offset >= c - 0.01 ? "hidden" : undefined }}
      />
    </svg>
  );
}

/** userId: the signed-in learner; the "spun today" day is kept per learner (localStorage
 *  goalSpinKey(userId) = YYYY-MM-DD). No spin until it is known. */
export function GoalRing3D({ done, goal, label, ariaLabel, userId }: { done: number; goal: number; label: string; ariaLabel: string; userId?: string }) {
  const fill = goalFill(done, goal);
  const { r, c, offset } = ringGeometry(fill, SIZE, STROKE);
  const spinRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);

  // Put the count on the coin's centre in the resting pose (the hero parallax moves it from
  // there); again when the ring changes size (136px, 88px on phones).
  useLayoutEffect(() => {
    const el = labelRef.current;
    if (!el) return;
    // Placed without the 700ms follow transition (globals.css .g3d-label): the first paint must
    // not show the count sliding a few px from the box centre onto the coin.
    const place = () => {
      const c = coinShift(0, 0, el.offsetWidth);
      el.style.transition = "none";
      el.style.transform = `translate(${c.x}px, ${c.y}px)`;
      void el.offsetHeight; // apply the move now, before the transition comes back
      el.style.transition = "";
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const prev = useRef<number | null>(null);
  const prevGoal = useRef<number | null>(null);
  const mountedAt = useRef(0);

  useEffect(() => {
    const el = spinRef.current;
    const before = prev.current;
    prev.current = fill;
    const goalChanged = prevGoal.current != null && prevGoal.current !== goal;
    prevGoal.current = goal;
    if (!mountedAt.current) mountedAt.current = performance.now();
    if (!el || !userId || depthIsStill()) return;
    const key = goalSpinKey(userId);
    let last: string | null = null;
    try {
      last = localStorage.getItem(key);
    } catch {
      // storage blocked: spin, but do not remember
    }
    const today = todayKey();
    if (!shouldCelebrate(before, fill, last, today, goalChanged)) return;
    // Start after the fill animation (about 700ms after the first render), so the learner sees
    // the ring close first. Remember the day
    // only when the spin really starts (React dev mode runs this effect twice).
    const timer = window.setTimeout(() => {
      el.classList.add("is-spinning");
      try {
        localStorage.setItem(key, today);
      } catch {
        // storage blocked: nothing to remember
      }
    }, Math.max(150, 700 - (performance.now() - mountedAt.current)));
    const end = (e: AnimationEvent) => {
      if (e.target === el) el.classList.remove("is-spinning");
    };
    el.addEventListener("animationend", end);
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener("animationend", end);
      el.classList.remove("is-spinning");
    };
  }, [fill, goal, userId]);

  return (
    <div className={`g3d${fill >= 1 ? " is-done" : ""}`} role="img" aria-label={ariaLabel} style={{ perspective: RING_PERSPECTIVE }}>
      {/* Sparks around the ring (part of the hero scene, data-depth for the parallax). Placed
          in ring units at the corners, outside the ring's reach: the ring is a circle of 50
          units + its 3D edge, a 0.6-deep layer moves at most 8.4px, so they never slip behind
          it (viewBox: the ring box is 15…115). */}
      <div className="ph-layer g3d-orbit" data-depth="0.6" aria-hidden>
        <svg viewBox="0 0 130 130" focusable="false">
          <path className="ph-spark" d={SPARK} transform="translate(120 9) scale(0.8)" />
          <path className="ph-spark ph-spark-soft ph-wide" d={SPARK} transform="translate(125 120) scale(0.7)" />
          <circle className="ph-dot" cx="6" cy="114" r="2.2" />
        </svg>
      </div>
      <div className="g3d-rest" style={{ transform: `rotateX(${RING_REST.rx}deg) rotateY(${RING_REST.ry}deg)` }}>
        <div className="g3d-tilt" data-depth="1" data-parallax="tilt">
          <div className="g3d-spin" ref={spinRef} style={{ ["--g3d-c" as string]: c }}>
            {Array.from({ length: LAYERS }, (_, i) => (
              <Ring key={i} className="g3d-face g3d-edge" offset={offset} c={c} r={r} z={-2 * (LAYERS - i)} />
            ))}
            <div className="g3d-coin" style={{ transform: `translateZ(${RING_COIN_Z}px)` }} />
            <Ring className="g3d-face g3d-front" offset={offset} c={c} r={r} />
          </div>
          <span className="g3d-burst">
            {Array.from({ length: 8 }, (_, i) => (
              <span key={i} style={{ ["--a" as string]: `${i * 45}deg` }} />
            ))}
          </span>
        </div>
      </div>
      <div className="g3d-label" aria-hidden data-parallax="coin" ref={labelRef}>
        <div>
          <div className="dash-ring-value">
            {done}/{goal}
          </div>
          <div className="dash-ring-label">{label}</div>
        </div>
      </div>
    </div>
  );
}
