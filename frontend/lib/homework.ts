// Class homework (CLS-002): pure helpers for the teacher's assignment pages, the learner's
// homework pages and the homework practice screen. No @/ imports, so scripts/homework.test.mjs
// can load it in node.

export type AssignmentKind = "ielts_part1" | "ielts_part23" | "word_list";
export type HomeworkStatus = "not_started" | "in_progress" | "done" | "late" | "consent";
export type HomeworkTaskType = "part1" | "part2" | "part3" | "word";

/** Graded tries per question (backend service.AssignmentMaxTries). */
export const HOMEWORK_MAX_TRIES = 2;
/** Word list size (backend AssignmentMinWords / AssignmentMaxWords). */
export const WORDS_MIN = 5;
export const WORDS_MAX = 30;
/** Longest teacher note (characters; backend AssignmentMaxNote). */
export const NOTE_MAX = 500;
/** Days until the default due date (backend AssignmentDefaultDays). */
export const DEFAULT_DUE_DAYS = 7;

/** The default due time: 23:59 local time, DEFAULT_DUE_DAYS days from now (the API uses 23:59
 * Vietnam time when no due date is sent). */
export function defaultDueAt(now: Date = new Date()): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + DEFAULT_DUE_DAYS, 23, 59, 0, 0);
  return d;
}

/** A Date as the value of an <input type="datetime-local"> (local time, minutes). */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** An <input type="datetime-local"> value as an ISO time, or null when empty / not a date. */
export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Split a pasted word list like the API (new lines, commas, semicolons), trimmed, empty
 * entries dropped. */
export function splitWords(text: string): string[] {
  return text
    .split(/[\n,;\r]+/)
    .map((w) => w.trim())
    .filter(Boolean);
}

/** A note's length as the API counts it (code points, not UTF-16 units). */
export function noteLength(note: string): number {
  return Array.from(note.trim()).length;
}

/** The "Copy message for Zalo" text: one line the teacher pastes into the class group. The
 * template comes from the messages ({title}, {date}, {link}). A title that already ends with
 * punctuation ("…", "!", "?", ".") gets no second full stop after it. */
export function zaloMessage(template: string, title: string, date: string, link: string): string {
  const t = title.trim();
  const tpl = /[.!?…]$/u.test(t) ? template.replace("{title}.", "{title}") : template;
  return tpl.replace("{title}", t).replace("{date}", date).replace("{link}", link);
}

/** Why the learner's latest try of an item has no full AI grading (backend lockReason). */
export type LockReason = "plan_limit" | "class_pool_empty" | "class_pool_daily" | "grading_failed";

/** The class pool (not the learner's plan) was the cause: no Premium upsell. */
export function classPoolReason(reason: string | null | undefined): boolean {
  return reason === "class_pool_empty" || reason === "class_pool_daily";
}

/** Graded tries left per question index (homework practice): from the items' triesLeft, in the
 * order of positions; a position without an item counts as 0. */
export function triesByPosition(items: { position: number; triesLeft: number }[], positions: number[]): number[] {
  const m = new Map(items.map((i) => [i.position, i.triesLeft]));
  return positions.map((p) => m.get(p) ?? 0);
}

/** The homework practice screen of an assignment (IELTS: the set is fixed). */
export function homeworkPracticePath(assignmentId: string, position?: number): string {
  const q = `assignment=${encodeURIComponent(assignmentId)}`;
  return position === undefined ? `/practice?${q}` : `/practice?${q}&item=${position}`;
}

/** The assignment id and item in a location.search ("?assignment=…&item=2"); null when there
 * is none or it is not a UUID. */
export function homeworkFromSearch(search: string): { id: string; item: number | null } | null {
  const p = new URLSearchParams(search);
  const id = p.get("assignment") ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const raw = p.get("item");
  const n = raw === null ? NaN : Number(raw);
  return { id: id.toLowerCase(), item: Number.isInteger(n) && n >= 0 && n < 40 ? n : null };
}

type ItemLike = { position: number; taskType: HomeworkTaskType; result: { lastAt: string | null } | null; triesLeft: number };

/** The item to open: the asked one if it exists, else the first without a graded answer, else
 * the first with a try left, else the first. */
export function pickItem<T extends ItemLike>(items: T[], asked: number | null): T | null {
  if (items.length === 0) return null;
  if (asked !== null) {
    const it = items.find((i) => i.position === asked);
    if (it) return it;
  }
  return items.find((i) => !i.result?.lastAt) ?? items.find((i) => i.triesLeft > 0) ?? items[0];
}

/** The next item after `position` without a graded answer (wrapping), or null when all done. */
export function nextOpenItem<T extends ItemLike>(items: T[], position: number): T | null {
  const after = items.filter((i) => i.position > position && !i.result?.lastAt);
  if (after.length) return after[0];
  return items.find((i) => i.position !== position && !i.result?.lastAt) ?? null;
}

/** Whole days until a due time (negative when past); 0 = today. */
export function daysLeft(dueIso: string, now: Date = new Date()): number {
  const due = new Date(dueIso);
  const a = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const b = Date.UTC(due.getFullYear(), due.getMonth(), due.getDate());
  return Math.round((b - a) / 86_400_000);
}

/** A band for display ("6.0", "5.5"); null for none. */
export function bandLabel(b: number | null | undefined): string | null {
  return b ? b.toFixed(1) : null;
}

/** A word score passes at 60 (the plan: ✓ when >= 60). */
export function wordPassed(score: number | null | undefined): boolean {
  return score != null && score >= 60;
}

/** Percent of a pool used (0-100, rounded); 0 for an empty pool. */
export function poolPercent(used: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

/** Price in VND of a paid seat grant (backend service.SeatPrice); null when not allowed. */
export function seatPrice(source: string, seats: number, months: number, prices = { month: 49000, threeMonths: 129000, founding: 35000 }): number | null {
  if (!Number.isInteger(seats) || !Number.isInteger(months)) return null;
  if (source === "manual_payment") {
    if (months === 1) return seats * prices.month;
    if (months === 3) return seats * prices.threeMonths;
    return null;
  }
  if (source === "founding") return months >= 1 && months <= 12 ? seats * prices.founding * months : null;
  return null;
}

/** Sort the teacher's members: most work first is not useful; by status (waiting first so the
 * teacher can follow up: not started, in progress, late, done, consent), then e-mail. */
export function sortHomeworkMembers<T extends { status: HomeworkStatus; email: string }>(rows: T[]): T[] {
  const order: Record<HomeworkStatus, number> = { not_started: 0, in_progress: 1, late: 2, done: 3, consent: 4 };
  return [...rows].sort((a, b) => order[a.status] - order[b.status] || a.email.localeCompare(b.email));
}

/** Learner list: open first (closest due first), then done / closed (newest due first). */
export function sortLearnerAssignments<T extends { dueAt: string; closed: boolean; doneCount: number; itemCount: number }>(rows: T[]): T[] {
  const open = (a: T) => !a.closed && a.doneCount < a.itemCount;
  return [...rows].sort((a, b) => {
    const oa = open(a), ob = open(b);
    if (oa !== ob) return oa ? -1 : 1;
    const d = new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime();
    return oa ? d : -d;
  });
}
