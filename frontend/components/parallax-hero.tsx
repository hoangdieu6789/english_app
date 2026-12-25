"use client";

// The home greeting panel with a layered scene behind the text (docs/design-system.md,
// "3D depth"): a far glow, voice-wave hills and a few sparks, drawn from palette tokens.
// Layers with data-depth move with the mouse (and, on touch phones other than iOS, with the
// phone's tilt): the front layers move more. An element with data-parallax="tilt" turns instead
// of moving (the 3D goal ring); one with data-parallax="coin" follows the centre of the ring's
// coin (the goal count, a flat layer, stays centred on it). Text never moves otherwise.
// Cost: passive listeners, at most one rAF per frame, a few transform writes (composited).
// Reduced motion or high contrast: no movement (high contrast also hides the decoration).

import { useEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { coinShift, isIOS, orientationOffset, parallaxShift, pointerOffset, screenTilt } from "@/lib/depth";
import { depthIsStill } from "@/components/tilt-card";

/** Largest turn (deg) of a data-parallax="tilt" element at depth 1. */
const TURN_MAX_DEG = 12;

export function ParallaxHero({ className = "", children, ...rest }: ComponentPropsWithoutRef<"section">) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>("[data-depth], [data-parallax=coin]"));
    let frame = 0;
    let px = 0;
    let py = 0;
    let pointer = false;
    let off = { x: 0, y: 0 };
    let base: { x: number; y: number } | null = null; // phone tilt that reads as centre

    const paint = () => {
      frame = 0;
      if (pointer) off = pointerOffset(px, py, el.getBoundingClientRect());
      const o = depthIsStill() ? { x: 0, y: 0 } : off;
      for (const it of items) {
        const d = Number(it.dataset.depth) || 0;
        const kind = it.dataset.parallax;
        if (kind === "tilt" || kind === "coin") {
          const k = kind === "coin" ? 1 : d;
          const rx = Math.round(-o.y * k * TURN_MAX_DEG * 100) / 100 || 0;
          const ry = Math.round(o.x * k * TURN_MAX_DEG * 100) / 100 || 0;
          if (kind === "tilt") {
            it.style.transform = rx || ry ? `rotateX(${rx}deg) rotateY(${ry}deg)` : "";
          } else {
            const c = coinShift(rx, ry, it.offsetWidth);
            it.style.transform = `translate(${c.x}px, ${c.y}px)`;
          }
        } else {
          const s = parallaxShift(o, d);
          it.style.transform = s.x || s.y ? `translate3d(${s.x}px, ${s.y}px, 0)` : "";
        }
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || depthIsStill()) return;
      px = e.clientX;
      py = e.clientY;
      if (!pointer) {
        pointer = true;
        el.dataset.parallax = "pointer";
      }
      schedule();
    };
    const onLeave = () => {
      if (!pointer) return;
      pointer = false;
      off = { x: 0, y: 0 };
      delete el.dataset.parallax;
      schedule();
    };

    // Phone tilt: touch screens only, never a permission prompt, listened to only while the
    // panel is on screen. iOS / iPadOS sends no events until requestPermission() (a prompt), so
    // it is skipped there. (Chromium has requestPermission too but does not need it, so its
    // presence is not a test.) The way the phone is held when the panel comes on screen, or
    // when the screen turns, reads as centre; landscape swaps the axes.
    const canOrient =
      "DeviceOrientationEvent" in window && matchMedia("(hover: none)").matches && !isIOS(navigator.userAgent, navigator.maxTouchPoints);
    const angle = () => screen.orientation?.angle ?? 0;
    const onOrient = (e: DeviceOrientationEvent) => {
      if (pointer || e.beta == null || e.gamma == null || depthIsStill()) return;
      const a = angle();
      if (base == null) base = screenTilt(e.beta, e.gamma, a);
      off = orientationOffset(e.beta, e.gamma, base, a);
      el.dataset.parallax = "orient";
      schedule();
    };
    const recentre = () => {
      base = null;
    };
    let listening = false;
    const io = canOrient
      ? new IntersectionObserver(([entry]) => {
          if (entry.isIntersecting && !listening) {
            recentre();
            window.addEventListener("deviceorientation", onOrient, { passive: true });
          }
          if (!entry.isIntersecting && listening) window.removeEventListener("deviceorientation", onOrient);
          listening = entry.isIntersecting;
        })
      : null;
    io?.observe(el);
    if (canOrient) screen.orientation?.addEventListener("change", recentre);

    const opts = { passive: true } as const;
    el.addEventListener("pointermove", onMove, opts);
    el.addEventListener("pointerleave", onLeave, opts);
    el.addEventListener("pointercancel", onLeave, opts);
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("pointercancel", onLeave);
      window.removeEventListener("deviceorientation", onOrient);
      screen.orientation?.removeEventListener("change", recentre);
      io?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <section ref={ref} className={`dash-hero parallax-hero${className ? ` ${className}` : ""}`} {...rest}>
      <HeroScene />
      {children}
    </section>
  );
}

// Four-point spark, centred on 0,0. Also used by the sparks around the goal ring.
export const SPARK = "M0 -7 L1.8 -1.8 L7 0 L1.8 1.8 L0 7 L-1.8 1.8 L-7 0 L-1.8 -1.8Z";

/** The decoration behind the hero text: back (glow) to front (sparks). Colours: globals.css.
 *  The near sparks sit left of the ring and are hidden on phones, where the text runs under
 *  them. The sparks next to the ring live with it (components/goal-ring-3d.tsx), placed in ring
 *  units, so they never move behind it on any screen size. */
function HeroScene() {
  return (
    <div className="ph-scene" aria-hidden>
      <div className="ph-layer ph-glow" data-depth="0.2" />
      <div className="ph-layer ph-waves" data-depth="0.5">
        <svg viewBox="0 0 1200 200" preserveAspectRatio="none" focusable="false">
          <path className="ph-wave-a" d="M0 118 C 160 78 300 150 460 116 S 760 70 920 108 S 1120 150 1200 104 V200 H0Z" />
          <path className="ph-wave-b" d="M0 160 C 210 126 360 188 610 156 S 960 124 1200 160 V200 H0Z" />
        </svg>
      </div>
      <div className="ph-layer ph-near ph-wide" data-depth="1">
        <svg viewBox="0 0 240 160" preserveAspectRatio="xMidYMid meet" focusable="false">
          <path className="ph-spark" d={SPARK} transform="translate(30 34) scale(1.1)" />
          <circle className="ph-dot" cx="64" cy="128" r="3.5" />
          <circle className="ph-dot" cx="12" cy="92" r="2" />
        </svg>
      </div>
    </div>
  );
}
