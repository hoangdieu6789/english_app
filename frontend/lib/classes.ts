// Teachers and classes (SUB-001 P4): pure helpers shared by the teacher pages, the join page
// and Settings. No @/ imports, so scripts/classes.test.mjs can load it in node.

/** Version of the consent text shown before joining (backend service.ClassConsentVersion).
 * Bump both when the text (classes.consent.*) changes. */
export const CLASS_CONSENT_VERSION = "2026-12-class-v1";

/** What a teacher sees about a member (the API answers the same list in `shares`). Never
 * audio, transcripts or single answers. */
export const CLASS_SHARED = ["streak", "attempts", "scores", "bandEstimate", "lastActive"] as const;

const CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;

/** A typed class code in the API's form: upper case, no spaces or dashes ("abcd-2345" →
 * "ABCD2345"); null when it cannot be a code (8 of A-Z 2-9 without I, O, 0, 1). */
export function normalizeClassCode(raw: string): string | null {
  const code = raw.replace(/[\s-]/g, "").toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

/** "ABCD2345" → "ABCD-2345" for reading aloud / copying by hand. */
export function formatClassCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** The in-app join page of a code. */
export function joinPath(code: string): string {
  return `/join/${encodeURIComponent(code)}`;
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
