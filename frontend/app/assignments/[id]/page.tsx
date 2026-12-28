"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { ConsentBanner, ItemLine, KIND_SHORT, WordDrill, useDueLeft } from "@/components/homework/learner-homework";
import { StatusChip, useDueText } from "@/components/homework/teacher-homework";
import { homeworkPracticePath, sortLearnerAssignments } from "@/lib/homework";
import { learnerHomeworkApi, myAssignmentsQuery } from "@/lib/homework-api";
import { useI18n } from "@/lib/i18n";
import { queryKeys } from "@/lib/query-keys";
import { httpStatus, queryView } from "@/lib/query-state";

// One class assignment for the learner (CLS-002): class, teacher, due time, note, the items
// with ✓ and the band / score, what the teacher sees, and Start / Continue (IELTS → the
// practice screen with the set fixed; words → the word drill here).
export default function AssignmentPage() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const dueText = useDueText();
  const dueLeft = useDueLeft();
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: queryKeys.myAssignment(id), queryFn: () => learnerHomeworkApi.get(id) });
  const list = useQuery(myAssignmentsQuery);
  const view = queryView(q);
  const gone = q.isError && (httpStatus(q.error) === 404 || httpStatus(q.error) === 400);
  const a = q.data;
  const allDone = !!a && a.doneCount >= a.itemCount;
  const overdue = !!a && !a.closed && !allDone && new Date(a.dueAt).getTime() < Date.now();
  const nextOpen = sortLearnerAssignments(list.data?.assignments ?? []).find((x) => x.id !== id && !x.closed && x.doneCount < x.itemCount);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.myAssignments() });
    void qc.invalidateQueries({ queryKey: queryKeys.review() });
  };
  return (
    <AppShell width={940}>
      <div className="fade" style={{ maxWidth: 940, display: "flex", flexDirection: "column", gap: "var(--ds-page-gap)" }}>
        <Link href="/assignments" className="ds-btn ds-btn-text ds-btn-sm" style={{ alignSelf: "flex-start" }}>
          <Icon name="back" />
          <span>{t("hw.back")}</span>
        </Link>
        {view.loading && (
          <Loading>
            <SkeletonCard lines={4} />
          </Loading>
        )}
        {gone && (
          <div className="ds-card">
            <EmptyState
              icon="search"
              title={t("hw.gone.title")}
              body={t("hw.gone")}
              action={
                <span className="hw-gone-join">
                  <span>{t("hw.gone.notMember")}</span>
                  <Link href="/join" className="ds-btn ds-btn-outline ds-btn-sm">
                    <span>{t("hw.gone.join")}</span>
                  </Link>
                </span>
              }
            />
          </div>
        )}
        {view.failed && !gone && <ErrorState message={t("hw.detail.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
        {a && (
          <>
            {/* After the last answer the banner moves next to "Done!" (it says why the teacher sees nothing yet). */}
            {!a.consentCurrent && !allDone && <ConsentBanner classId={a.classId} className={a.className} />}
            <section className="ds-card ds-section" aria-labelledby="hw-title">
              <span className="cls-sub">
                {a.className} · {t("myClasses.teacher", { email: a.teacherEmail })}
              </span>
              <div className="hw-head">
                <h2 id="hw-title" className="ds-section-title" style={{ margin: 0, fontSize: "var(--text-xl)", overflowWrap: "anywhere" }}>
                  {t(KIND_SHORT[a.kind])} · {a.title}
                </h2>
                <StatusChip status={a.status} done={a.doneCount} total={a.itemCount} />
              </div>
              <p className="cls-meta">
                <span>{t("assign.due", { date: dueText(a.dueAt) })}</span>
                <span>{dueLeft(a)}</span>
              </p>
              {overdue && <p className="ds-hint">{t("hw.overdueHint")}</p>}
              {a.note && (
                <p className="hw-note">
                  <b>{t("hw.note")}</b> {a.note}
                </p>
              )}
              {a.kind === "word_list" ? (
                // Word lists: the drill below is the action; the long list folds away (phones).
                <details className="hw-items">
                  <summary>{t("hw.wordsList", { done: a.doneCount, total: a.itemCount })}</summary>
                  <ol className="hw-item-list">
                    {a.items.map((it) => (
                      <ItemLine key={it.position} item={it} kind={a.kind} closed={a.closed} />
                    ))}
                  </ol>
                </details>
              ) : (
                <ol className="hw-item-list">
                  {a.items.map((it) => (
                    <ItemLine key={it.position} item={it} kind={a.kind} closed={a.closed} />
                  ))}
                </ol>
              )}
              {a.kind !== "word_list" && !a.closed && (
                <div className="cls-actions">
                  <Link href={homeworkPracticePath(a.id)} className="ds-btn">
                    <Icon name="record" />
                    <span>{allDone ? t("hw.redo") : a.doneCount > 0 ? t("hw.continue") : t("hw.start")}</span>
                  </Link>
                </div>
              )}
              {a.closed && <p className="ds-hint">{t("hw.closedNote")}</p>}
              <p className="ds-hint hw-eye">
                <Icon name="eye" /> {a.kind === "word_list" ? t("hw.teacherSeesWords") : t("hw.teacherSees")} {t("hw.teacherNever")}
              </p>
            </section>
            {a.kind === "word_list" && !a.closed && <WordDrill a={a} onChanged={refresh} />}
            {allDone && (
              <section className="ds-card ds-section hw-done-card">
                <p className="hw-done" role="status">
                  {a.consentCurrent ? t("hw.allDoneOne") : t("hw.allDoneConsent")}
                </p>
                {!a.consentCurrent && <ConsentBanner classId={a.classId} className={a.className} />}
                {nextOpen && (
                  <Link href={`/assignments/${nextOpen.id}`} className="ds-btn ds-btn-outline ds-btn-sm">
                    <span>{t("hw.nextAssignment", { title: nextOpen.title })}</span>
                    <Icon name="next" />
                  </Link>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
