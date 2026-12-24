"use client";

import { useEffect, useRef, useState } from "react";
import { contourPath, thinContour, type Contour } from "@/lib/pitch";

// Intonation chart: the pitch line of the sample and of the learner on one SVG. Both lines are
// stretched to the same width (voiced part only) and drawn in semitones from each speaker's own
// median pitch (the dashed middle line), so a low and a high voice can be compared.
// `label` is the text summary screen readers get instead of the picture.
export function PitchChart({ sample, mine, label }: { sample: Contour; mine: Contour; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 170;
  const px = 6;
  const py = 12;
  // A point every ~3 px is plenty.
  const s = thinContour(sample.st, Math.round(W / 3));
  const m = thinContour(mine.st, Math.round(W / 3));
  // y axis: symmetric around the median, 6 to 12 semitones each way, fitted to the data.
  let peak = 0;
  for (const v of [...s, ...m]) if (v != null) peak = Math.max(peak, Math.abs(v));
  const lim = Math.min(12, Math.max(6, Math.ceil(peak + 1)));
  const y = (v: number) => py + ((H - 2 * py) * (lim - Math.max(-lim, Math.min(lim, v)))) / (2 * lim);
  const width = W - 2 * px;

  return (
    <div ref={box} style={{ width: "100%", minWidth: 0, overflow: "hidden" }}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} style={{ display: "block" }}>
        <rect x={0.5} y={0.5} width={W - 1} height={H - 1} rx={12} fill="var(--ds-surface-subtle)" stroke="var(--ds-border-subtle)" />
        <line x1={px} x2={W - px} y1={y(0)} y2={y(0)} stroke="var(--ds-border-strong)" strokeWidth={1.5} strokeDasharray="4 6" />
        <path d={contourPath(s, px, width, y)} fill="none" stroke="var(--ds-info)" strokeWidth={3} strokeDasharray="9 6" strokeLinecap="round" strokeLinejoin="round" />
        <path d={contourPath(m, px, width, y)} fill="none" stroke="var(--ds-primary)" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

/** A short line in the chart's style, for the legend. */
export function PitchLegendLine({ dashed, color }: { dashed?: boolean; color: string }) {
  return (
    <svg width={28} height={10} aria-hidden="true" style={{ flex: "none" }}>
      <line x1={2} x2={26} y1={5} y2={5} stroke={color} strokeWidth={3} strokeLinecap="round" strokeDasharray={dashed ? "7 5" : undefined} />
    </svg>
  );
}
