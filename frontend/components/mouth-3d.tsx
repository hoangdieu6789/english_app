"use client";

// The 3D tab of the sound guide: a half head cut down the middle (lips, teeth, gum ridge, palate,
// soft palate, tongue, jaw, nose), drawn by components/mouth-3d-scene.ts from the same pose as the
// 2D pictures. This module (with three.js) is loaded only when the 3D tab is opened
// (components/mouth-diagram.tsx). No WebGL, or the scene cannot start: onUnavailable() and the
// guide shows the 2D pictures instead.

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Icon } from "@/components/icon";
import { RadioButtons } from "@/components/radio-buttons";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { DEFAULT_VIEW, VIEW_PRESETS, presetOf, viewForDrag, viewForKey, type LabelId, type PresetId, type View } from "@/lib/mouth-3d";
import type { Pose, Shape } from "@/lib/mouth-shapes";
import { MouthScene, readMouthColors, webglAvailable } from "./mouth-3d-scene";

const VISUALLY_HIDDEN: CSSProperties = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 };

const LABEL_IDS: LabelId[] = ["lips", "teeth", "ridge", "softPalate", "tongueTip"];
const PRESETS: PresetId[] = ["side", "threeQuarter", "front"];
/** A touch drag turns the model only after this many px sideways; an up-down swipe scrolls the page. */
const TOUCH_SLOP = 8;

/** A label: its point and the text (the scene places the text). Its leader line is in a layer of
 *  its own under every label (data-leader), so no leader is ever drawn over another label's text. */
function Label({ id, text }: { id: LabelId; text: string }) {
  return (
    <div className="mouth3d-label" data-part={id} data-hidden="true">
      <span className="mouth3d-dot" />
      <span className="mouth3d-text">{text}</span>
    </div>
  );
}

/** The nearest box above el that scrolls (the guide dialog), else the page. */
function scroller(el: Element | null): Element {
  for (let e = el?.parentElement; e; e = e.parentElement) {
    const oy = getComputedStyle(e).overflowY;
    if ((oy === "auto" || oy === "scroll") && e.scrollHeight > e.clientHeight) return e;
  }
  return document.scrollingElement ?? document.documentElement;
}

export type Mouth3DProps = {
  pose: Pose;
  shape: Shape;
  /** The facts of the shape in words (the same words as the 2D pictures' label). */
  description: string;
  reduced: boolean;
  onUnavailable: () => void;
};

