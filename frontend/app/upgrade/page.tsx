"use client";

// /upgrade (SUB-001 P2): current plan, Free vs Premium limits, prices (149k / 379k / 649k;
// founding 99k / 249k for eligible learners) and the manual bank transfer: choosing a price
// creates an order whose code is the transfer reference; the VietQR Quick Link image carries
// the bank, account, exact amount and reference. With BANK_* not configured on the server the
// page says payment is not available yet.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { formatVnd, heroPrice, METRICS, monthsLabel, openOrder, perDay, planCopyParams, savePct, type BillingPlans, type Order, type PlanLimit } from "@/lib/billing";
import { acceptTerms, billingPlansQuery, createOrder, sendEvent } from "@/lib/billing-api";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";

const WIDTH = 960;

function limitText(t: ReturnType<typeof useI18n>["t"], limits: PlanLimit[], plan: string, metric: string) {
  const rows = limits.filter((l) => l.plan === plan && l.metric === metric);
  if (!rows.length) return "—";
  return rows
    .map((l) => (l.max < 0 ? t("billing.unlimited") : `${l.max} ${t(`period.${l.period}` as MessageKey)}`))
    .join(" · ");
}

function CopyButton({ value, what }: { value: string; what: string }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ds-btn ds-btn-outline ds-btn-sm"
      aria-label={t("upgrade.pay.copy", { what })}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      <Icon name={done ? "check" : "copy"} />
      <span aria-live="polite">{done ? t("upgrade.pay.copied") : t("upgrade.pay.copy", { what: "" }).trim()}</span>
    </button>
  );
}

function PayBox({ order }: { order: Order }) {
  const { t, locale } = useI18n();
  const qr = order.vietqr;
  useEffect(() => {
    sendEvent("checkout_viewed", { priceId: order.priceId });
  }, [order.priceId]);
  if (!qr) return null;
  const amount = formatVnd(qr.amount, locale);
  const rows: { label: string; value: string; copy?: string }[] = [
    { label: t("upgrade.pay.bank"), value: qr.bankName ? `${qr.bankName} (${qr.bankBin})` : qr.bankBin },
    { label: t("upgrade.pay.account"), value: qr.accountNo, copy: qr.accountNo },
    { label: t("upgrade.pay.name"), value: qr.accountName },
    { label: t("upgrade.pay.amount"), value: amount, copy: String(qr.amount) },
    { label: t("upgrade.pay.content"), value: qr.content, copy: qr.content },
  ];
  return (
    <section className="ds-card ds-section" aria-labelledby="pay-title">
      <h2 id="pay-title" className="ds-section-title">
        {t("upgrade.pay.title")}
      </h2>
      <div className="pay-qr">
        {/* eslint-disable-next-line @next/next/no-img-element -- external VietQR image (CSP img-src allows img.vietqr.io) */}
        <img src={qr.imageUrl} width={260} height={300} alt={t("upgrade.pay.qrAlt", { amount, code: qr.content })} />
        <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
          <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{t("upgrade.pay.scan")}</p>
          <dl className="adm-dl">
            {rows.map((r) => (
              <div key={r.label} style={{ display: "contents" }}>
                <dt>{r.label}</dt>
                <dd style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 700 }} className={r.label === t("upgrade.pay.content") ? "adm-mono" : undefined}>
                    {r.value}
                  </span>
                  {r.copy && <CopyButton value={r.copy} what={r.label} />}
                </dd>
              </div>
            ))}
          </dl>
          <p className="ds-hint" style={{ margin: 0 }}>
            {t("upgrade.pay.contentNote")}
          </p>
          <p style={{ margin: 0, fontSize: "var(--text-sm)" }}>
            {t("upgrade.pay.after", { date: new Date(order.expiresAt).toLocaleDateString(locale) })}
          </p>
          <p className="ds-hint" style={{ margin: 0 }}>
            {t("upgrade.pay.refund")}
          </p>
        </div>
      </div>
    </section>
  );
}

