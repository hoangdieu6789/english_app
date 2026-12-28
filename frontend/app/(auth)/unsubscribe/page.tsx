"use client";

// /unsubscribe?u=<user id>&t=<signed token> (SUB-001 P3 review): the link at the bottom of every
// renewal reminder e-mail. Works without signing in. The learner presses the button (a mail
// scanner opening the link changes nothing); POST /api/reminders/unsubscribe checks the token.
import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { AuthError } from "@/components/auth-layout";
import { postJSON } from "@/lib/http";
import { useI18n } from "@/lib/i18n";

function UnsubscribeForm() {
  const { t } = useI18n();
  const params = useSearchParams();
  const u = params.get("u") ?? "";
  const tok = params.get("t") ?? "";
  const [state, setState] = useState<"idle" | "busy" | "done" | "error" | "invalid">(u && tok ? "idle" : "invalid");

  async function submit() {
    setState("busy");
    try {
      await postJSON("/reminders/unsubscribe", { u, t: tok });
      setState("done");
    } catch (err) {
      setState((err as { status?: number }).status === 400 ? "invalid" : "error");
    }
  }

  if (state === "done") {
    return (
      <div role="status" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p style={{ margin: 0 }}>{t("unsubscribe.done")}</p>
        <Link href="/login" className="ds-link">
          {t("unsubscribe.toApp")}
        </Link>
      </div>
    );
  }
  if (state === "invalid") {
    return <AuthError id="unsub-error" error={t("unsubscribe.invalid")} />;
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <p style={{ margin: 0 }}>{t("unsubscribe.body")}</p>
      <AuthError id="unsub-error" error={state === "error" ? t("unsubscribe.error") : null} />
      <button type="button" className="ds-btn ds-btn-lg" style={{ width: "100%" }} disabled={state === "busy"} onClick={() => void submit()}>
        <span>{state === "busy" ? t("common.saving") : t("unsubscribe.submit")}</span>
      </button>
    </div>
  );
}

export default function UnsubscribePage() {
  const { t } = useI18n();
  return (
    <AuthCard title={t("unsubscribe.title")} subtitle={t("unsubscribe.subtitle")}>
      <Suspense fallback={null}>
        <UnsubscribeForm />
      </Suspense>
    </AuthCard>
  );
}
