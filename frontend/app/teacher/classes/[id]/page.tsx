"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { InlineConfirm } from "@/components/admin/admin-ui";
import { CodeCard, MemberTable, TeacherOnly, useClassRefresh } from "@/components/classes/class-ui";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { ClassHomework } from "@/components/homework/teacher-homework";
import { Loading, SkeletonCard, SkeletonRows } from "@/components/skeleton";
import { meQuery } from "@/lib/auth-api";
import { CLASS_NAME_MAX, classNameLength, classNameTooLong } from "@/lib/classes";
import { teacherApi, type TeacherClass } from "@/lib/classes-api";
import { useI18n } from "@/lib/i18n";
import { queryKeys } from "@/lib/query-keys";
import { httpStatus, queryView } from "@/lib/query-state";
import { canTeach } from "@/lib/roles";
import { useTabs } from "@/lib/use-tabs";

const WIDTH = 1120;
const TABS = ["learners", "assignments"] as const;
type Tab = (typeof TABS)[number];
const noSubscribe = () => () => {};

/** The learners / homework tabs (CLS-002); ?tab=assignments opens the homework tab (the link
 * the plan names), and the address follows the tab. */
function ClassTabs({ cls }: { cls: TeacherClass }) {
  const { t } = useI18n();
  const search = useSyncExternalStore(noSubscribe, () => window.location.search, () => "");
  const [chosen, setChosen] = useState<Tab | null>(null);
  const tab: Tab = chosen ?? (new URLSearchParams(search).get("tab") === "assignments" ? "assignments" : "learners");
  const select = (v: Tab) => {
    setChosen(v);
    const url = new URL(window.location.href);
    if (v === "assignments") url.searchParams.set("tab", "assignments");
    else url.searchParams.delete("tab");
    window.history.replaceState(window.history.state, "", url);
  };
  const tabs = useTabs({ tabs: TABS, selected: tab, onSelect: select, label: t("teacher.tabs") });
  return (
    <>
      <div {...tabs.listProps} className="ds-tabs hw-tabs">
        {TABS.map((id) => (
          <button key={id} {...tabs.tabProps(id)} className="hw-tab" data-selected={tab === id || undefined} onClick={() => select(id)}>
            {t(`teacher.tab.${id}`)}
          </button>
        ))}
      </div>
      <div {...tabs.panelProps} style={{ display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)", minWidth: 0 }}>
        {tab === "learners" ? <Members cls={cls} /> : <ClassHomework cls={cls} />}
      </div>
    </>
  );
}

function Members({ cls }: { cls: TeacherClass }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: queryKeys.teacherClassProgress(cls.id), queryFn: () => teacherApi.progress(cls.id) });
  const view = queryView(q);
  const members = q.data?.members ?? [];
  return (
    <section className="ds-card ds-section" aria-labelledby="cls-members-title" style={{ minWidth: 0 }}>
      <div className="ds-section-head">
        <h2 id="cls-members-title" className="ds-section-title">
          {t("teacher.members.title")}
        </h2>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)" }}>{t("classes.members", { n: cls.memberCount })}</span>
      </div>
      <p className="ds-hint">{t("teacher.members.note")}</p>
      {view.loading && (
        <Loading>
          <SkeletonRows rows={4} />
        </Loading>
      )}
      {view.failed && <ErrorState message={t("teacher.members.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
      {q.data && members.length === 0 && <EmptyState compact icon="users" title={t("teacher.members.empty")} body={t("teacher.members.emptyBody")} />}
      {members.length > 0 && (
        <div className="cls-scroll">
          <MemberTable classId={cls.id} members={members} />
        </div>
      )}
    </section>
  );
}

function Settings({ cls }: { cls: TeacherClass }) {
  const { t } = useI18n();
  const router = useRouter();
  const refresh = useClassRefresh();
  const [name, setName] = useState(cls.name);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const rename = useMutation({
    mutationFn: () => teacherApi.update(cls.id, { name }),
    onSuccess: () => {
      setSaved(true);
      setError("");
      void refresh();
    },
    onError: (e: Error) => setError(e.message || t("teacher.rename.failed")),
  });
  const archive = useMutation({
    mutationFn: () => teacherApi.update(cls.id, { archived: !cls.archived }),
    onSuccess: () => {
      setError("");
      void refresh();
    },
    onError: (e: Error) => setError(e.message || t("teacher.archive.failed")),
  });
  const del = useMutation({
    mutationFn: () => teacherApi.remove(cls.id),
    onSuccess: () => {
      void refresh();
      router.push("/teacher");
    },
  });
  // Counted like the API (code points), so an emoji name is not cut short by maxLength.
  const tooLong = classNameTooLong(name);
  const shownError = tooLong ? t("teacher.name.tooLong", { max: CLASS_NAME_MAX, n: classNameLength(name) }) : error;
  return (
    <section className="ds-card ds-section" aria-labelledby="cls-settings-title">
      <h2 id="cls-settings-title" className="ds-section-title">
        {t("teacher.settings.title")}
      </h2>
      <form
        className="cls-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!rename.isPending && name.trim() && !tooLong) rename.mutate();
        }}
      >
        <label className="adm-field">
          <span>{t("teacher.rename.label")}</span>
          <input
            className="ds-input"
            value={name}
            maxLength={CLASS_NAME_MAX * 4}
            required
            aria-invalid={tooLong || undefined}
            aria-describedby={tooLong ? "cls-rename-err" : undefined}
            onChange={(e) => {
              setName(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <button type="submit" className="ds-btn ds-btn-outline" aria-disabled={rename.isPending || undefined}>
          <Icon name={rename.isPending ? "loading" : saved ? "check" : "pen"} spin={rename.isPending} />
          <span aria-live="polite">{saved ? t("teacher.rename.saved") : t("teacher.rename.save")}</span>
        </button>
      </form>
      <div className="cls-actions">
        <button type="button" className="ds-btn ds-btn-outline ds-btn-sm" aria-disabled={archive.isPending || undefined} aria-describedby="cls-archive-hint" onClick={() => !archive.isPending && archive.mutate()}>
          <Icon name={archive.isPending ? "loading" : "lock"} spin={archive.isPending} />
          <span>{cls.archived ? t("teacher.unarchive") : t("teacher.archive")}</span>
        </button>
        {!confirmDelete && (
          <button type="button" className="ds-btn ds-btn-text ds-btn-sm" aria-expanded={false} onClick={() => setConfirmDelete(true)}>
            <Icon name="trash" />
            <span>{t("teacher.delete")}</span>
          </button>
        )}
      </div>
      <p id="cls-archive-hint" className="ds-hint">
        {t("teacher.archive.hint")}
      </p>
      {confirmDelete && (
        <InlineConfirm
          question={t("teacher.delete.question", { name: cls.name })}
          action={t("teacher.delete")}
          busy={del.isPending}
          error={del.isError ? t("teacher.delete.failed") : ""}
          onConfirm={() => del.mutate()}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      {shownError && (
        <p id="cls-rename-err" role="alert" className="cls-error">
          {shownError}
        </p>
      )}
    </section>
  );
}

// One class of the signed-in teacher (SUB-001 P4): the join code, the learners' summary
// table and the class settings. Another teacher's class answers 404 (shown as "not found").
export default function TeacherClassPage() {
  const { t } = useI18n();
  const params = useParams<{ id: string }>();
  const id = params.id;
  const me = useQuery(meQuery);
  const allowed = !me.data || canTeach(me.data.role);
  const q = useQuery({ queryKey: queryKeys.teacherClass(id), queryFn: () => teacherApi.get(id), enabled: allowed });
  const view = queryView(q);
  const notFound = q.isError && (httpStatus(q.error) === 404 || httpStatus(q.error) === 400);
  const cls = q.data;

  return (
    <AppShell width={WIDTH}>
      {!allowed ? (
        <TeacherOnly />
      ) : (
        <div className="fade" style={{ maxWidth: WIDTH, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
          <Link href="/teacher" className="ds-btn ds-btn-text ds-btn-sm" style={{ alignSelf: "flex-start" }}>
            <Icon name="back" />
            <span>{t("teacher.back")}</span>
          </Link>
          {view.loading && (
            <Loading>
              <SkeletonCard lines={3} />
            </Loading>
          )}
          {notFound && (
            <div className="ds-card">
              <EmptyState icon="search" title={t("teacher.class.notFound")} body={t("teacher.class.notFoundBody")} />
            </div>
          )}
          {view.failed && !notFound && <ErrorState message={t("teacher.class.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
          {cls && (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--ds-space-2)" }}>
                <h2 className="ds-section-title" style={{ margin: 0, fontSize: "var(--text-xl)", overflowWrap: "anywhere" }}>
                  {cls.name}
                </h2>
                {cls.archived && <span className="adm-chip">{t("classes.archived")}</span>}
              </div>
              <CodeCard cls={cls} />
              <ClassTabs cls={cls} />
              {/* keyed by the saved name: a rename elsewhere resets the field */}
              <Settings key={cls.name} cls={cls} />
            </>
          )}
        </div>
      )}
    </AppShell>
  );
}
