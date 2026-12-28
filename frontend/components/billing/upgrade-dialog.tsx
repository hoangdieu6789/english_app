"use client";

// The paywall (SUB-001 P2). lib/http.ts fires QUOTA_EVENT for every 429 quota_exceeded; this
// dialog (mounted once in the app shell) shows what ran out, when it comes back and the
// upgrade link. A native <dialog> with showModal(): focus stays inside, Escape closes it, the
// page behind is inert. Not shown for new TTS clips (the browser voice takes over by itself).

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { QUOTA_EVENT } from "@/lib/http";
import { isQuotaBody, opensPaywall, paywallNoteKind, planCopyParams, type QuotaBody } from "@/lib/billing";
import { billingPlansQuery, sendEvent } from "@/lib/billing-api";
import { queryKeys } from "@/lib/query-keys";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";
import { Icon } from "@/components/icon";

export function UpgradeDialog() {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const ref = useRef<HTMLDialogElement>(null);
  const [quota, setQuota] = useState<QuotaBody | null>(null);
  // The numbers in the copy come from the live plan limits (loaded when the dialog opens).
  const plans = useQuery({ ...billingPlansQuery, enabled: quota != null });

  useEffect(() => {
    const onQuota = (e: Event) => {
      const body = (e as CustomEvent).detail;
      if (!isQuotaBody(body)) return;
      void qc.invalidateQueries({ queryKey: queryKeys.entitlements() });
      if (!opensPaywall(body)) return;
      setQuota(body);
      sendEvent("paywall_shown", { metric: body.metric, plan: body.plan });
    };
    window.addEventListener(QUOTA_EVENT, onQuota);
    return () => window.removeEventListener(QUOTA_EVENT, onQuota);
  }, [qc]);

  useEffect(() => {
    const d = ref.current;
    if (quota && d && !d.open) d.showModal();
  }, [quota]);

  const close = () => {
    ref.current?.close();
    setQuota(null);
  };
  const note = quota ? paywallNoteKind(quota) : null;
  const when = quota?.resetsAt
    ? new Date(quota.resetsAt).toLocaleString(locale, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : null;

  return (
    <dialog ref={ref} className="pay-dialog" aria-labelledby="paywall-title" onClose={() => setQuota(null)}>
      {quota && (
        <div style={{ padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Icon name="premium" size="lg" style={{ color: "var(--ds-primary)" }} />
            <h2 id="paywall-title" style={{ margin: 0, font: "700 var(--text-lg)/1.3 var(--font-display)" }}>
              {t(note === "cap" ? "paywall.titleCap" : quota.plan === "trial" && quota.period === "total" ? "paywall.titleTrial" : "paywall.title")}
            </h2>
          </div>
          <p style={{ margin: 0, fontSize: "var(--text-base)", lineHeight: 1.6 }}>{quota.message}</p>
          <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.6 }}>
            {note === "cap"
              ? t("paywall.capNote", { n: quota.limit })
              : note === "premium"
                ? t("paywall.premiumNote")
                : plans.data
                  ? t("paywall.body", planCopyParams(plans.data.limits))
                  : t("paywall.bodyShort")}
          </p>
          {when && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("paywall.resets", { when })}</p>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "flex-end" }}>
            <button type="button" className="ds-btn ds-btn-outline" onClick={close} autoFocus>
              {t("paywall.later")}
            </button>
            {quota.upgrade && (
              <Link
                href="/upgrade"
                className="ds-btn"
                onClick={() => {
                  sendEvent("upgrade_clicked", { from: "paywall", metric: quota.metric });
                  close();
                }}
              >
                <Icon name="premium" />
                <span>{t("paywall.cta")}</span>
              </Link>
            )}
          </div>
          <span className="ds-sr-only">{t(`metric.${quota.metric}` as MessageKey)}</span>
        </div>
      )}
    </dialog>
  );
}
