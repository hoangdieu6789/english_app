"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { ConsentBanner, KIND_SHORT, useDueLeft } from "@/components/homework/learner-homework";
import { StatusChip } from "@/components/homework/teacher-homework";
import { myClassesQuery } from "@/lib/classes-api";
import { sortLearnerAssignments } from "@/lib/homework";
import { myAssignmentsQuery } from "@/lib/homework-api";
import { useI18n } from "@/lib/i18n";
import { queryView } from "@/lib/query-state";
import { useTabs } from "@/lib/use-tabs";

const TABS = ["todo", "done"] as const;
type Tab = (typeof TABS)[number];

// The learner's class homework (CLS-002): "To do" / "Done" across every class they are a
// current member of. Leaving a class removes its homework from here at once.
export default function AssignmentsPage() {
  const { t } = useI18n();
  const dueLeft = useDueLeft();
  const [tab, setTab] = useState<Tab>("todo");
  const tabs = useTabs({ tabs: TABS, selected: tab, onSelect: setTab, label: t("hw.tabs") });
  const q = useQuery(myAssignmentsQuery);
  const classes = useQuery(myClassesQuery);
  const view = queryView(q);
  const all = sortLearnerAssignments(q.data?.assignments ?? []);
  const open = all.filter((a) => !a.closed && a.doneCount < a.itemCount);
  const done = all.filter((a) => a.closed || a.doneCount >= a.itemCount);
  const rows = tab === "todo" ? open : done;
  const stale = new Map(all.filter((a) => !a.consentCurrent).map((a) => [a.classId, a.className]));
  const noClass = classes.data && classes.data.classes.length === 0;
  return (
    <AppShell width={940}>
      <div className="fade" style={{ maxWidth: 940, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        {[...stale].map(([id, name]) => (
          <ConsentBanner key={id} classId={id} className={name} />
        ))}
        <div {...tabs.listProps} className="ds-tabs hw-tabs">
          {TABS.map((id) => (
            <button key={id} {...tabs.tabProps(id)} className="hw-tab" data-selected={tab === id || undefined} onClick={() => setTab(id)}>
              {t(`hw.tab.${id}`)} ({id === "todo" ? open.length : done.length})
            </button>
          ))}
        </div>
        <section {...tabs.panelProps} className="ds-card ds-section">
          {view.loading && (
            <Loading>
              <SkeletonRows rows={3} />
            </Loading>
          )}
          {view.failed && <ErrorState message={t("hw.list.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
          {q.data && rows.length === 0 && (
            <EmptyState
              compact
              icon={tab === "todo" && all.length > 0 ? "done" : "notebook"}
              title={noClass ? t("hw.empty.noClass.title") : tab === "todo" && all.length > 0 ? t("hw.empty.allDone.title") : t("hw.empty.none.title")}
              body={noClass ? t("hw.empty.noClass") : tab === "todo" && all.length > 0 ? t("hw.empty.allDone") : t("hw.empty.none")}
              action={
                <Link href={noClass ? "/settings#classes" : "/practice"} className="ds-btn ds-btn-outline ds-btn-sm">
                  <Icon name={noClass ? "users" : "practice"} />
                  <span>{noClass ? t("hw.empty.toSettings") : t("hw.empty.toPractice")}</span>
                </Link>
              }
            />
          )}
          {rows.length > 0 && (
            <ul className="cls-list">
              {rows.map((a) => (
                <li key={a.id}>
                  <div className="cls-list-main">
                    <span className="cls-sub">{a.className}</span>
                    <Link href={`/assignments/${a.id}`} className="cls-list-name">
                      {t(KIND_SHORT[a.kind])} · {a.title}
                    </Link>
                    <span className="cls-meta">
                      <span>{t(a.kind === "word_list" ? "hw.progressWords" : "hw.progress", { done: a.doneCount, total: a.itemCount })}</span>
                      <span>{dueLeft(a)}</span>
                    </span>
                  </div>
                  <StatusChip status={a.status} done={a.doneCount} total={a.itemCount} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
