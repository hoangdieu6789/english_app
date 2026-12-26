"use client";

// The answers of the running mock test: uploads (the Part 2 talk in pieces of at most 55 s,
// cut at pauses by lib/wav-split.ts) and the polling of the ones the AI is still grading.
// Every answer is graded with the same calls as Practice and saved to History.

import { useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";
import { cueCardText } from "@/lib/ielts-api";
import { submitPronunciationAttempt, type PronunciationAttempt } from "@/lib/pronunciation-api";
import { MAX_ANSWER_SECONDS } from "@/lib/use-recorder";
import { splitWav } from "@/lib/wav-split";
import type { MockStep } from "@/lib/mock-test";
import { failedAnswer } from "@/lib/ielts-flow/flow";
import { pendingPieces, settlePiece, withAnswer, withPiece, type Answers, type Piece } from "@/lib/ielts-flow/mock-answers";
import { usePollAttempts } from "@/lib/ielts-flow/use-poll-attempts";
import { useI18n } from "@/lib/i18n";

/** runRef: one per test (an upload of an earlier test that ends late is dropped). getSteps: the
 * steps of the running test, read when an answer is sent. */
export function useMockAnswers(runRef: RefObject<number>, getSteps: () => MockStep[]) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Answers>([]);

  // Poll the answers the AI is still grading (lib/ielts-flow/use-poll-attempts.ts).
  usePollAttempts(pendingPieces(answers), queryKeys.mockAttempt, (id, attempt, stale) => setAnswers((list) => settlePiece(list, id, attempt, stale)));

  /** Uploads one answer (the Part 2 talk in pieces); resolves with the first piece's attempt
   * (its transcript is what an AI follow-up builds on), null when it could not be sent. */
  async function sendAnswer(i: number, wav: Blob): Promise<PronunciationAttempt | null> {
    const step = getSteps()[i];
    if (!step) return null;
    const run = runRef.current;
    // Only for the test this answer belongs to (not a new test started meanwhile).
    const update = (fn: (list: Answers) => Answers) => {
      if (runRef.current === run) setAnswers(fn);
    };
    const setPiece = (k: number, p: Piece) => update((list) => withPiece(list, i, k, p));
    update((list) => withAnswer(list, i, { status: "sent", pieces: [{ state: "sending", seconds: 0 }] }));
    const blobs =
      step.part === "part2"
        ? splitWav(await wav.arrayBuffer(), MAX_ANSWER_SECONDS).map((p) => ({ blob: new Blob([p.wav], { type: "audio/wav" }), seconds: p.seconds }))
        : [{ blob: wav, seconds: 0 }];
    update((list) => withAnswer(list, i, { status: "sent", pieces: blobs.map((b) => ({ state: "sending", seconds: b.seconds })) }));
    const prompt = step.part === "part2" ? cueCardText(step) : step.question;
    const done: (PronunciationAttempt | null)[] = await Promise.all(
      blobs.map(async (b, k) => {
        // The grader sees that a piece is part of one talk (so a piece that starts mid-story is fine).
        const taskPrompt = blobs.length > 1 ? `${prompt}\n(Mock test: recording ${k + 1} of ${blobs.length} of one Part 2 talk.)` : prompt;
        try {
          const attempt = await submitPronunciationAttempt(b.blob, "", { type: step.part, prompt: taskPrompt, questionSetId: step.setId });
          setPiece(k, { state: "done", attempt, at: Date.now(), seconds: b.seconds });
          return attempt;
        } catch (err) {
          setPiece(k, { ...failedAnswer(err, t("common.scoringFailed")), seconds: b.seconds });
          return null;
        }
      }),
    );
    queryClient.invalidateQueries({ queryKey: queryKeys.progressSummary() });
    queryClient.invalidateQueries({ queryKey: queryKeys.review() }); // new weak words
    queryClient.invalidateQueries({ queryKey: queryKeys.ieltsSets() });
    return done[0] ?? null;
  }

  return { answers, setAnswers, sendAnswer };
}
