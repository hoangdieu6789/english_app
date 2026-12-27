"use client";

import { useRouter } from "next/navigation";
import { BandGoalForm } from "@/components/band-goal-form";
import { useI18n } from "@/lib/i18n";

// Asked once after registering: the learner's band estimate and target band (both can be
// changed later in Settings).
export default function WelcomePage() {
  const router = useRouter();
  const { t } = useI18n();
  const done = () => router.replace("/dashboard");
  return (
    <main
      style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "var(--ds-space-6) var(--ds-space-4)", background: "var(--ds-auth-bg)" }}
    >
      <div className="ds-card fade" style={{ width: "100%", maxWidth: 520, padding: "var(--ds-card-pad-lg)", display: "flex", flexDirection: "column", gap: 18 }}>
        <div>
          <h1 style={{ margin: 0, font: "700 var(--text-xl)/1.3 var(--font-display)" }}>{t("auth.welcome.title")}</h1>
          <p style={{ margin: "6px 0 0", fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", lineHeight: 1.6 }}>{t("auth.welcome.intro")}</p>
        </div>
        <BandGoalForm compact stacked saveLabel={t("auth.welcome.save")} note={t("auth.welcome.unsure")} onSaved={done} />
        <button type="button" className="ds-btn ds-btn-text" onClick={done} style={{ alignSelf: "center" }}>
          {t("common.later")}
        </button>
      </div>
    </main>
  );
}
