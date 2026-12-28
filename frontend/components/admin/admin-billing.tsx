"use client";

// Admin billing screens (SUB-001 P2): KPI overview, plans & limits, usage & cost, manual
// orders, and the plan card of the user detail page (grant Premium days, reset a counter).
// Every write is audited by the API; owner-only actions are disabled with a reason for admins
// (the API refuses them anyway).

import Link from "next/link";
import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/http";
import { formatVnd, METRICS, meterRows, meterState, monthsLabel, type Metric, type Period } from "@/lib/billing";
import { billingAdminApi, type AdminCatalog, type LimitEdit, type PriceEdit, type Rate } from "@/lib/billing-api";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonCard, SkeletonRows } from "@/components/skeleton";
import { Pager, useAdminRefresh, useDay, useWhen } from "./admin-ui";
import { OrderProviderInfo } from "./admin-order-payos";

function pct(r: Rate, na: string) {
  return r.rate == null ? na : `${Math.round(r.rate * 100)}%`;
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="ds-card">
      <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{label}</div>
      <div style={{ font: "700 var(--text-2xl)/1.3 var(--font-display)", marginTop: 4, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {note && <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", marginTop: 2 }}>{note}</div>}
    </div>
  );
}

export function AdminOverviewKpis() {
  const { t, locale } = useI18n();
  const q = useQuery({ queryKey: queryKeys.adminOverview(), queryFn: billingAdminApi.overview });
  const view = queryView(q);
  const o = q.data;
  const na = t("admin.kpi.na");
  const vnd = (n: number) => formatVnd(n, locale);
  return (
    <section className="ds-card ds-section" aria-labelledby="adm-kpi-title">
      <h2 id="adm-kpi-title" className="ds-section-title">
        {t("admin.kpi.title")}
      </h2>
      {view.failed && <ErrorState compact message={t("admin.kpi.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {!o && !view.failed && (
        <Loading>
          <div className="ds-stat-grid">
            {[0, 1, 2, 3].map((i) => (
              <SkeletonCard key={i} lines={2} height={110} />
            ))}
          </div>
        </Loading>
      )}
      {o && (
        <>
          <div className="ds-stat-grid">
            <Tile label={t("admin.kpi.signups")} value={String(o.signups30d)} note={t("admin.kpi.signupsNote", { n: o.signups7d })} />
            <Tile label={t("admin.kpi.activation")} value={pct(o.activation, na)} note={t("admin.kpi.base", { count: o.activation.count, base: o.activation.base })} />
            <Tile label={t("admin.kpi.retention")} value={`${pct(o.d1, na)} / ${pct(o.d7, na)} / ${pct(o.d30, na)}`} />
            <Tile label={t("admin.kpi.active")} value={String(o.active30d)} note={t("admin.kpi.activeNote", { n: o.active7d })} />
            <Tile label={t("admin.kpi.revenue")} value={vnd(o.revenue30dVnd)} note={t("admin.kpi.revenueNote", { n: o.payers30d })} />
            <Tile label={t("admin.kpi.trialToPaid")} value={pct(o.trialToPaid, na)} note={t("admin.kpi.base", { count: o.trialToPaid.count, base: o.trialToPaid.base })} />
            <Tile label={t("admin.kpi.renewal")} value={pct(o.renewal, na)} note={t("admin.kpi.base", { count: o.renewal.count, base: o.renewal.base })} />
            <Tile label={t("admin.kpi.plans")} value={`${o.premiumNow} / ${o.trialNow}`} />
            <Tile label={t("admin.kpi.paywall")} value={String(o.paywallUsers7d)} />
            <Tile label={t("admin.kpi.orders")} value={String(o.ordersPending)} />
            <Tile label={t("admin.kpi.cost")} value={vnd(o.aiCost30dVnd)} note={t("admin.kpi.costNote", { n: vnd(o.costPerActiveVnd) })} />
          </div>
          <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>
            <strong>{t("admin.kpi.funnel")}:</strong>{" "}
            {t("admin.kpi.funnelNote", { shown: o.paywallShown30d, clicked: o.upgradeClicked30d, orders: o.ordersCreated30d, paid: o.ordersPaid30d })}
          </p>
          <div>
            <h3 className="ds-sub-title">{t("admin.kpi.alerts", { limit: vnd(o.costAlertVnd) })}</h3>
            {o.costAlerts.length === 0 ? (
              <p className="ds-hint" style={{ margin: 0 }}>
                {t("admin.kpi.noAlerts")}
              </p>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: "var(--text-sm)" }}>
                {o.costAlerts.map((u) => (
                  <li key={u.userId}>
                    <Link className="adm-user-link" href={`/admin/users/${u.userId}`}>
                      {u.email}
                    </Link>{" "}
                    · {vnd(u.costVnd)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

const PERIODS: Period[] = ["day", "month", "total"];

export function AdminPlans({ canWrite }: { canWrite: boolean }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: queryKeys.adminPlans(), queryFn: billingAdminApi.plans });
  const view = queryView(q);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [prices, setPrices] = useState<Record<string, PriceEdit>>({});
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = useMutation({
    mutationFn: (v: { l: LimitEdit[]; p: PriceEdit[] }) => billingAdminApi.savePlans(v.l, v.p, reason),
    onSuccess: (c) => {
      qc.setQueryData(queryKeys.adminPlans(), c);
      setLimits({});
      setPrices({});
      setReason("");
      setMsg({ ok: true, text: t("admin.plans.saved") });
    },
    onError: () => setMsg({ ok: false, text: t("admin.plans.err") }),
  });
  const c: AdminCatalog | undefined = q.data;
  if (view.failed) return <ErrorState message={t("admin.kpi.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />;
  if (!c)
    return (
      <Loading>
        <SkeletonRows rows={6} />
      </Loading>
    );
  const key = (plan: string, metric: string, period: string) => `${plan}/${metric}/${period}`;
  const current = (plan: string, metric: string, period: string) => c.limits.find((l) => l.plan === plan && l.metric === metric && l.period === period)?.max;
  const submit = () => {
    const l: LimitEdit[] = Object.entries(limits).map(([k, v]) => {
      const [plan, metric, period] = k.split("/");
      return { plan, metric: metric as Metric, period: period as Period, max: v.trim() === "" ? null : Number(v) };
    });
    save.mutate({ l, p: Object.values(prices) });
  };
  const dirty = Object.keys(limits).length + Object.keys(prices).length > 0;
  return (
    <section className="ds-card ds-section" aria-labelledby="adm-plans-title">
      <h2 id="adm-plans-title" className="ds-section-title">
        {t("admin.plans.title")}
      </h2>
      <p className="ds-hint" style={{ margin: 0 }}>
        {canWrite ? t("admin.plans.hint") : t("admin.plans.readOnly")}
      </p>
      <div style={{ overflowX: "auto" }}>
        <table className="pay-compare">
          <thead>
            <tr>
              <th scope="col">{t("admin.usage.metric")}</th>
              {c.plans.map((p) => (
                <th key={p.code} scope="col">
                  {t(`plan.${p.code}` as MessageKey)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {METRICS.flatMap((m) =>
              PERIODS.filter((per) => c.plans.some((p) => current(p.code, m, per) !== undefined)).map((per) => (
                <tr key={`${m}-${per}`}>
                  <th scope="row" style={{ fontWeight: 600 }}>
                    {t(`metric.${m}` as MessageKey)} <span style={{ color: "var(--ds-text-muted)", fontWeight: 400 }}>· {t(`period.${per}` as MessageKey)}</span>
                  </th>
                  {c.plans.map((p) => {
                    const k = key(p.code, m, per);
                    const cur = current(p.code, m, per);
                    const label = `${t(`plan.${p.code}` as MessageKey)}: ${t(`metric.${m}` as MessageKey)} ${t(`period.${per}` as MessageKey)}`;
                    return (
                      <td key={p.code}>
                        {canWrite ? (
                          <input
                            className="ds-input adm-limit-input"
                            type="number"
                            min={-1}
                            max={100000}
                            aria-label={label}
                            value={limits[k] ?? (cur === undefined ? "" : String(cur))}
                            placeholder={t("admin.plans.none")}
                            onChange={(e) => setLimits({ ...limits, [k]: e.target.value })}
                          />
                        ) : cur === undefined ? (
                          t("admin.plans.none")
                        ) : cur < 0 ? (
                          t("billing.unlimited")
                        ) : (
                          cur
                        )}
                      </td>
                    );
                  })}
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      <h3 className="ds-sub-title">{t("admin.plans.prices")}</h3>
      <p className="ds-hint" style={{ margin: 0 }}>
        {t("admin.plans.priceHint")}
      </p>
      <div style={{ overflowX: "auto" }}>
        <table className="pay-compare">
          <tbody>
            {c.prices.map((p) => {
              const edit = prices[p.id] ?? { id: p.id, priceVnd: p.priceVnd, active: p.active };
              return (
                <tr key={p.id}>
                  <th scope="row">
                    <span className="adm-mono">{p.id}</span> · {monthsLabel(t, p.months)}
                    {p.founding && <span className="adm-chip" data-tone="success" style={{ marginLeft: 8 }}>{t("upgrade.founding")}</span>}
                  </th>
                  <td>
                    {canWrite ? (
                      <input
                        className="ds-input"
                        style={{ width: 130, textAlign: "right" }}
                        type="number"
                        min={0}
                        step={1000}
                        aria-label={`${p.id} (₫)`}
                        value={edit.priceVnd}
                        onChange={(e) => setPrices({ ...prices, [p.id]: { ...edit, priceVnd: Number(e.target.value) } })}
                      />
                    ) : (
                      formatVnd(p.priceVnd, locale)
                    )}
                  </td>
                  <td>
                    <label style={{ display: "inline-flex", gap: 6, alignItems: "center", minHeight: 44 }}>
                      <input type="checkbox" disabled={!canWrite} checked={edit.active} onChange={(e) => setPrices({ ...prices, [p.id]: { ...edit, active: e.target.checked } })} />
                      {t("admin.plans.active")}
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canWrite && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "end" }}>
          <label className="adm-field" style={{ flex: "1 1 260px" }}>
            <span>{t("admin.plans.reason")}</span>
            <input className="ds-input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="button" className="ds-btn" disabled={!dirty || !reason.trim() || save.isPending} onClick={submit}>
            <Icon name="check" />
            <span>{t("admin.plans.save")}</span>
          </button>
        </div>
      )}
      {msg && (
        <p role={msg.ok ? "status" : "alert"} style={{ margin: 0, fontSize: "var(--text-sm)", color: msg.ok ? "var(--ds-success)" : "var(--ds-danger)" }}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

export function AdminUsage() {
  const { t, locale } = useI18n();
  const [days, setDays] = useState(30);
  const q = useQuery({ queryKey: queryKeys.adminUsage(days), queryFn: () => billingAdminApi.usage(days), placeholderData: keepPreviousData });
  const view = queryView(q);
  const r = q.data;
  const vnd = (n: number) => formatVnd(n, locale);
  const byMetric = METRICS.map((m) => {
    const rows = (r?.days ?? []).filter((d) => d.metric === m);
    return { metric: m, calls: rows.reduce((s, d) => s + d.calls, 0), covered: rows.reduce((s, d) => s + d.covered, 0), cost: r?.totals[m] ?? 0 };
  }).filter((x) => x.calls > 0);
  return (
    <section className="ds-card ds-section" aria-labelledby="adm-usage-title">
      <div className="ds-section-head">
        <h2 id="adm-usage-title" className="ds-section-title">
          {t("admin.usage.title")}
        </h2>
        <label className="adm-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <span>{t("admin.usage.days")}</span>
          <select className="ds-input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[7, 30, 90].map((n) => (
              <option key={n} value={n}>
                {t("admin.usage.daysN", { n })}
              </option>
            ))}
          </select>
        </label>
      </div>
      {view.failed && <ErrorState compact message={t("admin.kpi.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {!r && !view.failed && (
        <Loading>
          <SkeletonRows rows={4} />
        </Loading>
      )}
      {r && (
        <>
          <p style={{ margin: 0, fontWeight: 700 }}>{t("admin.usage.total", { cost: vnd(r.totalVnd) })}</p>
          {byMetric.length === 0 ? (
            <EmptyState compact icon="progress" title={t("admin.usage.empty")} />
          ) : (
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">{t("admin.usage.metric")}</th>
                  <th scope="col" className="adm-num">
                    {t("admin.usage.calls")}
                  </th>
                  <th scope="col" className="adm-num">
                    {t("admin.usage.cost")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {byMetric.map((x) => (
                  <tr key={x.metric}>
                    <td>{t(`metric.${x.metric}` as MessageKey)}</td>
                    <td className="adm-num">
                      {x.calls}
                      {x.covered > 0 && <span style={{ color: "var(--ds-text-muted)" }}> ({x.covered} {t("admin.usage.covered")})</span>}
                    </td>
                    <td className="adm-num">{vnd(x.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h3 className="ds-sub-title">{t("admin.usage.top")}</h3>
          {r.top.length === 0 ? (
            <p className="ds-hint">{t("admin.usage.empty")}</p>
          ) : (
            <ol style={{ margin: 0, paddingLeft: 22, fontSize: "var(--text-sm)" }}>
              {r.top.map((u) => (
                <li key={u.userId}>
                  <Link className="adm-user-link" href={`/admin/users/${u.userId}`}>
                    {u.email}
                  </Link>{" "}
                  · {u.calls} · {vnd(u.costVnd)}
                </li>
              ))}
            </ol>
          )}
          <p className="ds-hint" style={{ margin: 0 }}>
            {t("admin.usage.prices", {
              speech: vnd(r.costs.speechPerSecond),
              grading: vnd(r.costs.llmGrading),
              feedback: vnd(r.costs.llmFeedback),
              lesson: vnd(r.costs.llmLesson),
              tts: vnd(r.costs.ttsPerChar),
            })}
          </p>
        </>
      )}
    </section>
  );
}

const ORDER_STATUSES = ["", "pending", "paid", "expired", "canceled", "refunded", "mismatch"] as const;

export function AdminOrders({ canWrite }: { canWrite: boolean }) {
  const { t, locale } = useI18n();
  const when = useWhen();
  const refresh = useAdminRefresh();
  const [filter, setFilter] = useState({ status: "pending", q: "", page: 1 });
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const q = useQuery({ queryKey: queryKeys.adminOrders(filter), queryFn: () => billingAdminApi.orders(filter), placeholderData: keepPreviousData });
  const view = queryView(q);
  // The owner types the bank reference and the amount received: a different amount is a 409
  // (audited) and the order stays open (SUB-001 P2 review d).
  const paid = useMutation({
    mutationFn: (v: { id: string; ref: string; amount: number }) => billingAdminApi.markPaid(v.id, v.ref, v.amount, ""),
    onSuccess: (r) => {
      setMsg({ ok: true, text: r.alreadyPaid ? t("admin.orders.already") : t("admin.orders.paidOk") });
      void refresh();
    },
    onError: (e) => setMsg({ ok: false, text: e instanceof ApiError ? e.message : t("admin.billing.err") }),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => billingAdminApi.cancelOrder(id, ""),
    onSuccess: () => void refresh(),
    onError: (e) => setMsg({ ok: false, text: e instanceof ApiError ? e.message : t("admin.billing.err") }),
  });
  const d = q.data;
  return (
    <section className="ds-card ds-section" aria-labelledby="adm-orders-title">
      <h2 id="adm-orders-title" className="ds-section-title">
        {t("admin.orders.title")}
      </h2>
      {!canWrite && (
        <p className="ds-hint" style={{ margin: 0 }}>
          {t("admin.orders.ownerOnly")}
        </p>
      )}
      <div className="adm-filters" style={{ gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)" }}>
        <label className="adm-field">
          <span>{t("admin.orders.search")}</span>
          <input className="ds-input" type="search" value={filter.q} maxLength={254} onChange={(e) => setFilter({ ...filter, q: e.target.value, page: 1 })} />
        </label>
        <label className="adm-field">
          <span>{t("admin.orders.status")}</span>
          <select className="ds-input" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value, page: 1 })}>
            {ORDER_STATUSES.map((s) => (
              <option key={s || "all"} value={s}>
                {s ? t(`upgrade.status.${s}` as MessageKey) : t("admin.orders.all")}
              </option>
            ))}
          </select>
        </label>
      </div>
      {msg && (
        <p role={msg.ok ? "status" : "alert"} style={{ margin: 0, fontSize: "var(--text-sm)", color: msg.ok ? "var(--ds-success)" : "var(--ds-danger)" }}>
          {msg.text}
        </p>
      )}
      {view.failed && <ErrorState compact message={t("admin.orders.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {view.loading && (
        <Loading>
          <SkeletonRows rows={4} />
        </Loading>
      )}
      {d && d.items.length === 0 && <EmptyState compact icon="search" title={t("admin.orders.empty")} />}
      {d && d.items.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 12 }}>
          {d.items.map((o) => {
            const amount = formatVnd(o.amountVnd, locale);
            const open = o.status === "pending" && !o.expired;
            const closed = o.status === "canceled" || o.status === "expired" || (o.status === "pending" && o.expired);
            const got = amounts[o.id] ?? "";
            const ref = (refs[o.id] ?? "").trim();
            return (
              <li key={o.id} className="ds-card pay-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                  <span className="adm-mono" style={{ fontWeight: 700 }}>
                    {o.code}
                  </span>
                  <span className="adm-chip" data-tone={o.status === "paid" ? "success" : o.status === "pending" && !o.expired ? "warning" : undefined}>
                    {t(`upgrade.status.${o.expired ? "expired" : o.status}` as MessageKey)}
                  </span>
                  <span style={{ fontWeight: 700 }}>{amount}</span>
                  <span style={{ color: "var(--ds-text-muted)", fontSize: "var(--text-sm)" }}>{monthsLabel(t, o.months)}</span>
                  <span className="adm-chip">{t(`admin.orders.provider.${o.provider ?? "manual"}` as MessageKey)}</span>
                </div>
                <div style={{ fontSize: "var(--text-sm)", display: "flex", flexWrap: "wrap", gap: 10 }}>
                  <Link className="adm-user-link" href={`/admin/users/${o.userId}`}>
                    {o.email}
                  </Link>
                  <span style={{ color: "var(--ds-text-muted)", alignSelf: "center" }}>
                    {t("admin.orders.created")}: {when(o.createdAt)}
                  </span>
                  {o.paymentRef && <span className="adm-mono" style={{ alignSelf: "center" }}>{o.paymentRef}</span>}
                </div>
                <OrderProviderInfo order={o} canWrite={canWrite} when={when} onChanged={() => void refresh()} />
                {canWrite && open && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "end" }}>
                    <label className="adm-field" style={{ flex: "1 1 180px" }}>
                      <span>{t("admin.orders.paymentRef")}</span>
                      <input className="ds-input" value={refs[o.id] ?? ""} maxLength={120} required onChange={(e) => setRefs({ ...refs, [o.id]: e.target.value })} />
                    </label>
                    <label className="adm-field" style={{ flex: "1 1 140px" }}>
                      <span>{t("admin.orders.amountGot")}</span>
                      <input
                        className="ds-input"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1000}
                        value={got}
                        required
                        onChange={(e) => setAmounts({ ...amounts, [o.id]: e.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="ds-btn ds-btn-sm"
                      disabled={paid.isPending || !ref || got === ""}
                      onClick={() => {
                        if (window.confirm(t("admin.orders.confirmPaid", { amount, code: o.code }))) paid.mutate({ id: o.id, ref, amount: Number(got) });
                      }}
                    >
                      <Icon name="check" />
                      <span>{t("admin.orders.markPaid")}</span>
                    </button>
                    <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" disabled={cancel.isPending} onClick={() => cancel.mutate(o.id)}>
                      {t("admin.orders.cancel")}
                    </button>
                  </div>
                )}
                {canWrite && closed && (
                  <p className="ds-hint" style={{ margin: 0 }}>
                    {t("admin.orders.closedHint")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {d && <Pager page={d.page} total={d.total} pageSize={d.pageSize} onPage={(p) => setFilter({ ...filter, page: p })} />}
    </section>
  );
}

/** The plan card of /admin/users/[id]: plan, usage, blocks; grant Premium days; reset a
 * counter. `blocked` = the act rules forbid changing this user (self / same or higher role).
 * `owner`: may record money with a grant and revoke a block (admin.billing.write). */
export function UserBillingCard({ userId, blocked, owner }: { userId: string; blocked: string | null; owner: boolean }) {
  const { t, locale } = useI18n();
  const day = useDay();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: queryKeys.adminUserBilling(userId), queryFn: () => billingAdminApi.userBilling(userId) });
  const view = queryView(q);
  const [days, setDays] = useState("30");
  const [amount, setAmount] = useState("");
  const [ref, setRef] = useState("");
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const done = (text: string) => {
    setMsg({ ok: true, text });
    void qc.invalidateQueries({ queryKey: queryKeys.admin() });
  };
  const fail = (e: unknown) => setMsg({ ok: false, text: e instanceof ApiError ? e.message : t("admin.billing.err") });
  const grant = useMutation({
    mutationFn: () =>
      billingAdminApi.grant(userId, {
        plan: "premium",
        days: Number(days),
        reason,
        amountVnd: owner && amount ? Number(amount) : undefined,
        paymentRef: owner && ref ? ref : undefined,
      }),
    onSuccess: () => {
      setReason("");
      setAmount("");
      setRef("");
      done(t("admin.billing.granted"));
    },
    onError: fail,
  });
  const revoke = useMutation({
    mutationFn: (v: { id: string; reason: string }) => billingAdminApi.revoke(userId, v.id, v.reason),
    onSuccess: () => done(t("admin.billing.revoked")),
    onError: fail,
  });
  const reset = useMutation({ mutationFn: (m: Metric) => billingAdminApi.resetUsage(userId, m), onSuccess: (r) => done(t("admin.billing.resetDone", { n: r.cleared })), onError: fail });
  const b = q.data;
  return (
    <section className="ds-card ds-section" aria-labelledby="adm-billing-title">
      <h2 id="adm-billing-title" className="ds-section-title">
        {t("admin.billing.title")}
      </h2>
      {view.failed && <ErrorState compact message={t("admin.billing.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {!b && !view.failed && (
        <Loading>
          <SkeletonRows rows={3} />
        </Loading>
      )}
      {b && (
        <>
          <p style={{ margin: 0, fontWeight: 700 }}>
            {t("billing.meter.plan", { plan: t(`plan.${b.entitlements.plan}` as MessageKey) })}
            {b.entitlements.endsAt && <span style={{ fontWeight: 400, color: "var(--ds-text-muted)" }}> ({t("billing.meter.until", { date: day(b.entitlements.endsAt) })})</span>}
          </p>
          <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>{t("admin.billing.cost", { cost: formatVnd(b.costMonthVnd, locale) })}</p>
          <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6 }}>
            {meterRows(b.entitlements.usage).map(({ main }) => {
              const s = meterState(main);
              return (
                <li key={main.metric} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, fontSize: "var(--text-sm)" }}>
                  <span style={{ flex: "1 1 180px" }}>
                    {t(`metric.${main.metric}` as MessageKey)} · {t(`period.${main.period}` as MessageKey)}
                  </span>
                  <span style={{ fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{s.unlimited ? t("billing.unlimited") : `${main.used}/${main.limit}`}</span>
                  <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" disabled={!!blocked || reset.isPending || main.used === 0} onClick={() => reset.mutate(main.metric)}>
                    {t("admin.billing.reset")}
                  </button>
                </li>
              );
            })}
          </ul>
          {b.subscriptions.length > 0 && (
            <>
              <h3 className="ds-sub-title">{t("admin.billing.history")}</h3>
              <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 6, fontSize: "var(--text-sm)" }}>
                {b.subscriptions.map((s) => {
                  const live = !s.canceledAt && new Date(s.endsAt).getTime() > Date.now();
                  return (
                    <li key={s.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                      <span style={{ flex: "1 1 220px", textDecoration: s.canceledAt ? "line-through" : undefined }}>
                        {t(`plan.${s.plan}` as MessageKey)} · {t(`admin.billing.source.${s.source}` as MessageKey)}
                        {s.campaign ? ` (${s.campaign})` : ""} · {day(s.startsAt)} → {day(s.endsAt)}
                        {s.amountVnd ? ` · ${formatVnd(s.amountVnd, locale)}` : ""}
                        {s.reason ? ` · ${s.reason}` : ""}
                      </span>
                      {s.canceledAt && <span className="adm-chip">{t("admin.billing.revokedOn", { date: day(s.canceledAt) })}</span>}
                      {owner && live && !blocked && (
                        <button
                          type="button"
                          className="ds-btn ds-btn-outline ds-btn-sm"
                          disabled={revoke.isPending}
                          onClick={() => {
                            const why = window.prompt(t("admin.billing.revokePrompt"))?.trim();
                            if (why) revoke.mutate({ id: s.id, reason: why });
                          }}
                        >
                          {t("admin.billing.revoke")}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <h3 className="ds-sub-title">{t("admin.billing.grant")}</h3>
          {blocked && <p className="ds-hint" style={{ margin: 0 }}>{blocked}</p>}
          <div className="adm-form">
            <label className="adm-field">
              <span>{t("admin.billing.days")}</span>
              <input className="ds-input" type="number" min={1} max={400} value={days} disabled={!!blocked} onChange={(e) => setDays(e.target.value)} />
            </label>
            {owner && (
              <>
                <label className="adm-field">
                  <span>{t("admin.billing.amount")}</span>
                  <input className="ds-input" type="number" min={0} step={1000} value={amount} disabled={!!blocked} onChange={(e) => setAmount(e.target.value)} />
                </label>
                <label className="adm-field">
                  <span>{t("admin.billing.ref")}</span>
                  <input className="ds-input" value={ref} maxLength={120} disabled={!!blocked} onChange={(e) => setRef(e.target.value)} />
                </label>
              </>
            )}
            <label className="adm-field">
              <span>{t("admin.billing.reason")}</span>
              <input className="ds-input" value={reason} maxLength={500} disabled={!!blocked} onChange={(e) => setReason(e.target.value)} />
            </label>
          </div>
          <button
            type="button"
            className="ds-btn"
            style={{ alignSelf: "flex-start" }}
            disabled={!!blocked || !reason.trim() || !(Number(days) >= 1) || grant.isPending}
            onClick={() => grant.mutate()}
          >
            <Icon name="premium" />
            <span>{t("admin.billing.grantDo", { n: Number(days) || 0 })}</span>
          </button>
          {msg && (
            <p role={msg.ok ? "status" : "alert"} style={{ margin: 0, fontSize: "var(--text-sm)", color: msg.ok ? "var(--ds-success)" : "var(--ds-danger)" }}>
              {msg.text}
            </p>
          )}
        </>
      )}
    </section>
  );
}
