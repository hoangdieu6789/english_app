"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ADMIN_PAGE_SIZE, adminApi, type UserFilter } from "@/lib/admin-api";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { ActivatedChip, Pager, RoleChip, StatusChip, useDay } from "./admin-ui";

const ROLE_FILTERS = ["", "owner", "admin", "learner"] as const;
const STATUS_FILTERS = ["", "active", "disabled"] as const;

// Users tab: search by e-mail, filter by role and status, 25 per page; a row opens the user.
export function AdminUsers() {
  const { t } = useI18n();
  const day = useDay();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<UserFilter>({ q: "", role: "", status: "", page: 1 });
  // Search as you type, 300 ms after the last key.
  useEffect(() => {
    const id = setTimeout(() => setFilter((f) => (f.q === search ? f : { ...f, q: search, page: 1 })), 300);
    return () => clearTimeout(id);
  }, [search]);
  const q = useQuery({ queryKey: queryKeys.adminUsers(filter), queryFn: () => adminApi.users(filter), placeholderData: keepPreviousData });
  const view = queryView(q);
  const data = q.data;

  return (
    <section className="ds-card ds-section" aria-labelledby="adm-users-title">
      <div className="ds-section-head">
        <h2 id="adm-users-title" className="ds-section-title">
          {t("admin.users.title")}
        </h2>
        {data && (
          <span aria-live="polite" style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
            {t("admin.users.count", { n: data.total })}
          </span>
        )}
      </div>
      <div className="adm-filters">
        <label className="adm-field">
          <span>{t("admin.users.search")}</span>
          <input className="ds-input" type="search" value={search} placeholder={t("admin.users.searchPlaceholder")} onChange={(e) => setSearch(e.target.value)} maxLength={254} />
        </label>
        <label className="adm-field">
          <span>{t("admin.users.role")}</span>
          <select className="ds-input" value={filter.role} onChange={(e) => setFilter({ ...filter, role: e.target.value, page: 1 })}>
            {ROLE_FILTERS.map((r) => (
              <option key={r || "all"} value={r}>
                {r ? t(`admin.role.${r}`) : t("admin.users.all")}
              </option>
            ))}
          </select>
        </label>
        <label className="adm-field">
          <span>{t("admin.users.status")}</span>
          <select className="ds-input" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value, page: 1 })}>
            {STATUS_FILTERS.map((s) => (
              <option key={s || "all"} value={s}>
                {s ? t(`admin.status.${s}`) : t("admin.users.all")}
              </option>
            ))}
          </select>
        </label>
      </div>

      {view.loading && (
        <Loading>
          <SkeletonRows rows={5} />
        </Loading>
      )}
      {view.failed && <ErrorState message={t("admin.users.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {data && data.users.length === 0 && <EmptyState compact icon="search" title={t("admin.users.empty")} body={t("admin.users.emptyBody")} />}
      {data && data.users.length > 0 && (
        <table className="adm-table" aria-labelledby="adm-users-title">
          <thead>
            <tr>
              <th scope="col">{t("admin.users.col.email")}</th>
              <th scope="col">{t("admin.users.col.role")}</th>
              <th scope="col">{t("admin.users.col.status")}</th>
              <th scope="col">{t("admin.users.col.activated")}</th>
              <th scope="col" className="adm-num">
                {t("admin.users.col.attempts7d")}
              </th>
              <th scope="col">{t("admin.users.col.source")}</th>
              <th scope="col">{t("admin.users.col.lastSeen")}</th>
              <th scope="col">{t("admin.users.col.created")}</th>
            </tr>
          </thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.id}>
                <td>
                  <Link href={`/admin/users/${u.id}`} className="adm-user-link">
                    {u.email}
                  </Link>
                </td>
                <td data-label={t("admin.users.col.role")}>
                  <span>
                    <RoleChip role={u.role} />
                  </span>
                </td>
                <td data-label={t("admin.users.col.status")}>
                  <span>
                    <StatusChip status={u.status} />
                  </span>
                </td>
                <td data-label={t("admin.users.col.activated")}>
                  <span>
                    <ActivatedChip at={u.activatedAt} />
                  </span>
                </td>
                <td data-label={t("admin.users.col.attempts7d")} className="adm-num" title={t("admin.users.attemptsAll", { n: u.attempts })}>
                  {u.attempts7d}
                </td>
                <td data-label={t("admin.users.col.source")}>
                  {u.signupSource ? <span className="adm-mono">{u.signupSource}</span> : <span aria-label={t("admin.users.noSource")}>—</span>}
                </td>
                <td data-label={t("admin.users.col.lastSeen")} className="adm-date" title={u.lastSeenAt ?? undefined}>{day(u.lastSeenAt)}</td>
                <td data-label={t("admin.users.col.created")} className="adm-date">{day(u.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && <Pager page={data.page} total={data.total} pageSize={ADMIN_PAGE_SIZE} onPage={(page) => setFilter({ ...filter, page })} />}
    </section>
  );
}
