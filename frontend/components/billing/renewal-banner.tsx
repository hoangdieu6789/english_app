"use client";

// The in-app renewal reminder (SUB-001 P2; business review: T-7, T-3, T-1, T0 and grace).
// E-mail reminders come with P3 (no mail infrastructure yet). "Hide until tomorrow" is kept in
// localStorage per banner kind, day count and day.

import Link from "next/link";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { bannerDismissKey, bannerMessage } from "@/lib/billing";
import { entitlementsQuery, sendEvent } from "@/lib/billing-api";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";
import { Icon } from "@/components/icon";

export function RenewalBanner() {
  const { t } = useI18n();
  const q = useQuery(entitlementsQuery);
  const banner = q.data?.banner ?? null;
  const [hidden, setHidden] = useState(true);
  const today = new Date().toISOString().slice(0, 10);
  const key = banner ? bannerDismissKey(banner, today) : "";

  useEffect(() => {
    if (!key) return;
    try {
      setHidden(localStorage.getItem(key) === "1");
    } catch {
      setHidden(false);
    }
  }, [key]);

  const msg = bannerMessage(banner);
  if (!banner || !msg || hidden) return null;
  return (
    <section className="pay-banner" aria-label={t("billing.banner.label")}>
      <Icon name="premium" />
      <p>{t(msg.key as MessageKey, msg.params)}</p>
      <Link href="/upgrade" className="ds-btn ds-btn-sm" onClick={() => sendEvent("renew_banner_clicked", { kind: banner.kind, daysLeft: banner.daysLeft })}>
        {banner.kind.startsWith("trial") ? t("paywall.cta") : t("billing.banner.renew")}
      </Link>
      <button
        type="button"
        className="ds-btn ds-btn-outline ds-btn-sm"
        onClick={() => {
          try {
            localStorage.setItem(key, "1");
          } catch {
            /* private mode: hide for this page only */
          }
          setHidden(true);
        }}
      >
        {t("billing.banner.dismiss")}
      </button>
    </section>
  );
}
