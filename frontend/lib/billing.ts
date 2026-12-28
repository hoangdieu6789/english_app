// Plans, limits and payments (SUB-001 P2): the types of /api/me/entitlements and
// /api/billing/*, and the pure logic of the usage meter, the renewal banner and the price
// cards. No imports, so scripts/billing.test.mjs can load it directly.

export type Metric = "speech_scoring" | "ielts_grading" | "mock_tests" | "ai_feedback" | "ai_lessons" | "tts_clips";
export type Period = "day" | "month" | "total";
export type PlanCode = "free" | "trial" | "premium";

export const METRICS: Metric[] = ["speech_scoring", "ielts_grading", "mock_tests", "ai_feedback", "ai_lessons", "tts_clips"];

export type MetricUsage = { metric: Metric; period: Period; limit: number; used: number; resetsAt: string | null };

export type RenewalBanner = { kind: "ends_soon" | "last_day" | "grace" | "trial_ends_soon" | "trial_last_day"; daysLeft: number; endsAt: string };

export type Entitlements = {
  plan: PlanCode;
  startedAt: string | null;
  endsAt: string | null;
  inGrace: boolean;
  graceEndsAt: string | null;
  trialUsed: boolean;
  lastPremiumEndedAt: string | null;
  usage: MetricUsage[];
  banner: RenewalBanner | null;
  now: string;
};

export type Price = { id: string; plan: string; months: number; priceVnd: number; founding: boolean; active: boolean };
export type PlanLimit = { plan: string; metric: Metric; period: Period; max: number };

export type VietQR = { bankBin: string; accountNo: string; accountName: string; bankName: string; amount: number; content: string; imageUrl: string };

/** SUB-001 P3: where to pay a payOS order (the payOS page or the QR of the account payOS gave). */
export type PayOSCheckout = {
  checkoutUrl: string;
  qrCode: string;
  qrImageUrl: string;
  bankBin: string;
  accountNumber: string;
  accountName: string;
  description: string;
  amount: number;
};

export type Order = {
  id: string;
  code: string;
  priceId: string;
  plan: string;
  months: number;
  amountVnd: number;
  status: "pending" | "paid" | "expired" | "canceled" | "refunded" | "mismatch";
  paymentRef: string | null;
  paidAt: string | null;
  expiresAt: string;
  createdAt: string;
  expired: boolean;
  /** "manual" (VietQR transfer matched by hand) or "payos". */
  provider?: "manual" | "payos";
  vietqr?: VietQR;
  payos?: PayOSCheckout;
};

/** GET /api/billing/orders/:id: the order page polls it. linkPending: the payOS link is still
 * being made (by this or another request); the page waits for it. */
export type LearnerOrder = { order: Order; premiumUntil: string | null; pollAfterMs: number; linkPending?: boolean };

export type OrderView = "waiting" | "checking" | "paid" | "expired" | "canceled" | "mismatch" | "refunded";

/** The state the order page shows. A pending order past its time is "expired" for the
 * learner, except a payOS order the server still checks (pollAfterMs > 0: a few minutes past
 * the link's expiry, a transfer made at the last second can still show up): "checking". */
export function orderView(o: Pick<Order, "status" | "expired">, pollAfterMs = 0): OrderView {
  if (o.status === "pending") {
    if (!o.expired) return "waiting";
    return pollAfterMs > 0 ? "checking" : "expired";
  }
  return o.status;
}

/** When the order page asks again (ms; false = stop): the server's hint, kept between 2 and 15 s,
 * while the order is open or still being checked; never for a closed order, and never after a
 * 4xx answer other than 408/429 (the order is gone or not this learner's: asking again changes
 * nothing). */
export function orderPollInterval(lo: Pick<LearnerOrder, "order" | "pollAfterMs"> | undefined, errorStatus?: number): number | false {
  if (errorStatus !== undefined && errorStatus >= 400 && errorStatus < 500 && errorStatus !== 408 && errorStatus !== 429) return false;
  if (!lo) return 3000;
  const v = orderView(lo.order, lo.pollAfterMs);
  if ((v !== "waiting" && v !== "checking") || lo.pollAfterMs <= 0) return false;
  return Math.min(15_000, Math.max(2000, lo.pollAfterMs));
}

