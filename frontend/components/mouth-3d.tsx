"use client";

// The 3D tab of the sound guide: a half head cut down the middle (lips, teeth, gum ridge, palate,
// soft palate, tongue, jaw, nose), drawn by components/mouth-3d-scene.ts from the same pose as the
// 2D pictures. This module (with three.js) is loaded only when the 3D tab is opened
// (components/mouth-diagram.tsx). No WebGL, or the scene cannot start: onUnavailable() and the
// guide shows the 2D pictures instead.

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Icon } from "@/components/icon";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { DEFAULT_VIEW, VIEW_PRESETS, presetOf, viewForDrag, viewForKey, type LabelId, type PresetId, type View } from "@/lib/mouth-3d";
import type { Pose, Shape } from "@/lib/mouth-shapes";
import { MouthScene, readMouthColors, webglAvailable } from "./mouth-3d-scene";

const VISUALLY_HIDDEN: CSSProperties = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 };

/** Where each label's text sits from its point (CSS px): away from the mouth, not on top of each other. */
const LABEL_OFFSET: Record<LabelId, [number, number]> = {
  lips: [-38, 6],
  teeth: [-26, -34],
  ridge: [14, -40],
  softPalate: [30, -30],
  tongueTip: [16, 38],
};
/** From the front the cut is on the right and the face on the left: labels go to the empty right side. */
const LABEL_OFFSET_FRONT: Record<LabelId, [number, number]> = {
  lips: [56, 34],
  teeth: [56, -34],
  ridge: [56, -60],
  softPalate: [56, -84],
  tongueTip: [56, 66],
};
const LABEL_IDS = Object.keys(LABEL_OFFSET) as LabelId[];
const PRESETS: PresetId[] = ["side", "threeQuarter", "front"];

function Label({ id, text, front }: { id: LabelId; text: string; front: boolean }) {
  const [dx, dy] = (front ? LABEL_OFFSET_FRONT : LABEL_OFFSET)[id];
  const len = Math.hypot(dx, dy);
  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  const tx = dx < -5 ? "-100%" : dx > 5 ? "0%" : "-50%";
  const ty = dy < -5 ? "-100%" : dy > 5 ? "0%" : "-50%";
  return (
    <div className="mouth3d-label" data-part={id} data-hidden="true">
      <span className="mouth3d-dot" />
      <span className="mouth3d-leader" style={{ width: len, transform: `rotate(${ang}deg)` }} />
      <span className="mouth3d-text" style={{ transform: `translate(calc(${dx}px + ${tx}), calc(${dy}px + ${ty}))` }}>
        {text}
      </span>
    </div>
  );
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
  const drag = useRef<{ id: number; x: number; y: number; view: View } | null>(null);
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
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, view };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    go(viewForDrag(d.view, e.clientX - d.x, e.clientY - d.y), false);
  }
  function endDrag(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === e.pointerId) drag.current = null;
  }

  const at = presetOf(view);
  const angleName = at ? t(`sounds.3d.angle.${at}` as MessageKey) : t("sounds.3d.angle.custom");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <style>{`
        .mouth3d-box { position: relative; width: 100%; aspect-ratio: 4 / 3; max-height: 460px; border-radius: var(--ds-radius-lg); background: var(--ds-surface-subtle); border: 1px solid var(--ds-border); overflow: hidden; touch-action: pan-y; cursor: grab; user-select: none; }
        .mouth3d-box:active { cursor: grabbing; }
        .mouth3d-box:focus-visible { outline: 3px solid var(--ds-primary); outline-offset: 2px; }
        .mouth3d-labels { position: absolute; inset: 0; pointer-events: none; }
        .mouth3d-label { position: absolute; left: 0; top: 0; transition: opacity 0.15s; }
        .mouth3d-label[data-hidden="true"] { opacity: 0; }
        .mouth3d-dot { position: absolute; left: -4px; top: -4px; width: 8px; height: 8px; border-radius: 50%; background: var(--ds-text); border: 2px solid var(--ds-surface); }
        .mouth3d-leader { position: absolute; left: 0; top: 0; height: 2px; margin-top: -1px; transform-origin: 0 50%; background: var(--ds-text-secondary); }
        .mouth3d-text { position: absolute; left: var(--nx, 0px); top: var(--ny, 0px); white-space: nowrap; padding: 1px 8px; border-radius: 999px; font-size: var(--text-xs); font-weight: 700; line-height: 1.5; color: var(--ds-text); background: var(--ds-surface); border: 1px solid var(--ds-border); box-shadow: var(--ds-shadow-sm); }
        @media (prefers-reduced-motion: reduce) { .mouth3d-label { transition: none; } }
      `}</style>
      <div
        ref={box}
        className="mouth3d-box"
        tabIndex={0}
        role="img"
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
          {LABEL_IDS.map((id) => (
            <Label key={id} id={id} text={t(`sounds.part.${id}` as MessageKey)} front={view.yaw > 55} />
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
        <div role="group" aria-label={t("sounds.3d.angles")} style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {PRESETS.map((id) => (
            <button key={id} type="button" className={`ds-btn ds-btn-sm${at === id ? "" : " ds-btn-outline"}`} aria-pressed={at === id} onClick={() => go(VIEW_PRESETS[id], true)}>
              {t(`sounds.3d.angle.${id}` as MessageKey)}
            </button>
          ))}
        </div>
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