function Prices({ data }: { data: BillingPlans }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const open = openOrder(data.orders);
  const [chosen, setChosen] = useState<string | null>(open?.priceId ?? null);
  // Consent before the first payment (SUB-001 P2 review): accounts made before the terms
  // existed tick the box once; the order call accepts the terms first.
  const [consent, setConsent] = useState(false);
  const [consentErr, setConsentErr] = useState(false);
  const consentRef = useRef<HTMLInputElement>(null);
  const consentBoxRef = useRef<HTMLDivElement>(null);
  const needTerms = !data.termsAccepted;
  const order = useMutation({
    mutationFn: async (priceId: string) => {
      if (needTerms) await acceptTerms(data.termsVersion);
      return createOrder(priceId);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.billingPlans() }),
  });
  const hero = heroPrice(data.prices);
  const monthly = data.prices.find((p) => !p.founding && p.months === 1)?.priceVnd ?? 0;
  const shown = (order.data?.order.vietqr ? order.data.order : null) ?? (chosen ? data.orders.find((o) => o.priceId === chosen && o.status === "pending" && !o.expired) : null) ?? null;

  return (
    <>
      <section className="ds-card ds-section" aria-labelledby="prices-title">
        <h2 id="prices-title" className="ds-section-title">
          {t("upgrade.choosePlan")}
        </h2>
        {data.foundingUntil && <p style={{ margin: 0, fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-primary)" }}>{t("upgrade.foundingUntil", { date: new Date(data.foundingUntil).toLocaleDateString(locale) })}</p>}
        {!data.paymentsEnabled && (
          <p role="status" style={{ margin: 0, padding: "10px 14px", borderRadius: "var(--ds-radius-md)", background: "var(--ds-warning-bg)", fontSize: "var(--text-sm)", fontWeight: 600 }}>
            {t("upgrade.notAvailable")}
          </p>
        )}
        <div className="pay-prices">
          {data.prices.map((p) => {
            const save = p.founding ? 0 : savePct(p.priceVnd, p.months, monthly);
            const isHero = p.id === hero;
            return (
              <div key={p.id} className="ds-card pay-price" data-hero={isHero || undefined} data-chosen={chosen === p.id || undefined}>
                {isHero && <span className="adm-chip" data-tone="primary" style={{ alignSelf: "flex-start" }}>{t("upgrade.hero")}</span>}
                {p.founding && <span className="adm-chip" data-tone="success" style={{ alignSelf: "flex-start" }}>{t("upgrade.founding")}</span>}
                <div style={{ font: "700 var(--text-lg)/1.3 var(--font-display)" }}>{monthsLabel(t, p.months)}</div>
                <div style={{ font: "800 var(--text-2xl)/1.2 var(--font-display)" }}>{formatVnd(p.priceVnd, locale)}</div>
                <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>
                  {p.months > 1 ? t("upgrade.perMonth", { price: formatVnd(Math.round(p.priceVnd / p.months / 1000) * 1000, locale) }) : null}
                  {p.months > 1 ? " · " : ""}
                  {t("upgrade.perDay", { price: formatVnd(perDay(p.priceVnd, p.months), locale) })}
                </div>
                {save > 0 && <div style={{ fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--ds-success)" }}>{t("upgrade.save", { pct: save })}</div>}
                <button
                  type="button"
                  className={isHero ? "ds-btn" : "ds-btn ds-btn-outline"}
                  style={{ marginTop: "auto" }}
                  disabled={!data.paymentsEnabled || order.isPending}
                  aria-pressed={chosen === p.id}
                  onClick={() => {
                    if (needTerms && !consent) {
                      setConsentErr(true);
                      // Phones: the box sits below the price cards; bring the whole box (and its
                      // error line) to the middle, clear of the bottom tab bar, then focus.
                      consentBoxRef.current?.scrollIntoView({ block: "center" });
                      consentRef.current?.focus({ preventScroll: true });
                      return;
                    }
                    setChosen(p.id);
                    sendEvent("upgrade_clicked", { from: "upgrade_page", priceId: p.id });
                    order.mutate(p.id);
                  }}
                >
                  {chosen === p.id && order.isPending ? t("upgrade.creating") : chosen === p.id && shown ? t("upgrade.chosen") : t("upgrade.choose", { label: monthsLabel(t, p.months) })}
                </button>
              </div>
            );
          })}
        </div>
        {needTerms && data.paymentsEnabled && (
          <div className="pay-consent" ref={consentBoxRef}>
            <label className="auth-check">
              <input
                ref={consentRef}
                type="checkbox"
                checked={consent}
                aria-invalid={consentErr && !consent ? true : undefined}
                aria-describedby="pay-consent-links pay-consent-err"
                onChange={(e) => {
                  setConsent(e.target.checked);
                  setConsentErr(false);
                }}
              />
              <span>{t("upgrade.consent")}</span>
            </label>
            <span id="pay-consent-links" className="auth-check-links">
              <span>{t("auth.consent.read")}</span>{" "}
              <Link href="/terms" target="_blank" rel="noopener" className="auth-check-link">
                {t("auth.consent.terms")}
                <span className="ds-sr-only"> {t("auth.consent.newTab")}</span>
              </Link>
              <span aria-hidden> · </span>
              <Link href="/privacy" target="_blank" rel="noopener" className="auth-check-link">
                {t("auth.consent.privacy")}
                <span className="ds-sr-only"> {t("auth.consent.newTab")}</span>
              </Link>
            </span>
            <span id="pay-consent-err" role={consentErr && !consent ? "alert" : undefined} style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>
              {consentErr && !consent ? t("upgrade.consentNeeded") : ""}
            </span>
          </div>
        )}
        {order.isError && (
          <p role="alert" style={{ margin: 0, color: "var(--ds-danger)", fontSize: "var(--text-sm)" }}>
            {order.error.message || t("upgrade.orderErr")}
          </p>
        )}
      </section>
      {shown && <PayBox order={shown} />}
    </>
  );
}

export default function UpgradePage() {
  const { t, locale } = useI18n();
  const q = useQuery(billingPlansQuery);
  const view = queryView(q);
  const d = q.data;
  const e = d?.entitlements;
  const plan = e ? t(`plan.${e.plan}` as MessageKey) : "";

  return (
    <AppShell width={WIDTH}>
      <div className="fade" style={{ maxWidth: WIDTH, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        <p style={{ margin: 0, fontSize: "var(--text-base)", color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>{t("upgrade.lead")}</p>
        {view.failed ? (
          <ErrorState message={t("upgrade.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />
        ) : !d || !e ? (
          <Loading>
            <div className="pay-prices">
              {[0, 1, 2].map((i) => (
                <SkeletonCard key={i} lines={3} height={220} />
              ))}
            </div>
          </Loading>
        ) : (
          <>
            <div className="ds-card pay-card" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontWeight: 700 }}>
                {e.endsAt ? t("upgrade.currentUntil", { plan, date: new Date(e.inGrace && e.graceEndsAt ? e.graceEndsAt : e.endsAt).toLocaleDateString(locale) }) : t("upgrade.current", { plan })}
              </div>
              {e.plan === "trial" && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)" }}>{t("upgrade.trialNote", planCopyParams(d.limits))}</div>}
            </div>
            <Prices data={d} />
            <section className="ds-card ds-section" aria-labelledby="compare-title">
              <h2 id="compare-title" className="ds-section-title">
                {t("upgrade.compare")}
              </h2>
              <div style={{ overflowX: "auto" }}>
                <table className="pay-compare">
                  <thead>
                    <tr>
                      <th scope="col">{t("upgrade.feature")}</th>
                      <th scope="col">{t("plan.free")}</th>
                      <th scope="col">{t("plan.premium")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {METRICS.map((m) => (
                      <tr key={m}>
                        <th scope="row" style={{ fontWeight: 600 }}>
                          {t(`metric.${m}` as MessageKey)}
                        </th>
                        <td>{limitText(t, d.limits, "free", m)}</td>
                        <td>{limitText(t, d.limits, "premium", m)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="ds-hint" style={{ margin: 0 }}>
                {t("upgrade.unlimitedNote")}
              </p>
            </section>
            {d.orders.length > 0 && (
              <section className="ds-card ds-section" aria-labelledby="orders-title">
                <h2 id="orders-title" className="ds-section-title">
                  {t("upgrade.orders")}
                </h2>
                <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }}>
                  {d.orders.map((o) => (
                    <li key={o.id} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", fontSize: "var(--text-sm)" }}>
                      <span className="adm-mono">{o.code}</span>
                      <span>{monthsLabel(t, o.months)}</span>
                      <span style={{ fontWeight: 700 }}>{formatVnd(o.amountVnd, locale)}</span>
                      <span className="adm-chip" data-tone={o.status === "paid" ? "success" : o.status === "pending" && !o.expired ? "warning" : undefined}>
                        {t(`upgrade.status.${o.expired ? "expired" : o.status}` as MessageKey)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <p className="ds-hint" style={{ margin: 0 }}>
              {t("upgrade.claim")}
            </p>
          </>
        )}
      </div>
    </AppShell>
  );
}
