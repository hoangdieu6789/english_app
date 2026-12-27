"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { useI18n } from "@/lib/i18n";
import { BAND_OPTIONS, saveGoals, type Goals } from "@/lib/review-api";

/**
 * Self-estimated band (used until IELTS attempts give a measured band) and target band.
 * New review words are picked between the two. Used on the welcome, Settings and Review pages.
 */
export function BandGoalForm({
  goals,
  onSaved,
  compact,
  stacked,
  saveLabel,
  note,
}: {
  goals?: Goals;
  onSaved?: (g: Goals) => void;
  compact?: boolean;
  /** Welcome page: one full-width Save under both fields, so it clearly saves both. */
  stacked?: boolean;
  saveLabel?: string;
  /** An extra line under the fields (welcome: "Not sure? ..."). */
  note?: string;
}) {
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const measured = goals && goals.measuredBand > 0 ? goals.measuredBand : 0;
  const [self, setSelf] = useState<string>(goals?.selfBand != null ? String(goals.selfBand) : "");
  const [target, setTarget] = useState<string>(
    goals?.targetBand != null ? String(goals.targetBand) : String(Math.min(9, Math.round(((measured || goals?.currentBand || 5) + 1) * 2) / 2)),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const g = await saveGoals(self ? Number(self) : null, target ? Number(target) : null);
      queryClient.setQueryData(queryKeys.goals(), g);
      queryClient.invalidateQueries({ queryKey: queryKeys.me() });
      onSaved?.(g);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("progress.form.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  const saveButton = (
    <button type="button" className="ds-btn" onClick={save} disabled={saving} style={stacked ? { width: "100%" } : undefined}>
      {saving ? t("common.saving") : (saveLabel ?? t("common.save"))}
    </button>
  );

  const select = (value: string, onChange: (v: string) => void, empty: string, label: string) => (
    <select className="ds-input" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} style={{ minWidth: 120 }}>
      {empty && <option value="">{empty}</option>}
      {BAND_OPTIONS.map((b) => (
        <option key={b} value={String(b)}>
          {b.toFixed(1)}
        </option>
      ))}
    </select>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text-secondary)" }}>
          {t("progress.form.current")} {measured > 0 ? t("progress.form.measured") : t("progress.form.estimated")}
          {measured > 0 ? (
            <span style={{ font: "700 var(--text-lg)/1.3 var(--font-display)", color: "var(--ds-text)", minHeight: "var(--ds-control-h-md)", display: "flex", alignItems: "center" }}>{measured.toFixed(1)}</span>
          ) : (
            select(self, setSelf, t("progress.form.unknown"), t("progress.form.current"))
          )}
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--ds-text-secondary)" }}>
          {t("progress.form.target")}
          {select(target, setTarget, "", t("progress.form.target"))}
        </label>
        {!stacked && saveButton}
      </div>
      {note && <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", lineHeight: 1.5 }}>{note}</p>}
      {!compact && (
        <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", lineHeight: 1.6 }}>
          {t("progress.form.hint")}
        </div>
      )}
      {error && <div role="alert" style={{ fontSize: "var(--text-sm)", color: "var(--ds-danger)" }}>{error}</div>}
      {stacked && saveButton}
    </div>
  );
}
