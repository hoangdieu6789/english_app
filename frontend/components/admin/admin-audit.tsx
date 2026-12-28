"use client";

import Link from "next/link";
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ADMIN_PAGE_SIZE, AUDIT_ACTIONS, adminApi, type AuditEntry, type AuditFilter } from "@/lib/admin-api";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/languages";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { Pager, roleKey, useWhen } from "./admin-ui";

function actionKey(action: string): MessageKey | null {
  return (AUDIT_ACTIONS as readonly string[]).includes(action) ? (`admin.audit.a.${action}` as MessageKey) : null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** One line about what changed, from the row's detail (never raw JSON). */
function useDetail() {
  const { t } = useI18n();
  return (e: AuditEntry): string[] => {
    const d = e.detail ?? {};
    const out: string[] = [];
    if (e.action === "user.role.set" || e.action === "owner.bootstrap") {
      out.push(t("admin.audit.fromTo", { from: t(roleKey(str(d.from))), to: t(roleKey(str(d.to))) }));
    }
    if (e.action.startsWith("invite.")) {
      const email = str(d.email);
      if (e.action !== "invite.redeem") out.push(email ? t("admin.audit.inviteFor", { email }) : t("admin.audit.inviteAnyone"));
      else if (email) out.push(email);
      if (str(d.role)) out.push(t(roleKey(str(d.role))));
    }
    if (str(d.reason)) out.push(t("admin.audit.reason", { reason: str(d.reason) }));
    return out;
  };
}

// The audit log, newest first. targetId: only the rows about one user (the user page).
export function AdminAudit({ targetId, title, headingLevel = 2 }: { targetId?: string; title: string; headingLevel?: 2 | 3 }) {
  const { t } = useI18n();
  const when = useWhen();
  const detail = useDetail();
  const [filter, setFilter] = useState<AuditFilter>({ action: "", targetType: targetId ? "user" : "", targetId: targetId ?? "", page: 1 });
  const q = useQuery({ queryKey: queryKeys.adminAudit(filter), queryFn: () => adminApi.audit(filter), placeholderData: keepPreviousData });
  const view = queryView(q);
  const data = q.data;
  const H = headingLevel === 2 ? "h2" : "h3";
  const titleId = targetId ? "adm-audit-user" : "adm-audit";

  return (
    <section className="ds-card ds-section" aria-labelledby={titleId}>
      <H id={titleId} className="ds-section-title">
        {title}
      </H>
      {!targetId && (
        <div className="adm-filters">
          <label className="adm-field">
            <span>{t("admin.audit.action")}</span>
            <select className="ds-input" value={filter.action} onChange={(e) => setFilter({ ...filter, action: e.target.value, page: 1 })}>
              <option value="">{t("admin.audit.all")}</option>
              {AUDIT_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {t(actionKey(a) as MessageKey)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {view.loading && (
        <Loading>
          <SkeletonRows rows={4} />
        </Loading>
      )}
      {view.failed && <ErrorState message={t("admin.audit.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {data && data.entries.length === 0 && <EmptyState compact icon="history" title={t("admin.audit.empty")} body={t("admin.audit.emptyBody")} />}
      {data && data.entries.length > 0 && (
        <ol className="ds-rows" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {data.entries.map((e) => {
            const label = actionKey(e.action);
            const lines = detail(e);
            const target = e.targetType === "user" ? e.targetEmail || e.targetId : "";
            return (
              <li key={e.id} style={{ padding: "var(--ds-space-3) 0", display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", gap: "var(--ds-space-2)", alignItems: "baseline", flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 700, fontSize: "var(--text-sm)" }}>{label ? t(label) : e.action}</span>
                  {target && !targetId && (
                    <Link href={`/admin/users/${e.targetId}`} className="ds-tap" style={{ fontSize: "var(--text-sm)", overflowWrap: "anywhere", minHeight: 0 }}>
                      {target}
                    </Link>
                  )}
                </div>
                {lines.length > 0 && <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-secondary)", overflowWrap: "anywhere" }}>{lines.join(" · ")}</div>}
                <div style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)", display: "flex", gap: "var(--ds-space-3)", flexWrap: "wrap" }}>
                  <time dateTime={e.createdAt}>{when(e.createdAt)}</time>
                  <span style={{ overflowWrap: "anywhere" }}>{e.actorEmail || t("admin.audit.system")}</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {data && <Pager page={data.page} total={data.total} pageSize={ADMIN_PAGE_SIZE} onPage={(page) => setFilter({ ...filter, page })} />}
    </section>
  );
}
