"use client";

import Link from "next/link";
import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { queryView } from "@/lib/query-state";
import { Loading, SkeletonRows } from "@/components/skeleton";
import { fetchHistory, type HistoryItem } from "@/lib/pronunciation-api";
import { scoreColor } from "@/lib/score-color";
import { useI18n } from "@/lib/i18n";
import { formatDateTime, taskLabel } from "@/lib/task-labels";
import { Icon } from "@/components/icon";

const FILTERS = ["", "part1", "part2", "part3", "shadowing"];

function Score({ a }: { a: HistoryItem }) {
  const { t } = useI18n();
  if (a.gradingStatus === "pending") return <span style={{ fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>{t("history.pending")}</span>;
  if (a.band != null)
    return (
      <span style={{ font: "700 var(--text-lg)/1.3 var(--font-display)", color: "var(--ds-primary)" }}>
        {a.band.toFixed(1)}
        <span style={{ fontSize: "var(--text-xs)", fontWeight: 600, color: "var(--ds-text-muted)", marginLeft: 4 }}>{t("history.bandUnit")}</span>
      </span>
    );
  return (
    <span style={{ font: "700 var(--text-lg)/1.3 var(--font-display)", color: scoreColor(a.overallScore) }}>
      {Math.round(a.overallScore)}
      <span style={{ fontSize: "var(--text-xs)", fontWeight: 600, color: "var(--ds-text-muted)", marginLeft: 4 }}>/100</span>
    </span>
  );
}

// Every speaking attempt of the learner, newest first; open one to see the full result again.
export default function HistoryPage() {
  const { t, locale } = useI18n();
  const [type, setType] = useState("");
  const q = useInfiniteQuery({
    queryKey: queryKeys.history(type),
    queryFn: ({ pageParam }) => fetchHistory(type, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const attempts = q.data?.pages.flatMap((p) => p.attempts) ?? [];
  const counts = q.data?.pages[0]?.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const view = queryView(q);

  return (
    <AppShell width={860}>
      <div className="fade" style={{ maxWidth: 860, display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {FILTERS.map((f) => (
            <button
              key={f || "all"}
              onClick={() => setType(f)}
              className={type === f ? "ds-btn ds-btn-sm" : "ds-btn ds-btn-outline ds-btn-sm"}
              aria-pressed={type === f}
            >
              {f ? taskLabel(t, f) : t("history.all")}
              {q.data && ` (${f ? (counts[f] ?? 0) : total})`}
            </button>
          ))}
        </div>

        {/* The list card's heading: the filters above already say what is shown, so it is for
            screen readers only (page h1 → this h2, the outline UI-13 asks for). */}
        <section aria-labelledby="history-list-title" className="ds-card" style={{ padding: "var(--ds-space-1) var(--ds-card-pad)" }}>
          <h2 id="history-list-title" className="ds-sr-only">
            {t("history.listTitle")}
          </h2>
          {view.loading && (
            <Loading>
              <SkeletonRows rows={4} />
            </Loading>
          )}
          {view.failed && <ErrorState message={t("history.err.load")} onRetry={() => void q.refetch()} retrying={view.retrying} />}
          {q.isFetchNextPageError && (
            <ErrorState compact message={t("history.err.load")} onRetry={() => void q.fetchNextPage()} retrying={q.isFetchingNextPage} />
          )}
          {q.data && attempts.length === 0 && (
            <EmptyState
              eyebrow={t("history.emptyJoke")}
              title={t("history.empty")}
              action={
                <Link href="/practice" className="ds-btn ds-btn-outline ds-btn-sm">
                  <Icon name="record" />
                  <span>{t("history.practiceNow")}</span>
                </Link>
              }
            />
          )}
          <div className="ds-rows">
          {attempts.map((a) => (
            <Link
              key={a.id}
              href={`/history/${a.id}`}
              style={{ display: "flex", gap: 16, alignItems: "center", padding: "14px 0", color: "inherit", textDecoration: "none" }}
            >
              <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: "var(--text-xs)", color: "var(--ds-text-muted)" }}>
                  <span style={{ padding: "1px 8px", borderRadius: 99, background: "var(--ds-primary-50)", color: "var(--ds-primary)", fontWeight: 600 }}>
                    {taskLabel(t, a.taskType)}
                  </span>
                  <span>{formatDateTime(a.createdAt, locale)}</span>
                  {a.topic && <span>· {a.topic}</span>}
                </div>
                <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {a.taskType === "shadowing" ? a.referenceText : (a.taskPrompt ?? "").split("\n")[0]}
                </div>
                <div style={{ fontSize: "var(--text-sm)", color: "var(--ds-text-muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {a.recognizedText || t("common.notRecognized")}
                </div>
              </div>
              <Score a={a} />
              <Icon name="chevronRight" style={{ color: "var(--ds-text-muted)" }} />
            </Link>
          ))}
          </div>
          {q.hasNextPage && (
            <div style={{ padding: "14px 0", textAlign: "center" }}>
              <button className="ds-btn ds-btn-outline ds-btn-sm" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                {q.isFetchingNextPage ? t("common.loading") : t("common.loadMore")}
              </button>
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
