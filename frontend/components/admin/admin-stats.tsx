"use client";

import { useQuery } from "@tanstack/react-query";
import { adminStatsQuery } from "@/lib/admin-api";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import { ErrorState } from "@/components/error-state";
import { IconTile, type IconName, type IconTone } from "@/components/icon";
import { Loading, SkeletonCard } from "@/components/skeleton";

// The overview tiles on top of /admin (counts from the existing tables).
export function AdminStats() {
  const { t } = useI18n();
  const q = useQuery(adminStatsQuery);
  const view = queryView(q);
  const s = q.data;
  if (view.failed) {
    return (
      <section className="ds-card" aria-labelledby="adm-stats-title">
        <h2 id="adm-stats-title" className="ds-sr-only">
          {t("admin.stats.title")}
        </h2>
        <ErrorState compact message={t("admin.stats.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />
      </section>
    );
  }
  if (!s) {
    return (
      <Loading>
        <div className="ds-stat-grid">
          {[0, 1, 2, 3].map((i) => (
            <SkeletonCard key={i} lines={2} height={130} />
          ))}
        </div>
      </Loading>
    );
  }
  const tiles: { icon: IconName; tone: IconTone; label: string; value: number; note: string }[] = [
    { icon: "users", tone: "primary", label: t("admin.stats.users"), value: s.usersTotal, note: t("admin.stats.usersNote", { admins: s.admins, disabled: s.disabled }) },
    { icon: "user", tone: "success", label: t("admin.stats.active"), value: s.active7d, note: t("admin.stats.activeNote", { n: s.new7d }) },
    { icon: "practice", tone: "info", label: t("admin.stats.attempts"), value: s.attemptsToday, note: t("admin.stats.attemptsNote", { n: s.attempts7d }) },
    { icon: "headphones", tone: "warning", label: t("admin.stats.lessons"), value: s.lessons7d, note: t("admin.stats.lessonsNote") },
  ];
  return (
    <section aria-labelledby="adm-stats-title">
      <h2 id="adm-stats-title" className="ds-sr-only">
        {t("admin.stats.title")}
      </h2>
      <div className="ds-stat-grid">
        {tiles.map((x) => (
          <div key={x.label} className="ds-card">
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <IconTile name={x.icon} tone={x.tone} />
              <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{x.label}</span>
            </div>
            <div style={{ font: "700 var(--text-3xl)/1.3 var(--font-display)", marginTop: 6 }}>{x.value}</div>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", marginTop: 2 }}>{x.note}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
