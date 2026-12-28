"use client";

// /practice?assignment=<id>[&item=<n>] (CLS-002): the normal IELTS practice screen with the
// assignment's set fixed (Part tabs, other topic, done sets, live mode and follow-ups hidden).
// A Part 2 + 3 assignment goes from the cue card to its Part 3 questions; after the last
// question the learner goes back to the assignment page. Word lists use the word drill on the
// assignment page.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { Icon } from "@/components/icon";
import { IeltsPracticeSlot } from "@/components/ielts-practice-slot";
import { Loading, SkeletonCard } from "@/components/skeleton";
import { ConsentBanner } from "@/components/homework/learner-homework";
import { pickItem, triesByPosition, type HomeworkTaskType } from "@/lib/homework";
import { learnerHomeworkApi, type LearnerAssignmentDetail } from "@/lib/homework-api";
import type { IeltsPart, QuestionSet } from "@/lib/ielts-api";
import { useI18n } from "@/lib/i18n";
import { queryKeys } from "@/lib/query-keys";
import { httpStatus, queryView } from "@/lib/query-state";

/** The fixed set of one part of an assignment (the frozen items, not today's bank). */
function partSet(a: LearnerAssignmentDetail, part: IeltsPart): { set: QuestionSet; positions: number[] } {
  const items = a.items.filter((i) => i.taskType === part);
  const cue = a.items.find((i) => i.taskType === "part2");
  return {
    set: {
      id: a.questionSetId ?? a.id,
      kind: a.kind === "ielts_part1" ? "part1" : "cue_card",
      topic: a.setTopic || a.title, // the set's topic (the teacher's title is shown on the assignment page)
      prompt: cue?.prompt ?? "",
      points: cue?.points ?? [],
      questions: part === "part2" ? [] : items.map((i) => i.prompt),
      source: "seed",
    },
    positions: items.map((i) => i.position),
  };
}

export function HomeworkPractice({ assignmentId, item }: { assignmentId: string; item: number | null }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: queryKeys.myAssignment(assignmentId), queryFn: () => learnerHomeworkApi.get(assignmentId), staleTime: 30_000 });
  const view = queryView(q);
  const a = q.data;
  const back = `/assignments/${assignmentId}`;

  if (view.loading) {
    return (
      <Loading>
        <SkeletonCard lines={4} height={260} />
      </Loading>
    );
  }
  if (q.isError && (httpStatus(q.error) === 404 || httpStatus(q.error) === 400)) {
    return (
      <div className="ds-card">
        <EmptyState icon="search" title={t("hw.gone.title")} body={t("hw.gone")} action={<Link href="/assignments" className="ds-btn ds-btn-outline ds-btn-sm">{t("hw.back")}</Link>} />
      </div>
    );
  }
  if (view.failed || !a) return <ErrorState message={t("hw.detail.err")} onRetry={() => void q.refetch()} retrying={view.retrying} />;
  if (a.kind === "word_list" || a.closed) {
    return (
      <div className="ds-card">
        <EmptyState
          icon="notebook"
          title={a.title}
          body={a.closed ? t("hw.closedNote") : t("hw.wordsOnPage")}
          action={
            <Link href={back} className="ds-btn ds-btn-sm">
              {t("hw.openAssignment")}
            </Link>
          }
        />
      </div>
    );
  }

  return <HomeworkRun key={a.id} a={a} item={item} back={back} />;
}

/** The practice run of a loaded assignment. The part and the first question are fixed when it
 * opens (a refetch after each answer must not jump to another item). */
function HomeworkRun({ a, item, back }: { a: LearnerAssignmentDetail; item: number | null; back: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const qc = useQueryClient();
  const [start] = useState(() => {
    const first = pickItem(a.items, item);
    return { part: ((first?.taskType as Exclude<HomeworkTaskType, "word">) || "part1") as IeltsPart, pos: first?.position ?? 0 };
  });
  const [part, setPart] = useState<IeltsPart>(start.part);
  const { set, positions } = partSet(a, part);
  const startIndex = part === start.part ? Math.max(0, positions.indexOf(start.pos)) : 0;
  const hasPart3 = a.items.some((i) => i.taskType === "part3");
  const done = a.items.filter((i) => i.result?.lastAt).length;
  const current = part;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div className="ds-card hw-practice-head">
        <Link href={back} className="ds-btn ds-btn-text ds-btn-sm">
          <Icon name="back" />
          <span>{t("hw.backToAssignment")}</span>
        </Link>
        <span className="cls-meta">
          <span>
            {a.className} · {a.setTopic || a.title}
          </span>
          <span>{t("hw.progress", { done, total: a.itemCount })}</span>
        </span>
      </div>
      {!a.consentCurrent && <ConsentBanner classId={a.classId} className={a.className} />}
      <IeltsPracticeSlot
        key={`${current}-${startIndex}`}
        part={current}
        homework={{
          assignmentId: a.id,
          set,
          positions,
          // Fixed when this part opens (the slot is keyed by part): the practice counts down
          // itself after each graded answer, so a refetch never brings a stale count back.
          triesLeft: triesByPosition(a.items, positions),
          startIndex,
          badge: t("hw.badge"),
          finishLabel: current === "part2" && hasPart3 ? t("hw.toPart3") : t("hw.finish"),
          onAnswered: () => {
            void qc.invalidateQueries({ queryKey: queryKeys.myAssignments() });
          },
          onFinish: () => {
            if (current === "part2" && hasPart3) {
              setPart("part3");
              return;
            }
            router.push(back);
          },
        }}
      />
      <p className="ds-hint hw-eye">
        <Icon name="eye" /> {t("hw.teacherSees")} {t("hw.triesRule", { n: a.maxTries })}
      </p>
    </div>
  );
}
