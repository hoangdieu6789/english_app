// IELTS question sets come from the backend (GET /api/ielts/next, /api/ielts/sets): a shared
// bank seeded from backend/internal/service/ielts_question_seed.json, plus new sets written by
// a free LLM when a learner is close to the end. Each learner gets sets they have not done
// first, and can redo done sets.

import { apiFetch, errorFrom } from "./http";
import type { FollowupTurn } from "./examiner";
import { getLang, translate, type MessageKey } from "@/lib/i18n";

export type IeltsPart = "part1" | "part2" | "part3";

export type QuestionSet = {
  id: string;
  kind: "part1" | "cue_card";
  topic: string;
  prompt: string; // cue card task; empty for part1
  points: string[]; // cue card "You should say" points
  questions: string[]; // part1 questions, or the Part 3 questions of a cue card
  source: "seed" | "generated";
};

export type NextQuestionSet = {
  set: QuestionSet;
  seen: boolean; // every set is done; this one is a review
  unseenCount: number;
};

export type QuestionSetProgress = QuestionSet & {
  attemptCount: number;
  lastAttemptAt: string | null;
  bestBand: number | null;
};

async function getJSON<T>(path: string): Promise<T> {
  const res = await apiFetch(path);
  if (!res.ok) throw await errorFrom(res, "Request failed");
  return res.json();
}

export function fetchNextQuestionSet(part: IeltsPart, excludeId?: string): Promise<NextQuestionSet> {
  const q = new URLSearchParams({ part });
  if (excludeId) q.set("exclude", excludeId);
  return getJSON(`/ielts/next?${q}`);
}

export async function listQuestionSets(part: IeltsPart): Promise<QuestionSetProgress[]> {
  const body = await getJSON<{ sets: QuestionSetProgress[] }>(`/ielts/sets?part=${part}`);
  return body.sets;
}

export type Followup = {
  question: string; // the examiner's next question (English)
  why: string; // short reason in the learner's language
  lang: string;
};

/** The AI examiner's follow-up to the learner's last answer (Part 1 / Part 3). `signal` aborts
 * the request (the live flows stop waiting after 20 s; the server then stops the AI call). */
export async function fetchFollowup(taskType: "part1" | "part3", topic: string, turns: FollowupTurn[], signal?: AbortSignal): Promise<Followup> {
  const lang = getLang();
  const res = await apiFetch("/ielts/followup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ taskType, topic, turns, lang }),
    signal,
  });
  if (!res.ok) throw await errorFrom(res, translate(lang, "ielts.followup.failed"));
  return res.json();
}

// Message keys of the learner-facing part title and hint (translate with t()).
export const PART_INFO: Record<IeltsPart, { title: MessageKey; hint: MessageKey }> = {
  part1: { title: "ielts.part1.title", hint: "ielts.part1.hint" },
  part2: { title: "ielts.part2.title", hint: "ielts.part2.hint" },
  part3: { title: "ielts.part3.title", hint: "ielts.part3.hint" },
};

// The cue card text sent to the grader as the task prompt.
export function cueCardText(set: Pick<QuestionSet, "prompt" | "points">): string {
  return `${set.prompt} You should say: ${set.points.join("; ")}.`;
}
