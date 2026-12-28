"use client";

// Admin → Orders, SUB-001 P3: the payOS state of an order (provider status, last check,
// error), the owner's "check now", and the provider transactions and webhook calls
// (loaded when opened).
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { billingAdminApi, type AdminOrder } from "@/lib/billing-api";
import { formatVnd } from "@/lib/billing";
import { ApiError } from "@/lib/http";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";

function OrderDetails({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const q = useQuery({
    queryKey: queryKeys.adminOrder(id),
    queryFn: () => billingAdminApi.orderDetail(id),
  });
  const view = queryView(q);
  const d = q.data;
  const txns = d?.transactions ?? [];
  const hooks = d?.webhooks ?? [];
  const codes = d?.codes ?? [];
  if (view.failed) return <ErrorState compact message={t("admin.orders.detailErr")} onRetry={() => void q.refetch()} retrying={view.retrying} />;
  if (!d)
    return (
      <Loading>
        <SkeletonRows rows={2} />
      </Loading>
    );
  return (
    <div className="adm-order-detail">
      {codes.length > 1 && (
        <>
          <strong>{t("admin.orders.codes")}</strong>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {codes.map((c) => (
              <li key={c.code}>
                <span className="adm-mono">#{c.code}</span> · {c.replacedAt ? t("admin.orders.codeReplaced") : t("admin.orders.codeCurrent")}
                {c.lastStatus ? ` · ${c.lastStatus}` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
      <strong>{t("admin.orders.txns")}</strong>
      {txns.length === 0 ? (
        <span className="ds-hint">{t("admin.orders.noTxns")}</span>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {txns.map((x) => (
            <li key={x.reference}>
              <span className="adm-mono">{x.reference}</span> · {formatVnd(x.amountVnd, locale)} · {x.transactionAt ?? ""}
              {x.counterAccountName ? ` · ${x.counterAccountName}` : ""}
              {x.counterAccountLast4 ? ` (…${x.counterAccountLast4})` : ""} · {t(`admin.orders.source.${x.source}` as MessageKey)}
            </li>
          ))}
        </ul>
      )}
      <strong>{t("admin.orders.webhooks")}</strong>
      {hooks.length === 0 ? (
        <span className="ds-hint">{t("admin.orders.noWebhooks")}</span>
      ) : (
        <ul
          style={{
            margin: 0,
            paddingLeft: 18,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {hooks.map((w) => (
            <li key={w.id}>
              <span>{new Date(w.receivedAt).toLocaleString(locale)}</span> ·{" "}
              <span className="adm-chip" data-tone={w.signatureOk ? "success" : "danger"}>
                {w.signatureOk ? t("admin.orders.sigOk") : t("admin.orders.sigBad")}
              </span>{" "}
              {w.outcome && <span className="adm-mono">{w.outcome}</span>}
              {w.amountVnd != null && <> · {formatVnd(w.amountVnd, locale)}</>}
              {w.error && <span style={{ color: "var(--ds-danger)" }}> · {w.error}</span>}
              <details>
                <summary className="ds-hint">payload</summary>
                <pre>{JSON.stringify(w.payload, null, 2)}</pre>
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The payOS line of an order card (provider orders only). */
export function OrderProviderInfo({ order, canWrite, when, onChanged }: { order: AdminOrder; canWrite: boolean; when: (iso: string) => string; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const check = useMutation({
    mutationFn: () => billingAdminApi.checkOrder(order.id),
    onSuccess: (r) => {
      setMsg({
        ok: !r.error,
        text: r.error
          ? t("admin.orders.providerError", { error: r.error })
          : r.throttled
            ? t("admin.orders.throttled")
            : r.outcome === "paid"
              ? t("admin.orders.checkedPaid")
              : order.status === "mismatch"
                ? t("admin.orders.checkedMismatch", { status: r.providerStatus || "—", amount: formatVnd(r.amountPaid ?? 0, locale) })
                : t("admin.orders.checked", { status: r.providerStatus || "—" }),
      });
      onChanged();
    },
    onError: (e) =>
      setMsg({
        ok: false,
        text: e instanceof ApiError ? e.message : t("admin.billing.err"),
      }),
  });
  if (order.provider !== "payos") return null;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        fontSize: "var(--text-sm)",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          alignItems: "center",
        }}
      >
        {order.providerStatus && <span className="adm-mono">{t("admin.orders.providerStatus", { status: order.providerStatus })}</span>}
        <span style={{ color: "var(--ds-text-muted)" }}>
          {order.providerCheckedAt
            ? t("admin.orders.lastCheck", {
                when: when(order.providerCheckedAt),
                n: order.providerChecks,
              })
            : t("admin.orders.neverChecked")}
        </span>
        {order.providerOrderCode != null && (
          <span className="adm-mono" style={{ color: "var(--ds-text-muted)" }}>
            #{order.providerOrderCode}
          </span>
        )}
      </div>
      {order.providerError && order.status === "pending" && <span style={{ color: "var(--ds-danger)" }}>{t("admin.orders.providerError", { error: order.providerError })}</span>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {canWrite && (order.status === "pending" || order.status === "mismatch") && (
          <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" disabled={check.isPending} onClick={() => check.mutate()}>
            <Icon name="refresh" />
            <span>{t("admin.orders.checkNow")}</span>
          </button>
        )}
        <button type="button" className="ds-btn ds-btn-text ds-btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? "chevronUp" : "chevronDown"} />
          <span>{t("admin.orders.details")}</span>
        </button>
      </div>
      {msg && (
        <p
          role={msg.ok ? "status" : "alert"}
          style={{
            margin: 0,
            color: msg.ok ? "var(--ds-success)" : "var(--ds-danger)",
          }}
        >
          {msg.text}
        </p>
      )}
      {open && <OrderDetails id={order.id} />}
    </div>
  );
}
