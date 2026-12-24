// This week vs last week (dashboard card). Data from GET /api/progress/week
// (backend/internal/handler/progress_handler.go): this week so far (Monday 00:00 to now) and the
// same span of last week, in the learner's time zone. Pure helpers: npm run test:week.

export type WeekTotals = {
  attempts: number; // recorded answers (shadowing sentences and IELTS answers)
  speakingSeconds: number; // estimate: end of the last word Azure heard, summed
  accuracy: number; // average Azure accuracy 0–100; 0 when no attempt
  band: number; // average IELTS band; 0 when no banded attempt
  banded: number; // IELTS answers with a band
};

export type WeekCompare = {
  tz: string;
  thisStart: string; // this Monday, YYYY-MM-DD
  lastStart: string; // last Monday
  this: WeekTotals;
  last: WeekTotals;
};

export type WeekMetric = "attempts" | "speaking" | "accuracy" | "band";

/** up / down / same: compared with last week; first: nothing to compare with last week; none: nothing this week. */
export type WeekTrend = "up" | "down" | "same" | "first" | "none";

export type WeekRow = {
  metric: WeekMetric;
  value: number | null; // this week; null = no data this week
  last: number | null; // last week; null = no data last week
  delta: number; // value - last, rounded for display (0 when not comparable)
  trend: WeekTrend;
};

// Changes smaller than this read as "about the same": Azure scores move a point or two between
// tries, and IELTS bands go in half bands.
const SAME_WITHIN: Record<WeekMetric, number> = { attempts: 0, speaking: 30, accuracy: 2, band: 0.25 };

function round(metric: WeekMetric, n: number): number {
  if (metric === "band") return Math.round(n * 2) / 2;
  if (metric === "speaking") return Math.round(n / 60); // whole minutes
  return Math.round(n);
}

function row(metric: WeekMetric, value: number | null, last: number | null): WeekRow {
  if (value == null) return { metric, value, last, delta: 0, trend: "none" };
  if (last == null) return { metric, value, last, delta: 0, trend: "first" };
  // Compare what the card shows: the averages are shown rounded, so "2 points higher" must match
  // 79 vs 76 (not the raw 78.6 vs 76.4).
  const d = metric === "accuracy" || metric === "band" ? round(metric, value) - round(metric, last) : value - last;
  if (Math.abs(d) <= SAME_WITHIN[metric]) return { metric, value, last, delta: 0, trend: "same" };
  // The shown delta is rounded; never show "up 0".
  const shown = round(metric, Math.abs(d)) || (metric === "band" ? 0.5 : 1);
  return { metric, value, last, delta: d > 0 ? shown : -shown, trend: d > 0 ? "up" : "down" };
}

/** True when there is nothing in either week (new learner or a long break): show the empty state. */
export function weekIsEmpty(w: WeekCompare): boolean {
  return w.this.attempts === 0 && w.last.attempts === 0;
}

/**
 * The card rows, in order. Speaking time is left out when neither week has word timings
 * (0 seconds both weeks); the band row is left out when neither week has an IELTS band.
 */
export function weekRows(w: WeekCompare): WeekRow[] {
  const a = w.this;
  const b = w.last;
  // Attempts are never "no data": 0 is a real count.
  const rows: WeekRow[] = [row("attempts", a.attempts, b.attempts)];
  if (a.speakingSeconds > 0 || b.speakingSeconds > 0) {
    rows.push(row("speaking", a.attempts ? a.speakingSeconds : null, b.attempts ? b.speakingSeconds : null));
  }
  rows.push(row("accuracy", a.attempts ? a.accuracy : null, b.attempts ? b.accuracy : null));
  if (a.banded > 0 || b.banded > 0) {
    rows.push(row("band", a.banded ? a.band : null, b.banded ? b.band : null));
  }
  return rows;
}

/** Message key and params for a row's comparison line (lib/i18n messages "dashboard.week.*"). */
export function trendLabel(r: WeekRow): { key: string; params: Record<string, string | number> } {
  const unit = r.metric === "attempts" ? "count" : r.metric === "speaking" ? "min" : r.metric === "band" ? "band" : "points";
  const n = r.metric === "band" ? Math.abs(r.delta).toFixed(1) : Math.abs(r.delta);
  switch (r.trend) {
    case "up":
      return { key: `dashboard.week.up.${unit}`, params: { n } };
    case "down":
      return { key: `dashboard.week.down.${unit}`, params: { n } };
    case "same":
      return { key: "dashboard.week.same", params: {} };
    case "first":
      return { key: "dashboard.week.first", params: {} };
    default:
      return { key: "dashboard.week.none", params: {} };
  }
}
