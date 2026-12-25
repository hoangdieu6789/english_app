// Learner settings saved on the server that have no other home (language: lib/i18n saveLang;
// band goal: lib/review-api saveGoals).

import { apiFetch, errorFrom } from "./http";

/** PUT /api/settings/daily-goal: recorded answers per day, 5–50 (lib/daily-goal.ts). */
export async function saveDailyGoal(dailyGoal: number): Promise<number> {
  const res = await apiFetch("/settings/daily-goal", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dailyGoal }),
  });
  if (!res.ok) throw await errorFrom(res, "Failed to save the daily goal");
  const body: { dailyGoal: number } = await res.json();
  return body.dailyGoal;
}

/** PUT /api/settings/sample-voice: the voice for sample sentences (lib/sample-voice.ts). */
export async function saveSampleVoice(sampleVoice: string): Promise<string> {
  const res = await apiFetch("/settings/sample-voice", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sampleVoice }),
  });
  if (!res.ok) throw await errorFrom(res, "Failed to save the sample voice");
  const body: { sampleVoice: string } = await res.json();
  return body.sampleVoice;
}
