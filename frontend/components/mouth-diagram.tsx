"use client";

import { Component, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@/components/icon";
import type { Mouth3DProps } from "@/components/mouth-3d";
import { RadioButtons } from "@/components/radio-buttons";
import { Loading, Skeleton } from "@/components/skeleton";
import { useI18n, type MessageKey } from "@/lib/i18n";
import { blendPose, cycleBlend, frontGeometry, poseOf, shapeFacts, sideGeometry, type MouthSound, type Pose, type Shape } from "@/lib/mouth-shapes";

// Schematic mouth pictures drawn from lib/mouth-shapes.ts (no hand-drawn picture per sound):
// the lips from the front and a side cut (lips, teeth, tongue, soft palate, air, voice).
// Colors are theme tokens; the game-world tokens (same in light and dark) give the teeth,
// tongue and the dark inside of the mouth one look in both themes.
const C = {
  tissue: "var(--ds-surface-muted)",
  line: "var(--ds-text-muted)",
  lips: "var(--ds-pink)",
  lipLine: "var(--ds-text-secondary)",
  inside: "var(--ds-game-castle)",
  teeth: "var(--ds-game-star)",
  tongue: "var(--ds-game-bad)",
  tongueLine: "var(--ds-game-bad-ink)",
  air: "var(--ds-info)",
  nose: "var(--ds-primary)",
  voice: "var(--ds-warning)",
  block: "var(--ds-danger)",
};

const REDUCED = "(prefers-reduced-motion: reduce)";
const VISUALLY_HIDDEN: React.CSSProperties = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 };

/** True when the learner asked the system for less motion (live). */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(REDUCED);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(REDUCED).matches,
    () => false,
  );
}

/** A unique id that is safe inside url(#...). */
function useSvgId(prefix: string): string {
  return prefix + useId().replace(/[^a-zA-Z0-9_-]/g, "");
}

/** The facts of a shape as words (also the screen-reader label of the pictures). */
export function useShapeWords(shape: Shape): string[] {
  const { t } = useI18n();
  const f = shapeFacts(shape);
  const words = [t(`sounds.desc.lips.${f.lips}` as MessageKey), t(`sounds.desc.jaw.${f.jaw}` as MessageKey), t(`sounds.desc.tongue.${f.tongue}` as MessageKey)];
  if (f.back) words.push(t(`sounds.desc.back.${f.back}` as MessageKey));
  words.push(t(`sounds.desc.air.${f.air}` as MessageKey), t(`sounds.desc.voice.${f.voice}` as MessageKey));
  return words;
}

/** crop: only the lips (thumbnails); the full box keeps room for the widest open mouth. */
export function FrontView({ pose, label, width = 176, crop = false }: { pose: Pose; label?: string; width?: number | string; crop?: boolean }) {
  const g = frontGeometry(pose);
  const clip = useSvgId("mouth-open");
  const teeth = (r: { x: number; y: number; w: number; h: number } | null) =>
    r && (
      <g>
        <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={2.5} fill={C.teeth} stroke={C.line} strokeWidth={0.6} />
        {[0.25, 0.5, 0.75].map((k) => (
          <line key={k} x1={r.x + r.w * k} y1={r.y} x2={r.x + r.w * k} y2={r.y + r.h} stroke={C.line} strokeWidth={0.4} />
        ))}
      </g>
    );
  return (
    <svg viewBox={crop ? "8 6 144 90" : "0 0 160 100"} width={width} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} style={{ display: "block", maxWidth: "100%", height: "auto" }}>
      {g.opening && (
        <>
          <defs>
            <clipPath id={clip}>
              <path d={g.opening} />
            </clipPath>
          </defs>
          <path d={g.opening} fill={C.inside} />
          <g clipPath={`url(#${clip})`}>
            {g.tongue && !g.tongue.overTeeth && <ellipse cx={g.tongue.cx} cy={g.tongue.cy} rx={g.tongue.rx} ry={g.tongue.ry} fill={C.tongue} />}
            {teeth(g.upperTeeth)}
            {teeth(g.lowerTeeth)}
            {g.tongue && g.tongue.overTeeth && <ellipse cx={g.tongue.cx} cy={g.tongue.cy} rx={g.tongue.rx} ry={g.tongue.ry} fill={C.tongue} stroke={C.tongueLine} strokeWidth={0.6} />}
          </g>
        </>
      )}
      <path d={g.lips} fill={C.lips} fillRule="evenodd" stroke={C.lipLine} strokeWidth={0.8} />
      {/* pushed-out lips (u w ʃ): creases around the small hole; slight rounding has none */}
      {g.creases && <path d={g.creases} fill="none" stroke={C.lipLine} strokeWidth={0.9} strokeLinecap="round" opacity={0.35 + 0.55 * g.pucker} />}
      {/* f v: the top teeth rest on the lower lip, so they are drawn over it */}
      {pose.teethOnLip > 0.5 && g.upperTeeth && teeth(g.upperTeeth)}
      {g.seam && <path d={g.seam} fill="none" stroke={C.lipLine} strokeWidth={1.4} strokeLinecap="round" />}
    </svg>
  );
}

