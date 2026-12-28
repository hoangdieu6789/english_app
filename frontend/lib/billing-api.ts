// Plans, entitlements, orders and the admin billing screens (SUB-001 P2): the calls to
// backend/internal/handler/billing_handler.go. Types in lib/billing.ts (pure, tested).
import { postJSON, request } from "./http";
import { queryKeys } from "./query-keys";
import type { BillingPlans, Entitlements, LearnerOrder, Metric, Order, Period, PlanLimit, Price } from "./billing";

export const entitlementsQuery = {
  queryKey: queryKeys.entitlements(),
  queryFn: () => request<Entitlements>("/me/entitlements"),
  staleTime: 60_000,
} as const;

export const billingPlansQuery = {
  queryKey: queryKeys.billingPlans(),
  queryFn: () => request<BillingPlans>("/billing/plans"),
} as const;

/** POST /api/billing/orders. HTTP 202 {pending: true}: another request is making the payOS
 * link of this order; the order page polls until it is there. */
export function createOrder(priceId: string) {
  return postJSON<{ order: Order; created: boolean; pending?: boolean }>("/billing/orders", { priceId });
}

/** GET /api/billing/orders/:id: the order page polls it (the API asks payOS while it is open). */
export function orderQuery(id: string) {
  return {
    queryKey: queryKeys.billingOrder(id),
    queryFn: () => request<LearnerOrder>(`/billing/orders/${encodeURIComponent(id)}`),
  } as const;
}

/** POST /api/me/accept-terms: the consent needed before the first order. */
export function acceptTerms(version: string) {
  return postJSON<{ termsVersion: string }>("/me/accept-terms", { version });
}

export type AppEvent = "paywall_shown" | "upgrade_clicked" | "renew_banner_clicked" | "checkout_viewed";

/** A product event (funnel). Fire and forget: a failure never bothers the learner. */
export function sendEvent(name: AppEvent, props: Record<string, string | number | boolean> = {}) {
  postJSON("/events", { name, props }).catch(() => undefined);
}

// ---------- admin ----------

export type Rate = { count: number; base: number; rate: number | null };
export type CostlyUser = { userId: string; email: string; calls: number; costVnd: number };

export type AdminOverview = {
  signups30d: number;
  signups7d: number;
  activation: Rate;
  d1: Rate;
  d7: Rate;
  d30: Rate;
  active7d: number;
  active30d: number;
  trialToPaid: Rate;
  renewal: Rate;
  revenue30dVnd: number;
  payers30d: number;
  premiumNow: number;
  trialNow: number;
  paywallUsers7d: number;
  paywallShown30d: number;
  upgradeClicked30d: number;
  ordersCreated30d: number;
  ordersPaid30d: number;
  ordersPending: number;
  aiCost30dVnd: number;
  costPerActiveVnd: number;
  costAlerts: CostlyUser[];
  costAlertVnd: number;
};

export type AdminCatalog = {
  plans: { code: string; nameVi: string; nameEn: string; rank: number; sold: boolean; graceDays: number; active: boolean }[];
  prices: Price[];
  limits: PlanLimit[];
};

export type UsageReport = {
  from: string;
  days: { day: string; metric: Metric; calls: number; covered: number; costVnd: number }[];
  totals: Record<string, number>;
  totalVnd: number;
  top: CostlyUser[];
  costs: { speechPerSecond: number; ttsPerChar: number; llmFeedback: number; llmGrading: number; llmLesson: number };
};

export type AdminOrder = Order & {
  userId: string;
  email: string;
  providerOrderCode: number | null;
  providerStatus: string | null;
  providerCheckedAt: string | null;
  providerChecks: number;
  providerError: string | null;
  closedAt: string | null;
};
export type AdminOrderList = { items: AdminOrder[]; total: number; page: number; pageSize: number };

export type PaymentTxn = {
  reference: string;
  amountVnd: number;
  transactionAt: string | null;
  counterAccountName: string | null;
  counterAccountLast4: string | null;
  counterBank: string | null;
  source: "poll" | "webhook" | "check";
  createdAt: string;
};
export type WebhookEvent = {
  id: number;
  reference: string | null;
  amountVnd: number | null;
  signatureOk: boolean;
  outcome: string | null;
  error: string | null;
  receivedAt: string;
  processedAt: string | null;
  payload: unknown;
};
/** Every payOS orderCode issued for an order (replaced ones after a stale or failed link attempt). */
export type OrderCode = { code: number; createdAt: string; replacedAt: string | null; checkedAt: string | null; lastStatus: string | null };
export type AdminOrderDetail = { order: AdminOrder; transactions: PaymentTxn[]; webhooks: WebhookEvent[]; payosEnabled: boolean; codes?: OrderCode[] };
/** An open owner alert: money that needs a human (amount mismatch, money on a closed or paid
 * order, a payOS transfer on an order paid by hand under another reference (possible double
 * payment), verified money for an unknown orderCode), or payOS trouble. provider_unavailable is
 * ONE alert per outage: count = failed status calls, createdAt/lastSeenAt = first/last failure,
 * detail.lastError; it closes by itself once payOS has answered with no failure for 20 minutes.
 * order_check_failing: the checks of ONE order keep failing while payOS answers others. */
