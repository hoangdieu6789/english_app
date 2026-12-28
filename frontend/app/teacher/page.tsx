"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { TeacherOnly, useClassRefresh } from "@/components/classes/class-ui";
import { TeacherSeats } from "@/components/homework/seats";
import { meQuery } from "@/lib/auth-api";
import { CLASS_NAME_MAX, classNameLength, classNameTooLong, formatClassCode } from "@/lib/classes";
import { teacherApi, teacherClassesQuery } from "@/lib/classes-api";
import { useI18n } from "@/lib/i18n";
import { queryView } from "@/lib/query-state";
import { canTeach } from "@/lib/roles";

const WIDTH = 860;

function CreateClass() {
  const { t } = useI18n();
  const refresh = useClassRefresh();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const create = useMutation({
    mutationFn: () => teacherApi.create(name),
    onSuccess: () => {
      setName("");
      setError("");
      void refresh();
    },
    onError: (e: Error) => setError(e.message || t("teacher.create.failed")),
  });
  const busy = create.isPending;
  // Counted like the API (code points), so an emoji name is not cut short by maxLength.
  const tooLong = classNameTooLong(name);
  const shownError = tooLong ? t("teacher.name.tooLong", { max: CLASS_NAME_MAX, n: classNameLength(name) }) : error;
  return (
    <section className="ds-card ds-section" aria-labelledby="cls-create-title">
      <h2 id="cls-create-title" className="ds-section-title">
        {t("teacher.create.title")}
      </h2>
      <form
        className="cls-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && name.trim() && !tooLong) create.mutate();
        }}
      >
        <label className="adm-field">
          <span>{t("teacher.create.name")}</span>
          <input
            className="ds-input"
            value={name}
            maxLength={CLASS_NAME_MAX * 4}
            required
            placeholder={t("teacher.create.placeholder")}
            aria-invalid={shownError ? true : undefined}
            aria-describedby={shownError ? "cls-create-err" : undefined}
            onChange={(e) => {
              setName(e.target.value);
              setError("");
            }}
          />
        </label>
        <button type="submit" className="ds-btn" aria-disabled={busy || undefined}>
          <Icon name={busy ? "loading" : "users"} spin={busy} />
          <span>{t("teacher.create.submit")}</span>
        </button>
      </form>
      {shownError && (
        <p id="cls-create-err" role="alert" className="cls-error">
          {shownError}
        </p>
      )}
    </section>
  );
}

function ClassList() {
  const { t } = useI18n();
  const q = useQuery(teacherClassesQuery);
  const view = queryView(q);
  const classes = q.data?.classes ?? [];
  return (
    <section className="ds-card ds-section" aria-labelledby="cls-list-title">
      <h2 id="cls-list-title" className="ds-section-title">
        {t("teacher.list.title")}
      </h2>
      {view.loading && (
        <Loading>
          <SkeletonRows rows={3} />
        </Loading>
      )}
      {view.failed && <ErrorState message={t("teacher.list.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {q.data && classes.length === 0 && <EmptyState compact icon="users" title={t("teacher.list.empty")} body={t("teacher.list.emptyBody")} />}
      {classes.length > 0 && (
        <ul className="cls-list">
          {classes.map((c) => (
            <li key={c.id}>
              <div className="cls-list-main">
                <Link href={`/teacher/classes/${c.id}`} className="cls-list-name" aria-label={t("teacher.list.open", { name: c.name })}>
                  {c.name}
                </Link>
                <div className="cls-meta">
                  <span>{t("classes.members", { n: c.memberCount })}</span>
                  {c.archived ? (
                    <span className="adm-chip">{t("classes.archived")}</span>
                  ) : c.joinCode ? (
                    <span className="adm-chip" data-tone="success">
                      {t("classes.codeChip", { code: formatClassCode(c.joinCode) })}
                    </span>
                  ) : (
                    <span className="adm-chip">{t("classes.codeOff")}</span>
                  )}
                </div>
              </div>
              <Link href={`/teacher/classes/${c.id}`} className="ds-btn ds-btn-outline ds-btn-sm" tabIndex={-1} aria-hidden>
                <Icon name="chevronRight" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Teacher home (SUB-001 P4): create a class, list own classes. Teachers and the owner only
// (the account menu link and this page; the API checks classes.manage on every request).
export default function TeacherPage() {
  const me = useQuery(meQuery);
  return (
    <AppShell width={WIDTH}>
      {me.data && !canTeach(me.data.role) ? (
        <TeacherOnly />
      ) : (
        <div className="fade" style={{ maxWidth: WIDTH, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
          <CreateClass />
          <ClassList />
          <TeacherSeats />
        </div>
      )}
    </AppShell>
  );
}
