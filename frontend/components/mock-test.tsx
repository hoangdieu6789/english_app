"use client";

// IELTS Speaking mock test: Part 1 (4 questions), Part 2 (1 minute to prepare, then up to 2
// minutes), Part 3 (3 questions on the Part 2 topic), one question at a time like the real test.
// Every answer is graded with the same calls as Practice (POST /pronunciation/attempts, then
// polling while the AI grades) and saved to History. AI follow-ups only in live mode (below): they use
// the free LLM quota. The band maths is in lib/mock-test.ts.
//
// Live examiner (an option on the intro): hands-free Part 1 / Part 3. The examiner asks, the mic
// opens by itself right after the voice ends (never while it plays), and the turn ends when the
// learner has spoken and then stays quiet (lib/turn-taking.ts via useLiveTurn). After the Part 2
// talk the examiner asks one short rounding-off question (not scored, no AI). Optional: one AI
// follow-up after Part 1 and after Part 3 (the existing followup endpoint, so the LLM quota).
//
// Part 2 and the 55 s Azure limit: the talk is ONE recording (up to 2 minutes) that is cut
// afterwards into pieces of at most 55 s at pauses (lib/wav-split.ts); each piece is graded on
// its own and the bands are combined by length. The learner talks without a break, and no word
// is lost while a new microphone opens.
//
// The parts: components/mock-test/use-mock-test.ts (the flow), use-mock-answers.ts (uploads and
// polling), intro.tsx, turn-view.tsx + answer-controls.tsx (one step), report.tsx. The steps
// shared with live practice (tokens, voice, polling, follow-up) are in lib/ielts-flow/.

import { Icon } from "@/components/icon";
import { ErrorState } from "@/components/error-state";
import { queryView } from "@/lib/query-state";
import { useI18n } from "@/lib/i18n";
import { Intro } from "@/components/mock-test/intro";
import { Report } from "@/components/mock-test/report";
import { TurnView } from "@/components/mock-test/turn-view";
import { useMockTest } from "@/components/mock-test/use-mock-test";

export function MockTest() {
  const { t } = useI18n();
  const m = useMockTest();
  const { plan, planQuery } = m;

  if (!plan) {
    const planView = queryView(planQuery);
    return (
      <div className="ds-card" style={{ padding: "var(--ds-card-pad)", textAlign: "center", color: "var(--ds-text-muted)" }}>
        {planView.failed ? (
          <ErrorState message={t("ielts.loadFailed")} onRetry={() => void planQuery.refetch()} retrying={planView.retrying} />
        ) : (
          <span>
            <Icon name="loading" spin style={{ marginRight: 8 }} />
            {t("mock.loading")}
          </span>
        )}
      </div>
    );
  }

  if (m.stage === "intro") return <Intro plan={plan} {...m.options} onStart={m.start} />;
  if (m.stage === "report") return <Report plan={m.steps} answers={m.answers} onNew={m.newTest} />;
  return <TurnView m={m} />;
}
