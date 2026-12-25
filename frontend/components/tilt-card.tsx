"use client";

// A card that tilts toward the mouse (docs/design-system.md, "3D depth"). Only the card's back
// plate (surface, border, edge, moving highlight) rotates in 3D; the content never rotates, so
// text stays sharp. A card that is a link also lifts 2px while hovered or keyboard-focused and
// presses down on click; a card that is not a link (a section) only tilts a little (3°) with the
// highlight, so it does not look like a button. The card's own box never moves: the lift and
// press move its children (CSS `translate`), so the hit box stays still and a click near an
// edge always lands. Touch: no tilt, only a gentle press. Reduced motion or high contrast: no
// tilt and no lift (high contrast shows a strong outline on link cards instead).
// Cost: one passive pointermove listener per card, at most one rAF per frame, and two
// transform writes (composited, no layout or paint). Maths: lib/depth.ts.

import Link from "next/link";
import { useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { TILT_MAX_DEG, TILT_SECTION_DEG, maxTiltDeg, tiltFromPointer, tiltTransform } from "@/lib/depth";

const REDUCED = "(prefers-reduced-motion: reduce)";

/** True when depth effects must stay still: reduced motion or high contrast (live values). */
export function depthIsStill(): boolean {
  if (typeof window === "undefined") return true;
  return matchMedia(REDUCED).matches || document.documentElement.dataset.contrast === "high";
}

/** Tilt the `.tilt-plate` child of the returned element while a mouse or pen moves over it. */
export function useTilt<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    const plate = el?.querySelector<HTMLElement>(":scope > .tilt-plate");
    const glare = plate?.querySelector<HTMLElement>(".tilt-glare");
    if (!el || !plate || !glare) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    let on = false;
    const press = el.classList.contains("tilt-card-press");
    const cap = press ? TILT_MAX_DEG : TILT_SECTION_DEG;

    const paint = () => {
      frame = 0;
      if (!on) return;
      // Read before the writes below; writing transforms does not dirty layout.
      const box = el.getBoundingClientRect();
      const t = tiltFromPointer(x, y, box, maxTiltDeg(box.width, box.height, cap));
      plate.style.transform = tiltTransform(t);
      // The glare is twice the plate's size, so a 1% move of it is 2% of the plate.
      glare.style.transform = `translate3d(${(t.gx - 50) / 2}%, ${(t.gy - 50) / 2}%, 0)`;
    };
    // Touch press for link cards: data-press while the finger is down (iOS Safari gives no
    // :active without a touch listener; a scroll fires pointercancel, which lifts it again).
    const onDown = (e: PointerEvent) => {
      if (press && e.pointerType === "touch") el.dataset.press = "";
    };
    const onUp = () => {
      delete el.dataset.press;
    };
    const reset = () => {
      delete el.dataset.press;
      on = false;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      delete el.dataset.tilt;
      plate.style.transform = "";
      glare.style.transform = "";
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      x = e.clientX;
      y = e.clientY;
      if (!on) {
        if (depthIsStill()) return;
        on = true;
        el.dataset.tilt = "on";
      }
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const opts = { passive: true } as const;
    el.addEventListener("pointermove", onMove, opts);
    el.addEventListener("pointerleave", reset, opts);
    el.addEventListener("pointercancel", reset, opts);
    el.addEventListener("pointerdown", onDown, opts);
    el.addEventListener("pointerup", onUp, opts);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", reset);
      el.removeEventListener("pointercancel", reset);
      reset();
    };
  }, []);
  return ref;
}

/** The rotating back plate: put it first inside an element with `ds-card tilt-card`. */
export function TiltPlate() {
  return (
    <span className="tilt-plate" aria-hidden>
      <span className="tilt-glare" />
    </span>
  );
}

type TiltCardProps = {
  as?: "div" | "section";
  /** Makes the whole card a link (it then lifts on hover and presses down on click). */
  href?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  "aria-labelledby"?: string;
  "aria-label"?: string;
};

/** A `.ds-card` with the pointer tilt. Same box as a plain card: swapping it in moves nothing. */
export function TiltCard({ as = "div", href, className = "", style, children, ...aria }: TiltCardProps) {
  const ref = useTilt<HTMLElement>();
  const cls = `ds-card tilt-card${href ? " tilt-card-press" : ""}${className ? ` ${className}` : ""}`;
  if (href) {
    return (
      <Link ref={ref as RefObject<HTMLAnchorElement>} href={href} className={cls} style={{ color: "inherit", ...style }} {...aria}>
        <TiltPlate />
        {children}
      </Link>
    );
  }
  const Tag = as;
  return (
    <Tag ref={ref as RefObject<HTMLDivElement>} className={cls} style={style} {...aria}>
      <TiltPlate />
      {children}
    </Tag>
  );
}