export default function Mouth3D({ pose, shape, description, reduced, onUnavailable }: Mouth3DProps) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const labelBox = useRef<HTMLDivElement>(null);
  const scene = useRef<MouthScene | null>(null);
  const [view, setView] = useState<View>(DEFAULT_VIEW);
  const animate = useRef(false);
  const [labels, setLabels] = useState(true);
  const [lost, setLost] = useState(false);
  // mode: "turn" (mouse, pen, or a touch that moved sideways first), "scroll" (a touch that moved
  // up or down first: the page scrolls, as the canvas takes every touch itself), "wait" (not yet known).
  const drag = useRef<{ id: number; x: number; y: number; lastY: number; view: View; mode: "wait" | "turn" | "scroll" } | null>(null);
  const descId = "mouth3d-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const unavailable = useRef(onUnavailable);
  useEffect(() => {
    unavailable.current = onUnavailable;
  });

  // Build the scene once; free it (and the WebGL context) when the tab closes or the guide goes away.
  // The canvas is made here, not by React: a context given back with dispose() cannot be used
  // again, so every new scene (a remount, or React's dev double effect) gets a fresh canvas.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!webglAvailable()) {
      unavailable.current();
      return;
    }
    const cv = document.createElement("canvas");
    cv.setAttribute("aria-hidden", "true");
    cv.style.cssText = "display:block;width:100%;height:100%";
    el.prepend(cv);
    let sc: MouthScene;
    try {
      sc = new MouthScene(cv, readMouthColors(el), labelBox.current);
    } catch {
      cv.remove();
      unavailable.current();
      return;
    }
    sc.onContextLost = () => setLost(true);
    sc.onContextRestored = () => setLost(false);
    scene.current = sc;
    const ro = new ResizeObserver(([e]) => sc.resize(e.contentRect.width, e.contentRect.height));
    ro.observe(el);
    // Theme, palette or contrast changed: read the tokens again.
    const mo = new MutationObserver(() => sc.setColors(readMouthColors(el)));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-palette", "data-contrast", "style"] });
    return () => {
      ro.disconnect();
      mo.disconnect();
      sc.dispose();
      cv.remove();
      scene.current = null;
    };
  }, []);

  useEffect(() => {
    scene.current?.setPose(pose, shape);
  }, [pose, shape]);

  useEffect(() => {
    scene.current?.setView(view, animate.current && !reduced);
    animate.current = false;
  }, [view, reduced]);

  const go = (v: View, ease: boolean) => {
    animate.current = ease;
    setView(v);
  };

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const next = viewForKey(view, e.key);
    if (!next) return;
    e.preventDefault();
    go(next, e.key === "Home");
  }
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const touch = e.pointerType === "touch";
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, lastY: e.clientY, view, mode: touch ? "wait" : "turn" };
    if (!touch) e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (d.mode === "wait") {
      if (Math.hypot(dx, dy) < TOUCH_SLOP) return;
      d.mode = Math.abs(dx) >= Math.abs(dy) ? "turn" : "scroll";
      if (d.mode === "turn") e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (d.mode === "scroll") {
      scroller(e.currentTarget).scrollBy(0, d.lastY - e.clientY);
      d.lastY = e.clientY;
      return;
    }
    // Once turning, up and down turn it too (look from above or below).
    go(viewForDrag(d.view, dx, dy), false);
  }
  function endDrag(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === e.pointerId) drag.current = null;
  }

  const at = presetOf(view);
  const angleName = at ? t(`sounds.3d.angle.${at}` as MessageKey) : t("sounds.3d.angle.custom");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <style>{`
        .mouth3d-box { position: relative; width: 100%; aspect-ratio: 4 / 3; max-height: 460px; border-radius: var(--ds-radius-lg); background: var(--ds-surface-subtle); border: 1px solid var(--ds-border); overflow: hidden; touch-action: none; cursor: grab; user-select: none; }
        .mouth3d-box:active { cursor: grabbing; }
        .mouth3d-box:focus-visible { outline: 3px solid var(--ds-primary); outline-offset: 2px; }
        .mouth3d-labels { position: absolute; inset: 0; pointer-events: none; }
        .mouth3d-label { position: absolute; left: 0; top: 0; transition: opacity 0.15s; }
        .mouth3d-label[data-hidden="true"] { opacity: 0; }
        .mouth3d-dot { position: absolute; left: -4px; top: -4px; width: 8px; height: 8px; border-radius: 50%; background: var(--ds-text); border: 2px solid var(--ds-surface); }
        .mouth3d-leaders { position: absolute; inset: 0; }
        .mouth3d-leader { position: absolute; left: 0; top: 0; width: 0; height: 2px; margin-top: -1px; transform-origin: 0 50%; background: var(--ds-text-secondary); transition: opacity 0.15s; }
        .mouth3d-leader[data-hidden="true"] { opacity: 0; }
        .mouth3d-labels[data-fast="true"] .mouth3d-label, .mouth3d-labels[data-fast="true"] .mouth3d-leader { opacity: 0; }
        .mouth3d-text { position: absolute; left: 0; top: 0; white-space: nowrap; padding: 1px 8px; border-radius: 999px; font-size: var(--text-xs); font-weight: 700; line-height: 1.5; color: var(--ds-text); background: var(--ds-surface); border: 1px solid var(--ds-border); box-shadow: var(--ds-shadow-sm); }
        @media (prefers-reduced-motion: reduce) { .mouth3d-label, .mouth3d-leader { transition: none; } }
      `}</style>
      <div
        ref={box}
        className="mouth3d-box"
        tabIndex={0}
        role="application"
        aria-roledescription={t("sounds.3d.role")}
        aria-label={t("sounds.3d.label", { view: angleName })}
        aria-describedby={descId}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div ref={labelBox} className="mouth3d-labels" aria-hidden style={{ display: labels && !lost ? undefined : "none" }}>
          <div className="mouth3d-leaders">
            {LABEL_IDS.map((id) => (
              <span key={id} className="mouth3d-leader" data-leader={id} data-hidden="true" />
            ))}
          </div>
          {LABEL_IDS.map((id) => (
            <Label key={id} id={id} text={t(`sounds.part.${id}` as MessageKey)} />
          ))}
        </div>
        {lost && (
          <p role="status" style={{ position: "absolute", inset: "auto 12px 12px", margin: 0, padding: "8px 12px", borderRadius: "var(--ds-radius-md)", background: "var(--ds-surface)", color: "var(--ds-text)", fontSize: "var(--text-sm)", border: "1px solid var(--ds-border)" }}>
            {t("sounds.3d.lost")}
          </p>
        )}
      </div>
      <p id={descId} style={VISUALLY_HIDDEN}>
        {`${description}. ${t("sounds.3d.hint")}`}
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <RadioButtons label={t("sounds.3d.angles")} options={PRESETS.map((id) => ({ value: id, label: t(`sounds.3d.angle.${id}` as MessageKey) }))} value={at} onChange={(id) => go(VIEW_PRESETS[id], true)} />
        <button type="button" className="ds-btn ds-btn-text ds-btn-sm" onClick={() => go(DEFAULT_VIEW, true)}>
          <Icon name="rewind" />
          <span>{t("sounds.3d.reset")}</span>
        </button>
        <button type="button" className="ds-btn ds-btn-text ds-btn-sm" aria-pressed={labels} onClick={() => setLabels((v) => !v)}>
          <Icon name={labels ? "eye" : "eyeOff"} />
          <span>{t("sounds.3d.labels")}</span>
        </button>
      </div>
      <p className="ds-hint" style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
        {t("sounds.3d.hint")}
      </p>
    </div>
  );
}