export function SideView({ pose, shape, label, width = 260 }: { pose: Pose; shape: Shape; label?: string; width?: number | string }) {
  const g = sideGeometry(pose, shape.air);
  const arrow = useSvgId("mouth-arrow");
  const arrowNose = useSvgId("mouth-arrow-nose");
  const [lx, ly] = g.larynx;
  return (
    <svg viewBox="0 18 200 182" width={width} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} style={{ display: "block", maxWidth: "100%", height: "auto" }}>
      <defs>
        <marker id={arrow} viewBox="0 0 10 10" refX={6} refY={5} markerWidth={5} markerHeight={5} orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 Z" fill={C.air} />
        </marker>
        <marker id={arrowNose} viewBox="0 0 10 10" refX={6} refY={5} markerWidth={5} markerHeight={5} orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 Z" fill={C.nose} />
        </marker>
      </defs>
      <path d={g.head} fill={C.tissue} stroke={C.line} strokeWidth={1} strokeLinejoin="round" />
      <path d={g.jaw} fill={C.tissue} stroke={C.line} strokeWidth={1} strokeLinejoin="round" />
      <path d={g.tongue} fill={C.tongue} stroke={C.tongueLine} strokeWidth={1} />
      <path d={g.lowerTooth} fill={C.teeth} stroke={C.line} strokeWidth={0.8} />
      <path d={g.upper} fill={C.tissue} stroke={C.line} strokeWidth={1} strokeLinejoin="round" />
      <path d={g.upperTooth} fill={C.teeth} stroke={C.line} strokeWidth={0.8} />
      <path d={g.velum} fill="none" stroke={C.line} strokeWidth={8.5} strokeLinecap="round" />
      <path d={g.velum} fill="none" stroke={C.tissue} strokeWidth={6.5} strokeLinecap="round" />
      {g.nose && <path d={g.nose} fill="none" stroke={C.nose} strokeWidth={2} strokeDasharray="5 3" markerEnd={`url(#${arrowNose})`} />}
      {g.air && <path d={g.air} fill="none" stroke={C.air} strokeWidth={2} strokeDasharray={shape.air === "lateral" ? "2 3" : undefined} strokeLinecap="round" markerEnd={`url(#${arrow})`} />}
      {g.noise && <path d={g.noise} fill="none" stroke={C.air} strokeWidth={1.5} strokeLinecap="round" />}
      {g.block && <circle cx={g.block[0]} cy={g.block[1]} r={3.2} fill="none" stroke={C.block} strokeWidth={1.6} />}
      {/* Vocal folds: a buzzing zigzag when the voice is on, two still lines when it is off. */}
      {shape.voiced ? (
        <path d={`M${lx - 12} ${ly} l3 -4 l3 8 l3 -8 l3 8 l3 -8 l3 8 l3 -8 l3 4`} fill="none" stroke={C.voice} strokeWidth={1.8} strokeLinejoin="round" />
      ) : (
        <path d={`M${lx - 12} ${ly} h8 M${lx + 4} ${ly} h8`} fill="none" stroke={C.line} strokeWidth={1.8} strokeLinecap="round" />
      )}
    </svg>
  );
}

