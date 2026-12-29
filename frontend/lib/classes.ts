// Teachers and classes (SUB-001 P4): pure helpers shared by the teacher pages, the join page
// and Settings. No @/ imports, so scripts/classes.test.mjs can load it in node.

/** Version of the consent text shown before joining (backend service.ClassConsentVersion).
 * Bump both when the text (classes.consent.*) changes. */
export const CLASS_CONSENT_VERSION = "2026-12-class-v3";

/** What a teacher sees about a member (the API answers the same list in `shares`): every field
 * of the teacher's member list and progress table, e-mail and join date included (v2), and
 * class homework (v3, CLS-002): done or not / when / tries, the AI band and the 4 criteria
 * bands of each homework answer, the score of each homework word. Never audio or transcripts. */
export const CLASS_SHARED = ["email", "joined", "streak", "attempts", "scores", "bandEstimate", "lastActive", "homeworkDone", "homeworkBands", "homeworkWords"] as const;

const CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;

/** A typed class code in the API's form: upper case, no spaces or dashes ("abcd-2345" →
 * "ABCD2345"); null when it cannot be a code (8 of A-Z 2-9 without I, O, 0, 1). */
export function normalizeClassCode(raw: string): string | null {
  const code = raw.replace(/[\s-]/g, "").toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

/** Longest class name (backend service.ClassMaxName). */
export const CLASS_NAME_MAX = 80;

/** A class name's length as the API counts it: runs of spaces collapsed to one, ends trimmed,
 * then Unicode code points (Go runes), not UTF-16 units: "🎓" is 1, "👨‍👩‍👧" is 5 (3 emoji + 2
 * joiners). An input's maxLength counts UTF-16 units and would refuse names the API accepts. */
export function classNameLength(name: string): number {
  return Array.from(name.trim().split(/\s+/).join(" ")).length;
}

/** The name is longer than the API allows (CLASS_NAME_MAX code points). */
export function classNameTooLong(name: string): boolean {
  return classNameLength(name) > CLASS_NAME_MAX;
}

/** "ABCD2345" → "ABCD-2345" for reading aloud / copying by hand. */
export function formatClassCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** The in-app join page of a code: the code rides in the fragment (/join#ABCD2345), which no
 * server log or Referer header ever sees; the page reads it and removes it from the address
 * bar. */
export function joinPath(code: string): string {
  return `/join#${encodeURIComponent(code)}`;
}

type ReloadWindow = { history: Pick<History, "replaceState" | "state">; location: Pick<Location, "reload"> };

/** 409 consent_outdated (the consent text changed since this page was built): load the join
 * page again WITH the code, so the new bundle and its consent text arrive and the learner can
 * join without asking the teacher again. /join takes the code out of the address bar and keeps
 * none for a signed-in learner, so a plain reload would lose it; and location.replace("/join#…")
 * from /join only changes the fragment (no page load). So the fragment is put back, then the
 * page reloads. */
export function reloadJoinWithCode(code: string, win: ReloadWindow): void {
  win.history.replaceState(win.history.state, "", joinPath(code));
  win.location.reload();
}

/** The class code in a location.hash ("#ABCD2345", "#abcd-2345"), or null. */
export function joinCodeFromHash(hash: string): string | null {
  let raw = hash.replace(/^#/, "");
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return raw.length > 32 ? null : normalizeClassCode(raw);
}

/** sessionStorage key of a join code opened while signed out: kept through sign-in / sign-up
 * (an hour at most), then the learner lands back on the join page. */
export const PENDING_JOIN_KEY = "speakup.pendingJoin";
const PENDING_JOIN_TTL_MS = 60 * 60 * 1000;
type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function savePendingJoin(store: KV, code: string, now: number = Date.now()): void {
  try {
    store.setItem(PENDING_JOIN_KEY, JSON.stringify({ code, at: now }));
  } catch {
    // storage full or blocked: the learner types the code again
  }
}

export function clearPendingJoin(store: KV): void {
  try {
    store.removeItem(PENDING_JOIN_KEY);
  } catch {
    // ignore
  }
}

/** Takes the saved join code (removing it): the join page to open after sign-in, or null
 * (none, too old, or not a code). */
export function takePendingJoinPath(store: KV, now: number = Date.now()): string | null {
  let raw: string | null = null;
  try {
    raw = store.getItem(PENDING_JOIN_KEY);
    store.removeItem(PENDING_JOIN_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { code?: unknown; at?: unknown };
    const code = typeof v.code === "string" ? normalizeClassCode(v.code) : null;
    if (!code || typeof v.at !== "number" || now - v.at > PENDING_JOIN_TTL_MS || v.at > now + 60_000) return null;
    return joinPath(code);
  } catch {
    return null;
  }
}

/** A band estimate as shown in the class table ("6.5"), or null for none. */
export function bandText(band: number | null | undefined): string | null {
  return band == null || band <= 0 ? null : band.toFixed(1);
}

/** Days until an ISO date (rounded up; 0 = today or past). */
export function daysUntil(iso: string, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 86_400_000));
}

/** Whether a learner counts as inactive for the teacher table: no practice in 7 days. */
export function isInactive(lastActiveAt: string | null, now: number = Date.now()): boolean {
  return !lastActiveAt || now - new Date(lastActiveAt).getTime() > 7 * 86_400_000;
}

/** The members sorted for the teacher: most recently active first, never-active last, then by
 * e-mail (stable for equal times). */
export function sortMembers<T extends { lastActiveAt: string | null; email: string }>(members: readonly T[]): T[] {
  return [...members].sort((a, b) => {
    const ta = a.lastActiveAt ? new Date(a.lastActiveAt).getTime() : -Infinity;
    const tb = b.lastActiveAt ? new Date(b.lastActiveAt).getTime() : -Infinity;
    if (ta !== tb) return tb - ta;
    return a.email.localeCompare(b.email);
  });
}
