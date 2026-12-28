"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { AdminMoneyAlerts } from "@/components/admin/admin-alerts";
import { AdminAudit } from "@/components/admin/admin-audit";
import { AdminClasses } from "@/components/admin/admin-classes";
import { AdminSeats } from "@/components/homework/seats";
import { AdminInvites } from "@/components/admin/admin-invites";
import { AdminStats } from "@/components/admin/admin-stats";
import { AdminUsers } from "@/components/admin/admin-users";
import { AdminOrders, AdminOverviewKpis, AdminPlans, AdminUsage } from "@/components/admin/admin-billing";
import { NotAllowed } from "@/components/admin/admin-ui";
import { meQuery } from "@/lib/auth-api";
import { useI18n } from "@/lib/i18n";
import { canSetRoles, isStaff } from "@/lib/roles";
import { useTabs } from "@/lib/use-tabs";

const TABS = ["overview", "users", "orders", "plans", "usage", "invites", "classes", "seats", "audit"] as const;
type Tab = (typeof TABS)[number];

// The admin console (SUB-001 P1): overview, users, invites and the audit log. Only owners and
// admins see it (the account menu link and this page); the API checks the role on every
// request, so this is not the security boundary.
export default function AdminPage() {
  const { t } = useI18n();
  const me = useQuery(meQuery);
  const [tab, setTab] = useState<Tab>("overview");
  const tabs = useTabs({ tabs: TABS, selected: tab, onSelect: setTab, label: t("admin.tabs") });
  const role = me.data?.role;

  return (
    <AppShell>
      {me.data && !isStaff(role) ? (
        <NotAllowed />
      ) : (
        <div className="fade" style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
          <AdminStats />
          <div style={{ display: "flex", minWidth: 0, overflowX: "auto" }}>
            <div {...tabs.listProps} className="ds-tabs" style={{ display: "inline-flex", background: "var(--ds-surface-muted)", borderRadius: "var(--ds-radius-full)", padding: 3 }}>
              {TABS.map((id) => (
                <button
                  key={id}
                  {...tabs.tabProps(id)}
                  onClick={() => setTab(id)}
                  style={{
                    border: "none",
                    cursor: "pointer",
                    fontFamily: "inherit",
                    fontWeight: 600,
                    fontSize: "var(--text-sm)",
                    padding: "8px 14px",
                    minHeight: 44,
                    borderRadius: 99,
                    whiteSpace: "nowrap",
                    background: tab === id ? "var(--ds-surface)" : "transparent",
                    color: tab === id ? "var(--ds-primary)" : "var(--ds-text-muted)",
                    boxShadow: tab === id ? "var(--ds-shadow-xs)" : "none",
                  }}
                >
                  {t(`admin.tab.${id}`)}
                </button>
              ))}
            </div>
          </div>
          <div {...tabs.panelProps} style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
            {tab === "overview" && (
              <>
                <AdminMoneyAlerts canWrite={canSetRoles(role)} />
                <AdminOverviewKpis />
              </>
            )}
            {tab === "users" && <AdminUsers />}
            {tab === "orders" && <AdminOrders canWrite={canSetRoles(role)} />}
            {tab === "plans" && <AdminPlans canWrite={canSetRoles(role)} />}
            {tab === "usage" && <AdminUsage />}
            {tab === "invites" && <AdminInvites myRole={role} />}
            {tab === "classes" && <AdminClasses />}
            {tab === "seats" && <AdminSeats canWrite={canSetRoles(role)} />}
            {tab === "audit" && <AdminAudit title={t("admin.audit.title")} />}
          </div>
        </div>
      )}
    </AppShell>
  );
}