function Legend({ shape }: { shape: Shape }) {
  const { t } = useI18n();
  const item = (key: string, sample: React.ReactNode, text: string) => (
    <li key={key} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <svg viewBox="0 0 24 12" width={24} height={12} aria-hidden>
        {sample}
      </svg>
      <span>{text}</span>
    </li>
  );
  const items = [item("air", <path d="M1 6 H19 M15 2 L21 6 L15 10" fill="none" stroke={C.air} strokeWidth={2} />, t("sounds.legend.air"))];
  if (shape.nasal) items.push(item("nose", <path d="M1 6 H19 M15 2 L21 6 L15 10" fill="none" stroke={C.nose} strokeWidth={2} strokeDasharray="4 2" />, t("sounds.legend.nose")));
  if (shape.air === "stop" || shape.air === "nasal") items.push(item("block", <circle cx={12} cy={6} r={4} fill="none" stroke={C.block} strokeWidth={1.6} />, t("sounds.legend.block")));
  items.push(
    shape.voiced
      ? item("voice", <path d="M1 6 l3 -4 l3 8 l3 -8 l3 8 l3 -8 l3 8 l3 -4" fill="none" stroke={C.voice} strokeWidth={1.8} />, t("sounds.legend.voiceOn"))
      : item("voice", <path d="M2 6 h8 M14 6 h8" fill="none" stroke={C.line} strokeWidth={1.8} />, t("sounds.legend.voiceOff")),
  );
  return <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: "6px 16px", fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{items}</ul>;
}

/** One shape: the front and side views with a caption (screen readers get the facts). */
function ShapePair({ shape, pose, caption, inRow = false, decorative = false }: { shape: Shape; pose: Pose; caption?: string; inRow?: boolean; decorative?: boolean }) {
  const { t } = useI18n();
  const facts = useShapeWords(shape).join(", ");
  const label = (view: string) => (decorative ? undefined : t("sounds.diagram", { view, facts }));
  return (
    <figure style={{ margin: 0, display: "flex", flexDirection: "column", gap: 8, alignItems: "center", minWidth: 0, flex: inRow ? "1 1 270px" : undefined }}>
      {caption && <figcaption style={{ fontWeight: 700, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{caption}</figcaption>}
      <div style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "center", flexWrap: "wrap", width: "100%" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, flex: "1 1 100px", maxWidth: 190 }}>
          <FrontView pose={pose} width="100%" label={label(t("sounds.front"))} />
          <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }} aria-hidden>
            {t("sounds.front")}
          </span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, flex: "1 1 160px", maxWidth: 260 }}>
          <SideView pose={pose} shape={shape} width="100%" label={label(t("sounds.side"))} />
          <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }} aria-hidden>
            {t("sounds.side")}
          </span>
        </div>
      </div>
    </figure>
  );
}

const CYCLE_MS = 3200; // hold start, move, hold end, move back
const AUTO_CYCLES = 3;

// The 3D view (with three.js) is its own chunk, loaded by hand when the 3D tab is opened (not with
// the guide text, never on Practice). A chunk that cannot load only shows a message and the 2D
// pictures. Opening the tab again does not help: the bundler keeps the failed load for the rest
// of the page's life, so the message asks the learner to reload the page (sounds.3d.loadFailed).
// loading3d is still cleared on a failure, so a future bundler that does retry would work.
type View3D = ComponentType<Mouth3DProps>;
let loaded3d: View3D | null = null;
let loading3d: Promise<View3D> | null = null;
function load3d(): Promise<View3D> {
  if (loaded3d) return Promise.resolve(loaded3d);
  loading3d ??= import("@/components/mouth-3d").then(
    (m) => (loaded3d = m.default),
    (err) => {
      loading3d = null;
      throw err;
    },
  );
  return loading3d;
}

