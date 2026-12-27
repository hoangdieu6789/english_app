"use client";

// Polls the answers the AI is still scoring (the same call as Practice), for the mock test and
// live practice. Each one is put back into its answer when it is done (onSettled), which stops
// its polling. After POLL_LIMIT_MS an answer is marked stale and no longer polled. No polling
// while the tab is in the background: it goes on when the learner comes back.

import { useQueries, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { fetchPronunciationAttempt, type PronunciationAttempt } from "@/lib/pronunciation-api";
import { POLL_INTERVAL_MS, pollAttempt, type PendingAttempt } from "./flow";

export function usePollAttempts(pending: PendingAttempt[], queryKey: (id: string) => QueryKey, onSettled: (id: string, attempt: PronunciationAttempt, stale: boolean) => void) {
  const queryClient = useQueryClient();
  useQueries({
    queries: pending.map((p) => ({
      queryKey: queryKey(p.id),
      queryFn: async () => {
        const { attempt, settled, stale } = await pollAttempt(p, fetchPronunciationAttempt);
        if (settled) {
          onSettled(p.id, attempt, stale);
          if (!stale) queryClient.invalidateQueries({ queryKey: queryKeys.progressSummary() });
        }
        return attempt;
      },
      refetchInterval: POLL_INTERVAL_MS,
      refetchIntervalInBackground: false,
      gcTime: 0,
    })),
  });
}
