"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { meQuery } from "@/lib/auth-api";
import { dailyGoalOf, goalChoices } from "@/lib/daily-goal";
import { useI18n } from "@/lib/i18n";
import { useSessionStore, type SessionUser } from "@/lib/session-store";
import { saveDailyGoal } from "@/lib/settings-api";

/** Settings: recorded answers per day for the dashboard ring (saved on the server). */
export function DailyGoalPicker() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery);
  const setUser = useSessionStore((s) => s.setUser);
  const [saving, setSaving] = useState<number | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; n: number } | null>(null);

  const goal = dailyGoalOf(me.data?.dailyGoal);

  async function choose(n: number) {
    if (n === goal || saving != null) return;
    setSaving(n);
    setStatus(null);
    try {
      const saved = await saveDailyGoal(n);
      const next = queryClient.setQueryData<SessionUser>(meQuery.queryKey, (old) => (old ? { ...old, dailyGoal: saved } : old));
      if (next) setUser(next);
      setStatus({ ok: true, n: saved });
    } catch {
      setStatus({ ok: false, n });
    } finally {
      setSaving(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div
        role="group"
        aria-label={t("settings.dailyGoal.label")}
        className="ds-seg"
        style={{ display: "flex", gap: 4, padding: 4, borderRadius: "var(--ds-radius-lg)", background: "var(--ds-surface-muted)", width: "fit-content", flexWrap: "wrap" }}
      >
        {goalChoices(goal).map((n) => {
          const active = n === (saving ?? goal);
          return (
            <button
              key={n}
              type="button"
              onClick={() => choose(n)}
              aria-pressed={active}
              disabled={!me.data}
              style={{
                minHeight: 44,
                minWidth: 44,
                padding: "0 14px",
                border: "none",
                borderRadius: "var(--ds-radius-md)",
                cursor: me.data ? "pointer" : "default",
                fontFamily: "var(--font-sans)",
                fontSize: "var(--text-sm)",
                fontWeight: 700,
                background: active ? "var(--ds-surface)" : "transparent",
                color: active ? "var(--ds-primary)" : "var(--ds-text-muted)",
                boxShadow: active ? "0 2px 0 var(--ds-border)" : "none",
              }}
            >
              {t("settings.dailyGoal.choice", { n })}
            </button>
          );
        })}
      </div>
      <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", lineHeight: 1.5 }}>{t("settings.dailyGoal.what")}</p>
      <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", lineHeight: 1.5 }}>{t("settings.dailyGoal.streak")}</p>
      <div role="status" aria-live="polite" style={{ fontSize: "var(--text-xs)", minHeight: "1.5em", color: status && !status.ok ? "var(--ds-danger)" : "var(--ds-success)" }}>
        {status ? (status.ok ? t("settings.dailyGoal.saved", { n: status.n }) : t("settings.dailyGoal.failed")) : ""}
      </div>
    </div>
  );
}