/** A render error inside the 3D view falls back to the 2D pictures instead of breaking the page. */
class Boundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The 3D tab: loads the 3D view; no WebGL or a failed load shows the 2D pictures with a short note. */
function Mouth3DSlot({ pose, shape, description, reduced, fallback }: { pose: Pose; shape: Shape; description: string; reduced: boolean; fallback: ReactNode }) {
  const { t } = useI18n();
  const [View, setView] = useState<View3D | null>(() => loaded3d);
  const [problem, setProblem] = useState<null | "load" | "webgl">(null);
  useEffect(() => {
    if (View) return;
    let gone = false;
    load3d().then(
      (c) => !gone && setView(() => c),
      () => !gone && setProblem("load"),
    );
    return () => {
      gone = true;
    };
  }, [View]);
  if (problem) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p role="status" style={{ margin: 0, padding: "8px 12px", borderRadius: "var(--ds-radius-md)", background: "var(--ds-warning-bg)", border: "1px solid var(--ds-warning-border)", color: "var(--ds-text)", fontSize: "var(--text-sm)" }}>
          {t(problem === "load" ? "sounds.3d.loadFailed" : "sounds.3d.noWebgl")}
        </p>
        {fallback}
      </div>
    );
  }
  if (!View) {
    return (
      <Loading label={t("sounds.3d.loading")}>
        <Skeleton h="auto" r="var(--ds-radius-lg)" style={{ display: "block", aspectRatio: "4 / 3", maxHeight: 460 }} />
      </Loading>
    );
  }
  return (
    <Boundary onError={() => setProblem("webgl")}>
      <View pose={pose} shape={shape} description={description} reduced={reduced} onUnavailable={() => setProblem("webgl")} />
    </Boundary>
  );
}

type PictureKind = "2d" | "3d";

/** 2D pictures (default) or the 3D model: a two-tab switch (arrow keys move between the tabs). */
function ViewTabs({ kind, onChange, panelId }: { kind: PictureKind; onChange: (k: PictureKind) => void; panelId: string }) {
  const { t } = useI18n();
  const refs = useRef<Record<PictureKind, HTMLButtonElement | null>>({ "2d": null, "3d": null });
  const kinds: PictureKind[] = ["2d", "3d"];
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next: PictureKind = e.key === "Home" ? "2d" : e.key === "End" ? "3d" : kind === "2d" ? "3d" : "2d";
    onChange(next);
    refs.current[next]?.focus();
  }
  const tab = (on: boolean): React.CSSProperties => ({
    border: "none",
    cursor: "pointer",
    fontFamily: "inherit",
    fontWeight: 700,
    fontSize: "var(--text-sm)",
    padding: "8px 16px",
    minHeight: 44,
    borderRadius: 99,
    whiteSpace: "nowrap",
    background: on ? "var(--ds-surface)" : "transparent",
    color: on ? "var(--ds-primary)" : "var(--ds-text-muted)",
    boxShadow: on ? "var(--ds-shadow-xs)" : "none",
  });
  return (
    <div role="tablist" aria-label={t("sounds.view.tabs")} className="ds-tabs" onKeyDown={onKeyDown} style={{ display: "inline-flex", alignSelf: "flex-start", background: "var(--ds-surface-muted)", borderRadius: "var(--ds-radius-full)", padding: 3 }}>
      {kinds.map((k) => (
        <button
          key={k}
          ref={(el) => {
            refs.current[k] = el;
          }}
          type="button"
          role="tab"
          id={`${panelId}-${k}`}
          aria-selected={kind === k}
          aria-controls={panelId}
          tabIndex={kind === k ? 0 : -1}
          onClick={() => onChange(k)}
          style={tab(kind === k)}
        >
          {t(k === "2d" ? "sounds.view.2d" : "sounds.view.3d")}
        </button>
      ))}
    </div>
  );
}

/** Start / end switch for moving sounds when the learner asked for less motion (3D view). */
function ShapeSwitch({ pick, onPick, labels }: { pick: 0 | 1; onPick: (p: 0 | 1) => void; labels: [string, string] }) {
  const { t } = useI18n();
  return <RadioButtons label={t("sounds.3d.showShape")} options={labels.map((label, i) => ({ value: i as 0 | 1, label }))} value={pick} onChange={onPick} />;
}

/**
 * The full picture for a sound. One shape: front + side. Two shapes (diphthongs, glides,
 * affricates): an animation between them with a pause button; with reduced motion the two
 * shapes are shown side by side instead. A second tab shows the same pose as a 3D model.
 */