/** The order page of an order. */
export function orderPath(id: string): string {
  return `/upgrade/orders/${encodeURIComponent(id)}`;
}

/** Only https links of payOS's own pages are opened (the checkout URL comes from the API). */
export function safeCheckoutUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "pay.payos.vn" || u.hostname.endsWith(".payos.vn")) ? u.toString() : null;
  } catch {
    return null;
  }
}

export type BillingPlans = {
  prices: Price[];
  limits: PlanLimit[];
  paymentsEnabled: boolean;
  /** "payos" (checkout through payOS), "manual" (VietQR transfer) or "" (off). */
  paymentMode?: "payos" | "manual" | "";
  foundingUntil: string | null;
  bank: { bin: string; accountNo: string; accountName: string; bankName: string } | null;
  /** Accepted the terms (needed before the first order); termsVersion is what to accept. */
  termsAccepted: boolean;
  termsVersion: string;
  orders: Order[];
  entitlements?: Entitlements;
};

/** The 429 body of a plan limit (backend middleware.QuotaBody). */
export type QuotaBody = {
  code: "quota_exceeded";
  message: string;
  metric: Metric;
  period: Period;
  limit: number;
  plan: PlanCode;
  resetsAt: string | null;
  upgrade: boolean;
  /** The daily AI limit of every account refused it (not the plan): no plan has more. */
  cap?: boolean;
  /** Class homework (CLS-002): class_pool_empty / class_pool_daily when the learner holds a
   * class seat and the class pool was the cause (no upgrade offer). */
  reason?: string;
};

/** The note under the paywall message: the daily AI limit of every account (whatever the plan),
 * Premium's fair-use limit, or the upgrade pitch. */
export function paywallNoteKind(q: Pick<QuotaBody, "plan" | "upgrade" | "cap">): "cap" | "premium" | "upgrade" {
  if (q.cap) return "cap";
  if (q.plan === "premium" || !q.upgrade) return "premium";
  return "upgrade";
}

export function isQuotaBody(x: unknown): x is QuotaBody {
  const b = x as Partial<QuotaBody> | null;
  return !!b && b.code === "quota_exceeded" && typeof b.metric === "string";
}

/** The paywall dialog opens for every plan limit except new TTS clips: the app then uses the
 * browser voice by itself, so a dialog would interrupt listening for nothing. */
export function opensPaywall(b: QuotaBody): boolean {
  // A homework answer the class pool could not pay: the page says so; no Premium upsell.
  if (b.reason === "class_pool_empty" || b.reason === "class_pool_daily") return false;
  return b.metric !== "tts_clips";
}

export type MeterState = { unlimited: boolean; left: number; pct: number; tone: "ok" | "warn" | "full" };

/** The usage meter of one limit: share used (0..100), units left and a tone (warn from 80%). */
export function meterState(u: Pick<MetricUsage, "limit" | "used">): MeterState {
  if (u.limit < 0) return { unlimited: true, left: Infinity, pct: 0, tone: "ok" };
  if (u.limit === 0) return { unlimited: false, left: 0, pct: 100, tone: "full" };
  const used = Math.max(0, Math.min(u.used, u.limit));
  const pct = Math.round((used / u.limit) * 100);
  return { unlimited: false, left: u.limit - used, pct, tone: used >= u.limit ? "full" : pct >= 80 ? "warn" : "ok" };
}

/** The meter rows to show: one per metric, the shortest period first (the one learners hit);
 * a metric with a day and a month limit shows the day one with the month as a note. */
export function meterRows(usage: MetricUsage[]): { main: MetricUsage; also: MetricUsage[] }[] {
  const order: Record<Period, number> = { day: 0, month: 1, total: 2 };
  const out: { main: MetricUsage; also: MetricUsage[] }[] = [];
  for (const m of METRICS) {
    const rows = usage.filter((u) => u.metric === m).sort((a, b) => order[a.period] - order[b.period]);
    if (rows.length) out.push({ main: rows[0], also: rows.slice(1) });
  }
  return out;
}

