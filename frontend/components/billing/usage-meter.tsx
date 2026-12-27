"use client";

// Plan and usage meter (Settings → Plan and usage; SUB-001 P2): the current plan with its end
// date, then one bar per limit ("AI hôm nay: 7/10"). Data: GET /api/me/entitlements.

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { meterRows, meterState, type MetricUsage } from "@/lib/billing";
import { entitlementsQuery } from "@/lib/billing-api";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, Skeleton } from "@/components/skeleton";

function MeterRow({ main, also }: { main: MetricUsage; also: MetricUsage[] }) {
  const { t } = useI18n();
  const s = meterState(main);
  const label = t(`metric.${main.metric}` as MessageKey);
  const period = t(`period.${main.period}` as MessageKey);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: "var(--text-sm)" }}>
        <span style={{ fontWeight: 600 }}>
          {label} <span style={{ color: "var(--ds-text-muted)", fontWeight: 400 }}>· {period}</span>
        </span>
        <span style={{ fontWeight: 700, fontVariantNumeric: "tabular-nums", color: s.tone === "full" ? "var(--ds-danger)" : undefined }}>
          {s.unlimited ? t("billing.unlimited") : t("billing.meter.used", { used: main.used, limit: main.limit })}
        </span>
      </div>
      {!s.unlimited && (
        <div
          className="pay-meter"
          data-tone={s.tone}
          role="meter"
          aria-label={`${label} (${period})`}
          aria-valuemin={0}
          aria-valuemax={main.limit}
          aria-valuenow={Math.min(main.used, main.limit)}
        >
          <span style={{ width: `${s.pct}%` }} />
        </div>
      )}
      {also.map((a) => (
        <span key={a.period} style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
          {t("billing.meter.also", { limit: a.limit, period: t(`period.${a.period}` as MessageKey) })} · {t("billing.meter.used", { used: a.used, limit: a.limit })}
        </span>
      ))}
    </div>
  );
}

export function UsageMeter() {
  const { t, locale } = useI18n();
  const q = useQuery(entitlementsQuery);
  const view = queryView(q);
  const e = q.data;
  if (view.failed) return <ErrorState compact message={t("billing.meter.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />;
  if (!e) {
    return (
      <Loading style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <Skeleton w="50%" h={16} />
        <Skeleton w="100%" h={8} />
        <Skeleton w="100%" h={8} />
      </Loading>
    );
  }
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" }) : "");
  const plan = t(`plan.${e.plan}` as MessageKey);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div style={{ fontSize: "var(--text-sm)" }}>
          <span style={{ fontWeight: 700 }}>{t("billing.meter.plan", { plan })}</span>{" "}
          {e.inGrace && e.graceEndsAt ? (
            <span style={{ color: "var(--ds-warning)" }}>({t("billing.meter.graceUntil", { date: day(e.graceEndsAt) })})</span>
          ) : e.endsAt ? (
            <span style={{ color: "var(--ds-text-muted)" }}>({t("billing.meter.until", { date: day(e.endsAt) })})</span>
          ) : null}
        </div>
        {e.plan !== "premium" || e.inGrace ? (
          <Link href="/upgrade" className="ds-btn ds-btn-sm">
            <Icon name="premium" />
            <span>{t("billing.meter.upgrade")}</span>
          </Link>
        ) : null}
      </div>
      {meterRows(e.usage).map((r) => (
        <MeterRow key={r.main.metric} main={r.main} also={r.also} />
      ))}
      <p className="ds-hint" style={{ margin: 0 }}>
        {t("billing.meter.resets")}
      </p>
    </div>
  );
}
