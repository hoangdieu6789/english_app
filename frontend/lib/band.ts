// IELTS band helpers shared by Progress, Dashboard, the rubric panel, the mock test and live
// practice. Kept free of imports so the node tests can load it directly.

// IELTS bands: 7–9 good, 5–6 competent, 1–4 needs work. The same theme tokens as
// SCORE_GREEN / SCORE_AMBER / SCORE_RED in lib/score-color.ts (checked in scripts/band.test.mjs).
export function bandColor(band: number): string {
  if (band >= 7) return "var(--ds-success)";
  if (band >= 5) return "var(--ds-warning)";
  return "var(--ds-danger)";
}

/** A band as IELTS writes it: 6 → "6.0", 6.5 → "6.5". */
export function formatBand(band: number): string {
  return band.toFixed(1);
}

/** An average band rounded to the nearest half band, as IELTS reports it: 6.3 → "6.5", 6.2 → "6.0". */
export function formatHalfBand(band: number): string {
  return formatBand(Math.round(band * 2) / 2);
}
