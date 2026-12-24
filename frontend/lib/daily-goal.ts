// Daily goal (dashboard ring). One "answer" = one scored recording saved as an attempt: a
// shadowing sentence on Practice or an IELTS Part 1–3 answer (the same count as
// attemptsToday). Saved per learner: PUT /api/settings/daily-goal, read from GET /api/auth/me.
// Pure helpers: npm run test:week.

export const MIN_DAILY_GOAL = 5;
export const MAX_DAILY_GOAL = 50;
export const DEFAULT_DAILY_GOAL = 10;
/** The choices in Settings (the API takes any whole number 5–50). */
export const DAILY_GOAL_CHOICES = [5, 10, 20, 30] as const;

/** The learner's goal, or the default when missing or out of range (older API, not loaded yet). */
export function dailyGoalOf(goal: number | null | undefined): number {
  return typeof goal === "number" && Number.isInteger(goal) && goal >= MIN_DAILY_GOAL && goal <= MAX_DAILY_GOAL ? goal : DEFAULT_DAILY_GOAL;
}

/** Ring percent (0–100) and answers left for today. */
export function goalProgress(done: number, goal: number): { pct: number; left: number } {
  const g = dailyGoalOf(goal);
  return { pct: Math.min(100, Math.round((Math.max(0, done) / g) * 100)), left: Math.max(0, g - done) };
}

/** The Settings choices, plus the learner's own goal when it is not one of them (set elsewhere). */
export function goalChoices(current: number): number[] {
  const list: number[] = [...DAILY_GOAL_CHOICES];
  if (!list.includes(current)) list.push(current);
  return list.sort((a, b) => a - b);
}
