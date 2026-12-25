"use client";

// Today's goal as a 3D ring (docs/design-system.md, "3D depth"): a thick ring built from
// stacked SVG copies (CSS 3D, no WebGL: a tiny object that only needs to turn a little, so
// plain layers are cheaper and sharper than a canvas), on a coin that holds the count. The
// arc fills to today's progress when the page opens, follows the hero parallax (data-depth,
// components/parallax-hero.tsx) and spins once when the goal is reached: when it is reached
// while the page is open, or the first time it is seen that day on this device.
// The count is a flat layer above the 3D object, so it stays sharp. Reduced motion: no fill
// animation, no turn, no spin. High contrast: flat ring with strong outlines.

import { useEffect, useRef } from "react";
import { goalFill, ringGeometry, shouldCelebrate } from "@/lib/depth";
import { depthIsStill } from "@/components/tilt-card";

const SIZE = 136; // viewBox; the ring is drawn at var(--ring) (136px, 88px on phones)
const STROKE = 13;
const LAYERS = 6; // edge copies behind the front face, 2px apart (12px thick)
const SPIN_KEY = "speakup.goalSpin"; // YYYY-MM-DD of the last spin on this device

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

export function GoalRing3D({ done, goal, label, ariaLabel }: { done: number; goal: number; label: string; ariaLabel: string }) {
  const fill = goalFill(done, goal);
  const { r, c, offset } = ringGeometry(fill, SIZE, STROKE);
  const spinRef = useRef<HTMLDivElement>(null);
  const prev = useRef<number | null>(null);

  useEffect(() => {
    const el = spinRef.current;
    const before = prev.current;
    prev.current = fill;
    if (!el || depthIsStill()) return;
    let last: string | null = null;
    try {
      last = localStorage.getItem(SPIN_KEY);
    } catch {
      // storage blocked: spin, but do not remember
    }
    const today = todayKey();
    if (!shouldCelebrate(before, fill, last, today)) return;
    // Start after the fill animation, so the learner sees the ring close first. Remember the day
    // only when the spin really starts (React dev mode runs this effect twice).
    const timer = window.setTimeout(() => {
      el.classList.add("is-spinning");
      try {
        localStorage.setItem(SPIN_KEY, today);
      } catch {
        // storage blocked: nothing to remember
      }
    }, before == null ? 700 : 150);
    const end = (e: AnimationEvent) => {
      if (e.target === el) el.classList.remove("is-spinning");
    };
    el.addEventListener("animationend", end);
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener("animationend", end);
      el.classList.remove("is-spinning");
    };
  }, [fill]);

  return (
    <div className={`g3d${fill >= 1 ? " is-done" : ""}`} role="img" aria-label={ariaLabel}>
      <div className="g3d-rest">
        <div className="g3d-tilt" data-depth="1" data-parallax="tilt">
          <div className="g3d-spin" ref={spinRef} style={{ ["--g3d-c" as string]: c }}>
            {Array.from({ length: LAYERS }, (_, i) => (
              <Ring key={i} className="g3d-face g3d-edge" offset={offset} c={c} r={r} z={-2 * (LAYERS - i)} />
            ))}
            <div className="g3d-coin" />
            <Ring className="g3d-face g3d-front" offset={offset} c={c} r={r} />
          </div>
          <span className="g3d-burst">
            {Array.from({ length: 8 }, (_, i) => (
              <span key={i} style={{ ["--a" as string]: `${i * 45}deg` }} />
            ))}
          </span>
        </div>
      </div>
      <div className="g3d-label" aria-hidden>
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