/** Message key + params of the renewal banner (null = no banner). */
export function bannerMessage(b: RenewalBanner | null): { key: string; params: Record<string, number> } | null {
  if (!b) return null;
  switch (b.kind) {
    case "ends_soon":
      return { key: "billing.banner.endsSoon", params: { n: b.daysLeft } };
    case "last_day":
      return { key: "billing.banner.lastDay", params: {} };
    case "grace":
      return { key: "billing.banner.grace", params: { n: b.daysLeft } };
    case "trial_ends_soon":
      return { key: "billing.banner.trialEndsSoon", params: { n: b.daysLeft } };
    case "trial_last_day":
      return { key: "billing.banner.trialLastDay", params: {} };
  }
  return null;
}

/** A banner dismissed today (the learner's local date) stays hidden until tomorrow (and comes back on the next milestone). */
export function bannerDismissKey(b: RenewalBanner, today: string): string {
  return `speakup.banner.${b.kind}.${b.daysLeft}.${today}`;
}

/** The learner's local calendar date, YYYY-MM-DD (not UTC: a Vietnamese evening is the next UTC day only after 07:00). */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Paths a running mock test covers (backend MeterOrMock routes). */
const MOCK_COVERED = ["/pronunciation/attempts", "/ielts/followup"];

/** The X-Mock-Test-Id value for a request path, or null (only covered paths carry it). */
export function mockTestHeader(path: string, id: string | null): string | null {
  return id && MOCK_COVERED.includes(path) ? id : null;
}

/** One plan limit (max units) for a metric and period, or null when the plan has none. -1 = unlimited. */
export function limitOf(limits: PlanLimit[], plan: string, metric: Metric, period: Period): number | null {
  return limits.find((l) => l.plan === plan && l.metric === metric && l.period === period)?.max ?? null;
}

/** The numbers in the paywall and trial copy, from the live plan limits (admins can change them). */
export function planCopyParams(limits: PlanLimit[]): Record<string, number | string> {
  const n = (v: number | null) => (v == null ? "?" : v < 0 ? "∞" : v);
  return {
    grading: n(limitOf(limits, "premium", "ielts_grading", "day")),
    speech: n(limitOf(limits, "premium", "speech_scoring", "day")),
    mocks: n(limitOf(limits, "premium", "mock_tests", "month")),
    trialMocks: n(limitOf(limits, "trial", "mock_tests", "total")),
    trialDays: TRIAL_DAYS,
  };
}

/** The reverse trial length (backend service.TrialDays). */
export const TRIAL_DAYS = 7;

/** 149000 → "149.000₫" (vi) / "₫149,000" (en). */
export function formatVnd(n: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
}

/** Price per day, rounded to 100₫ (a month = 30 days): 379000 / 3 months → 4200. */
export function perDay(priceVnd: number, months: number): number {
  return Math.round(priceVnd / (months * 30) / 100) * 100;
}

/** Saving against buying 1-month blocks, in whole percent (0 when none). */
export function savePct(priceVnd: number, months: number, monthlyVnd: number): number {
  if (months <= 1 || monthlyVnd <= 0) return 0;
  return Math.max(0, Math.round((1 - priceVnd / (months * monthlyVnd)) * 100));
}

/** The hero card: the 3-month plan (the business review's exam-sprint plan), the founding one when offered. */
export function heroPrice(prices: Price[]): string | null {
  return prices.find((p) => p.founding && p.months === 3)?.id ?? prices.find((p) => p.months === 3)?.id ?? prices[0]?.id ?? null;
}

/** "1 month" / "3 months" (vi has no plural: "1 tháng" / "3 tháng"). */
export function monthsLabel(t: (key: never, params?: Record<string, string | number>) => string, n: number): string {
  const tt = t as unknown as (key: string, params?: Record<string, string | number>) => string;
  return n === 1 ? tt("upgrade.month1") : tt("upgrade.months", { n });
}

/** Whole days from now to iso (at least 0, rounded up). */
export function daysUntil(iso: string | null, now: Date): number {
  if (!iso) return 0;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now.getTime()) / 86_400_000));
}

/** The order the transfer page shows: the newest open (pending, not expired) one. */
export function openOrder(orders: Order[]): Order | null {
  return orders.find((o) => o.status === "pending" && !o.expired) ?? null;
}
