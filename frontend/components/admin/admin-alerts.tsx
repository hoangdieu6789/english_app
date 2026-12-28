"use client";

// Admin → Overview, SUB-001 P3 review: open owner alerts at the top (money that needs a human:
// an amount that does not match, money on a closed or already paid order, verified money for
// an orderCode we never issued, one transfer reported for two orders) and payOS trouble (ONE
// line per outage with its count, first/last failure and last error; it closes by itself when
// payOS has answered for 20 minutes without a failure). Nothing is shown when there is none. The owner marks one as handled
// (audited); admins only see them.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { formatVnd } from "@/lib/billing";
import { billingAdminApi, type AdminAlert } from "@/lib/billing-api";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";

export function AdminMoneyAlerts({ canWrite }: { canWrite: boolean }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: queryKeys.adminAlerts(), queryFn: billingAdminApi.alerts });
  const view = queryView(q);
  const resolve = useMutation({
    mutationFn: (id: number) => billingAdminApi.resolveAlert(id),
    onSettled: () => void qc.invalidateQueries({ queryKey: queryKeys.adminAlerts() }),
  });
  if (view.failed) return <ErrorState compact message={t("admin.alerts.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />;
  const items: AdminAlert[] = q.data?.items ?? [];
  if (items.length === 0) return null;
  const total = Math.max(q.data?.total ?? items.length, items.length);
  const when = (iso: string) => new Date(iso).toLocaleString(locale);
  return (
    <section className="ds-card ds-section adm-alerts" aria-labelledby="adm-alerts-title">
      <h2 id="adm-alerts-title" className="ds-section-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Icon name="tip" />
        {t("admin.alerts.title", { n: total })}
      </h2>
      <p className="ds-hint" style={{ margin: 0 }}>
        {t("admin.alerts.hint")}
      </p>
      {total > items.length && (
        <p className="ds-hint" style={{ margin: 0 }}>
          {t("admin.alerts.more", { shown: items.length, n: total })}
        </p>
      )}
      <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 10 }}>
        {items.map((a) => (
          <li key={a.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 12px", fontSize: "var(--text-sm)" }}>
            <span className="adm-chip" data-tone="warning">
              {t(`admin.alerts.kind.${a.kind}` as MessageKey)}
            </span>
            {a.orderCode && <span className="adm-mono">{a.orderCode}</span>}
            {a.email && <span>{a.email}</span>}
            {a.amountVnd != null && <strong>{formatVnd(a.amountVnd, locale)}</strong>}
            {a.reference && <span className="adm-mono">{a.reference}</span>}
            {a.providerOrderCode != null && <span className="adm-mono">#{a.providerOrderCode}</span>}
            {a.kind === "provider_unavailable" ? (
              <>
                <span>{t("admin.alerts.outage", { n: a.count, first: when(a.createdAt), last: when(a.lastSeenAt ?? a.createdAt) })}</span>
                {a.detail?.lastOrderCode && <span>{t("admin.alerts.outageOrder", { code: a.detail.lastOrderCode })}</span>}
                {a.detail?.lastError && <span className="adm-mono" style={{ overflowWrap: "anywhere" }}>{a.detail.lastError}</span>}
              </>
            ) : (
              <span style={{ color: "var(--ds-text-muted)" }}>{when(a.createdAt)}</span>
            )}
            {a.kind === "possible_double_payment" && (
              <span>{a.detail?.manualPaymentRef ? t("admin.alerts.double", { ref: a.detail.manualPaymentRef }) : t("admin.alerts.doubleNoRef")}</span>
            )}
            {a.kind === "duplicate_reference" && (
              <span>{a.detail?.recordedForOrderCode ? t("admin.alerts.dupBoth", { other: a.detail.recordedForOrderCode }) : t("admin.alerts.dupCheck")}</span>
            )}
            {canWrite && (
              <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" disabled={resolve.isPending} onClick={() => resolve.mutate(a.id)}>
                <Icon name="done" />
                <span>{t("admin.alerts.resolve")}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {resolve.isError && (
        <p role="alert" style={{ margin: 0, color: "var(--ds-danger)" }}>
          {t("admin.alerts.resolveErr")}
        </p>
      )}
    </section>
  );
}
