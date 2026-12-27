import type { history as source } from "../vi/history";

export const history: Record<keyof typeof source, string> = {
  "history.pending": "scoring...",
  "history.bandUnit": "band",
  "history.listTitle": "Your speaking attempts",
  "history.all": "All",
  "history.err.load": "Could not load your history. Check your connection and try again.",
  "history.empty": "No speaking attempts yet.",
  "history.emptyJoke": "No spells cast yet.",
  "history.practiceNow": "Start practising",
  "history.notFound": "This attempt was not found.",
  "history.notFoundBody": "It may have been deleted. Go back to your history to pick another one.",
  "history.err.loadAttempt": "Could not open this attempt. Check your connection and try again.",
};