export function MouthDiagram({ sound }: { sound: MouthSound }) {
  const { t } = useI18n();
  const reduced = useReducedMotion();
  const [a, b] = sound.shapes;
  const [playing, setPlaying] = useState(true);
  const [blend, setBlend] = useState(0);
  const [kind, setKind] = useState<PictureKind>("2d");
  const [pick, setPick] = useState<0 | 1>(0);
  const panelId = "mouth-view-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");

  useEffect(() => {
    if (!b || reduced || !playing) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const cycles = (now - start) / CYCLE_MS;
      if (cycles >= AUTO_CYCLES) {
        setBlend(0);
        setPlaying(false);
        return;
      }
      setBlend(cycleBlend(cycles));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [b, reduced, playing]);

  const startWords = useShapeWords(a).join(", ");
  const endWords = useShapeWords(b ?? a).join(", ");
  const glide = sound.group === "approximant" && !!b;
  const endCaption = glide ? t("sounds.glideEnd") : t("sounds.end");
  const steps: [string, string] = [`1. ${t("sounds.start")}`, `2. ${endCaption}`];

  // The pose both views draw (the 3D model gets exactly the same numbers as the 2D pictures).
  const shown = !b ? a : reduced ? (pick ? b : a) : blend < 0.5 ? a : b;
  const pose = useMemo(() => (!b ? poseOf(a) : reduced ? poseOf(pick ? b : a) : blendPose(poseOf(a), poseOf(b), blend)), [a, b, reduced, pick, blend]);
  const shownWords = shown === a ? startWords : endWords;

  let pictures: ReactNode;
  if (!b) pictures = <ShapePair shape={a} pose={pose} />;
  else if (reduced) {
    pictures = (
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        <ShapePair shape={a} pose={poseOf(a)} caption={steps[0]} inRow />
        <ShapePair shape={b} pose={poseOf(b)} caption={steps[1]} inRow />
      </div>
    );
  } else {
    pictures = (
      <>
        <ShapePair shape={shown} pose={pose} decorative />
        {/* Screen readers get both shapes in words instead of the moving picture. */}
        <p style={VISUALLY_HIDDEN}>{`${steps[0]}: ${startWords}. ${steps[1]}: ${endWords}.`}</p>
      </>
    );
  }

  const three = kind === "3d";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <ViewTabs kind={kind} onChange={setKind} panelId={panelId} />
      {b && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
          <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", flex: "1 1 220px" }}>{t("sounds.moves")}</p>
          {!reduced && (
            <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => setPlaying((p) => !p)}>
              <Icon name={playing ? "pause" : "play"} />
              <span>{playing ? t("sounds.pause") : t("sounds.play")}</span>
            </button>
          )}
          {reduced && three && <ShapeSwitch pick={pick} onPick={setPick} labels={steps} />}
        </div>
      )}
      {b && !reduced && (
        // Which shape is showing: a fixed row (no layout jump), the current step highlighted.
        <ol aria-hidden style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", justifyContent: "center", gap: "4px 16px", fontSize: "var(--text-sm)" }}>
          {steps.map((label, i) => {
            const on = (blend >= 0.5) === (i === 1);
            return (
              <li key={i} style={{ fontWeight: on ? 700 : 500, color: on ? "var(--ds-primary)" : "var(--ds-text-muted)" }}>
                {label}
              </li>
            );
          })}
        </ol>
      )}
      <div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${kind}`}>
        {three ? <Mouth3DSlot pose={pose} shape={shown} description={b && !reduced ? `${steps[0]}: ${startWords}. ${steps[1]}: ${endWords}` : shownWords} reduced={reduced} fallback={pictures} /> : pictures}
      </div>
      <Legend shape={a} />
    </div>
  );
}

/** A small front view (the start shape) for lists of sounds. Decorative: the card has the text. */
export function MouthThumb({ sound, width = 88 }: { sound: MouthSound; width?: number }) {
  return <FrontView pose={poseOf(sound.shapes[0])} width={width} crop />;
}
