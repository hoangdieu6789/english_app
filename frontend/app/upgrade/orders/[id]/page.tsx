"use client";

// /upgrade/orders/:id (SUB-001 P3): one order of the learner. A pending payOS order shows the
// payOS QR / page and polls GET /api/billing/orders/:id (the API asks payOS, at most every few
// seconds per order) until it is paid, expired or canceled; a manual order shows the VietQR
// transfer. payOS sends the learner back here (returnUrl, cancelUrl ?cancel=1), but the page
// never trusts the URL: only the API state counts. While another request is still making the
// payOS link, the page says so and polls; for a few minutes past the link's expiry it shows
// "checking payment" (a last-second transfer can still arrive); a 4xx stops the polling.

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { PayBox, PayOSBox } from "@/components/billing/pay-box";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { formatVnd, monthsLabel, orderPollInterval, orderView, type OrderView } from "@/lib/billing";
import { orderQuery } from "@/lib/billing-api";
import { queryKeys } from "@/lib/query-keys";
import { httpStatus, isClientError, queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";

const WIDTH = 760;

const CLOSED: Record<Exclude<OrderView, "waiting" | "checking" | "paid">, { tone: string; icon: "close" | "timer" | "tip" | "refresh" }> = {
  expired: { tone: "warning", icon: "timer" },
  canceled: { tone: "muted", icon: "close" },
  mismatch: { tone: "warning", icon: "tip" },
  refunded: { tone: "muted", icon: "refresh" },
};

function OrderContent() {
  const { t, locale } = useI18n();
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const qc = useQueryClient();
  const q = useQuery({
    ...orderQuery(id),
    // Stops on a 4xx (gone / not this learner's order): asking again changes nothing.
    refetchInterval: (s) => orderPollInterval(s.state.data, s.state.error ? httpStatus(s.state.error) : undefined),
    // Keep polling while the learner is in the bank app (the tab is in the background).
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: (query) => !isClientError(query.state.error),
  });
  const view = queryView(q);
  const lo = q.data;
  const state = lo ? orderView(lo.order, lo.pollAfterMs) : null;
  const announced = useRef(false);
  useEffect(() => {
    if (state === "paid" && !announced.current) {
      announced.current = true;
      // The plan changed: the meter, banner and price list must reload.
      void qc.invalidateQueries({ queryKey: queryKeys.entitlements() });
      void qc.invalidateQueries({ queryKey: queryKeys.billingPlans() });
    }
  }, [state, qc]);

  if (view.failed) {
    const notFound = httpStatus(q.error) === 404;
    return <ErrorState message={notFound ? t("order.notFound") : t("order.err")} onRetry={notFound ? undefined : () => void q.refetch()} retrying={view.retrying} />;
  }
  if (!lo || !state) {
    return (
      <Loading>
        <SkeletonCard lines={4} height={320} />
      </Loading>
    );
  }
  const o = lo.order;
  const summary = t("order.summary", {
    plan: t("plan.premium"),
    months: monthsLabel(t, o.months),
    amount: formatVnd(o.amountVnd, locale),
  });

  return (
    <>
      <div
        className="ds-card pay-card"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 10,
        }}
      >
        <h2
          style={{
            margin: 0,
            font: "700 var(--text-lg)/1.3 var(--font-display)",
          }}
        >
          {t("order.title", { code: o.code })}
        </h2>
        <span
          style={{
            fontSize: "var(--text-sm)",
            color: "var(--ds-text-secondary)",
          }}
        >
          {summary}
        </span>
      </div>

      {state === "paid" ? (
        <section className="ds-card ds-section pay-result" data-tone="success" aria-labelledby="order-result" role="status">
          <span className="pay-result-icon" aria-hidden>
            <Icon name="done" />
          </span>
          <h2 id="order-result" className="ds-section-title">
            {t("order.paid.title")}
          </h2>
          <p style={{ margin: 0 }}>
            {lo.premiumUntil
              ? t("order.paid.body", {
                  date: new Date(lo.premiumUntil).toLocaleDateString(locale),
                })
              : t("order.paid.bodyNoDate")}
          </p>
          <Link href="/practice" className="ds-btn" style={{ alignSelf: "flex-start" }}>
            {t("order.paid.cta")}
            <Icon name="next" />
          </Link>
        </section>
      ) : state === "waiting" ? (
        <>
          {search.get("cancel") === "1" && o.provider === "payos" && (
            <p className="pay-banner" role="status">
              <span>{t("order.cancelNote")}</span>
            </p>
          )}
          {o.provider === "payos" && !o.payos ? (
            <section className="ds-card ds-section pay-result" aria-labelledby="order-result" role="status">
              <span className="pay-result-icon" aria-hidden>
                <Icon name="refresh" />
              </span>
              <h2 id="order-result" className="ds-section-title">
                {t("order.linkPending.title")}
              </h2>
              <p style={{ margin: 0 }}>{t("order.linkPending.body")}</p>
            </section>
          ) : o.provider === "payos" ? (
            <PayOSBox order={o} checking={q.isFetching} />
          ) : (
            <PayBox order={o} />
          )}
          {o.provider !== "payos" && (
            <p className="ds-hint" style={{ margin: 0 }}>
              {t("order.manualNote")}
            </p>
          )}
        </>
      ) : state === "checking" ? (
        <section className="ds-card ds-section pay-result" aria-labelledby="order-result" role="status">
          <span className="pay-result-icon" aria-hidden>
            <Icon name="timer" />
          </span>
          <h2 id="order-result" className="ds-section-title">
            {t("order.checking.title")}
          </h2>
          <p style={{ margin: 0 }}>{t("order.checking.body")}</p>
        </section>
      ) : (
        <section className="ds-card ds-section pay-result" data-tone={CLOSED[state].tone} aria-labelledby="order-result" role="status">
          <span className="pay-result-icon" aria-hidden>
            <Icon name={CLOSED[state].icon} />
          </span>
          <h2 id="order-result" className="ds-section-title">
            {t(`order.${state}.title` as MessageKey)}
          </h2>
          <p style={{ margin: 0 }}>{t(`order.${state}.body` as MessageKey)}</p>
          {state !== "mismatch" && (
            <Link href="/upgrade" className="ds-btn ds-btn-outline" style={{ alignSelf: "flex-start" }}>
              {t("order.retry")}
            </Link>
          )}
        </section>
      )}
      <Link
        href="/upgrade"
        className="ds-link"
        style={{
          alignSelf: "flex-start",
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          fontSize: "var(--text-sm)",
        }}
      >
        <Icon name="back" />
        {t("order.back")}
      </Link>
    </>
  );
}

export default function OrderPage() {
  return (
    <AppShell width={WIDTH}>
      <div
        className="fade"
        style={{
          maxWidth: WIDTH,
          display: "flex",
          flexDirection: "column",
          gap: "var(--ds-page-gap)",
        }}
      >
        <Suspense
          fallback={
            <Loading>
              <SkeletonCard lines={4} height={320} />
            </Loading>
          }
        >
          <OrderContent />
        </Suspense>
      </div>
    </AppShell>
  );
}
