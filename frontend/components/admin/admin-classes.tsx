"use client";

// Admin → Classes (SUB-001 P4): every teacher's classes, read-only. No join codes and no
// learner progress (admins are not teachers; the API answers neither).

import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { adminClassApi } from "@/lib/classes-api";
import { ADMIN_PAGE_SIZE } from "@/lib/admin-api";
import { queryKeys } from "@/lib/query-keys";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { Pager, useDay } from "./admin-ui";

export function AdminClasses() {
  const { t } = useI18n();
  const day = useDay();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState({ q: "", page: 1 });
  useEffect(() => {
    const id = setTimeout(() => setFilter((f) => (f.q === search ? f : { q: search, page: 1 })), 300);
    return () => clearTimeout(id);
  }, [search]);
  const q = useQuery({ queryKey: queryKeys.adminClasses(filter), queryFn: () => adminClassApi.list(filter.q, filter.page), placeholderData: keepPreviousData });
  const view = queryView(q);
  const data = q.data;
  return (
    <section className="ds-card ds-section" aria-labelledby="adm-classes-title">
      <div className="ds-section-head">
        <h2 id="adm-classes-title" className="ds-section-title">
          {t("admin.classes.title")}
        </h2>
        {data && (
          <span aria-live="polite" style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>
            {t("admin.classes.count", { n: data.total })}
          </span>
        )}
      </div>
      <p className="ds-hint">{t("admin.classes.note")}</p>
      <div className="adm-filters">
        <label className="adm-field">
          <span>{t("admin.classes.search")}</span>
          <input className="ds-input" type="search" value={search} placeholder={t("admin.classes.searchPlaceholder")} onChange={(e) => setSearch(e.target.value)} maxLength={254} />
        </label>
      </div>
      {view.loading && (
        <Loading>
          <SkeletonRows rows={4} />
        </Loading>
      )}
      {view.failed && <ErrorState message={t("admin.classes.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {data && data.classes.length === 0 && <EmptyState compact icon="users" title={t("admin.classes.empty")} body={t("admin.classes.emptyBody")} />}
      {data && data.classes.length > 0 && (
        <table className="adm-table" aria-labelledby="adm-classes-title">
          <thead>
            <tr>
              <th scope="col">{t("admin.classes.col.name")}</th>
              <th scope="col">{t("admin.classes.col.teacher")}</th>
              <th scope="col" className="adm-num">
                {t("admin.classes.col.members")}
              </th>
              <th scope="col">{t("admin.classes.col.code")}</th>
              <th scope="col">{t("admin.classes.col.status")}</th>
              <th scope="col">{t("admin.classes.col.created")}</th>
            </tr>
          </thead>
          <tbody>
            {data.classes.map((c) => (
              <tr key={c.id}>
                <td style={{ fontWeight: 700, overflowWrap: "anywhere" }}>{c.name}</td>
                <td data-label={t("admin.classes.col.teacher")} style={{ overflowWrap: "anywhere" }}>
                  {c.teacherEmail}
                </td>
                <td data-label={t("admin.classes.col.members")} className="adm-num">
                  {c.memberCount}
                </td>
                <td data-label={t("admin.classes.col.code")}>
                  <span>
                    <span className="adm-chip" data-tone={c.codeActive ? "success" : undefined}>
                      {c.codeActive ? t("admin.classes.codeOn") : t("classes.codeOff")}
                    </span>
                  </span>
                </td>
                <td data-label={t("admin.classes.col.status")}>
                  <span>
                    <span className="adm-chip">{c.archived ? t("classes.archived") : t("admin.classes.active")}</span>
                  </span>
                </td>
                <td data-label={t("admin.classes.col.created")} className="adm-date">
                  {day(c.createdAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && <Pager page={data.page} total={data.total} pageSize={ADMIN_PAGE_SIZE} onPage={(page) => setFilter({ ...filter, page })} />}
    </section>
  );
}
