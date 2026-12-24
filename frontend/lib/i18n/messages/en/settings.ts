import type { settings as source } from "../vi/settings";

export const settings: Record<keyof typeof source, string> = {
  "settings.appearance.title": "Theme",
  "settings.appearance.hint": "Saved on this device. The moon / sun button in the top bar switches quickly between light and dark.",
  "settings.language.title": "Language",
  "settings.goal.title": "Band goal",
  "settings.dailyGoal.title": "Daily goal",
  "settings.dailyGoal.label": "Answers per day",
  "settings.dailyGoal.choice": "{n} answers",
  "settings.dailyGoal.what": "One answer is one scored recording: a shadowing sentence on Practice, or an IELTS Part 1–3 answer. Games, notebook review, dictation, listening and sound pairs do not count yet.",
  "settings.dailyGoal.streak": "Your streak only needs one answer a day, so changing the goal never breaks it.",
  "settings.dailyGoal.saved": "Saved: {n} answers a day.",
  "settings.dailyGoal.failed": "Could not save the goal. Please try again.",
  "settings.account.title": "Account",
  "settings.account.email": "Email",
};