export type AdminAlert = {
  id: number;
  kind:
    | "mismatch"
    | "late_payment"
    | "possible_double_payment"
    | "unknown_order"
    | "duplicate_reference"
    | "provider_unavailable"
    | "expired_unknown"
    | "answer_refused"
    | "order_check_failing";
  orderId: string | null;
  orderCode: string | null;
  email: string | null;
  providerOrderCode: number | null;
  amountVnd: number | null;
  reference: string | null;
  createdAt: string;
  count: number;
  lastSeenAt: string | null;
  detail?: {
    lastError?: string;
    lastOrderCode?: string;
    recordedForOrderCode?: string;
    paidByHand?: boolean;
    transactionAmountVnd?: number;
    /** possible_double_payment: the reference the owner typed when marking the order paid. */
    manualPaymentRef?: string;
    refMismatch?: boolean;
    /** order_check_failing: failed reconcile runs in a row. */
    failedRuns?: number;
  };
};
/** GET /admin/alerts: the outage alert first (on top of the 200), then alerts about our orders, then
 * unknown-order money (at most 200 besides the outage); total = all open. */
export type AdminAlerts = { items: AdminAlert[]; total: number };
export type CheckNowResult = { order: AdminOrder; checked: boolean; throttled: boolean; providerStatus: string; outcome: string; error: string; amountPaid?: number };

export type Subscription = {
  id: string;
  plan: string;
  source: string;
  campaign: string | null;
  startsAt: string;
  endsAt: string;
  amountVnd: number | null;
  paymentRef: string | null;
  reason: string | null;
  orderId: string | null;
  canceledAt: string | null;
  createdAt: string;
};

export type UserBilling = { entitlements: Entitlements; subscriptions: Subscription[]; orders: Order[]; costMonthVnd: number };

export type LimitEdit = { plan: string; metric: Metric; period: Period; max: number | null };
export type PriceEdit = { id: string; priceVnd: number; active: boolean };

export const billingAdminApi = {
  overview: () => request<AdminOverview>("/admin/overview"),
  plans: () => request<AdminCatalog>("/admin/plans"),
  savePlans: (limits: LimitEdit[], prices: PriceEdit[], reason: string) =>
    request<AdminCatalog>("/admin/plans", { method: "PUT", body: JSON.stringify({ limits, prices, reason }) }),
  usage: (days: number) => request<UsageReport>(`/admin/usage?days=${days}`),
  orders: (f: { status: string; q: string; page: number }) =>
    request<AdminOrderList>(`/admin/orders?${new URLSearchParams({ status: f.status, q: f.q, page: String(f.page) })}`),
  markPaid: (id: string, paymentRef: string, amountVnd: number, reason: string) =>
    postJSON<{ order: Order; alreadyPaid: boolean }>(`/admin/orders/${id}/mark-paid`, { paymentRef, amountVnd, reason }),
  cancelOrder: (id: string, reason: string) => postJSON<Order>(`/admin/orders/${id}/cancel`, { reason }),
  orderDetail: (id: string) => request<AdminOrderDetail>(`/admin/orders/${id}`),
  checkOrder: (id: string) => postJSON<CheckNowResult>(`/admin/orders/${id}/check`, {}),
  alerts: () => request<AdminAlerts>("/admin/alerts"),
  resolveAlert: (id: number) => request<void>(`/admin/alerts/${id}/resolve`, { method: "POST", body: "{}" }),
  userBilling: (id: string) => request<UserBilling>(`/admin/users/${id}/billing`),
  grant: (id: string, body: { plan: string; days: number; reason: string; amountVnd?: number; paymentRef?: string }) =>
    postJSON<Subscription>(`/admin/users/${id}/grant`, body),
  resetUsage: (id: string, metric: Metric) => postJSON<{ cleared: number }>(`/admin/users/${id}/usage/reset`, { metric }),
  revoke: (id: string, subId: string, reason: string) => postJSON<Subscription>(`/admin/users/${id}/subscriptions/${subId}/revoke`, { reason }),
};
