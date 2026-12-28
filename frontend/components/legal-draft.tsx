"use client";

// The DRAFT placeholder of /terms and /privacy (SUB-001 P1-b). The sign-up consent box links
// here; the real text must come from David (the owner) before any paid order. Until then the
// page says plainly that it is a draft and the text is coming.

import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { TERMS_VERSION } from "@/lib/terms";
import { BoltMark } from "@/components/brand";

export function LegalDraft({ kind }: { kind: "terms" | "privacy" }) {
  const { t } = useI18n();
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "var(--ds-space-6)" }}>
      <article className="ds-card" style={{ maxWidth: 640, width: "100%", padding: "var(--ds-card-pad)", display: "flex", flexDirection: "column", gap: "var(--ds-space-3)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--ds-space-3)", flexWrap: "wrap" }}>
          <BoltMark size={40} />
          <span className="adm-chip" data-tone="warning">
            {t("auth.legal.draft")}
          </span>
        </div>
        <h1 style={{ margin: 0, font: "700 var(--text-2xl)/1.3 var(--font-display)", color: "var(--ds-text)" }}>
          {t(kind === "terms" ? "auth.legal.terms.title" : "auth.legal.privacy.title")}
        </h1>
        <p style={{ margin: 0, color: "var(--ds-text-secondary)" }}>{t("auth.legal.coming")}</p>
        <p style={{ margin: 0, color: "var(--ds-text-secondary)" }}>{t("auth.legal.contact")}</p>
        <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("auth.legal.version", { version: TERMS_VERSION })}</p>
        <Link href="/register" className="ds-btn ds-btn-outline ds-btn-sm" style={{ alignSelf: "flex-start" }}>
          {t("auth.legal.back")}
        </Link>
      </article>
    </main>
  );
}
