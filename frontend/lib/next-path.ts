// The "next" page after signing in (CLS-002 F7: a Zalo homework link opened while signed out).
// Only a same-origin path is accepted: it starts with exactly one "/", has no scheme, no
// backslash, no control or space characters, resolves to the same origin, and is a page that
// keepAsNext() sends to sign-in (an assignment page); anything else goes to the default page. No @/ imports
// (scripts/next-path.test.mjs loads it in node).

const BASE = "https://speakup.invalid";

/** raw as a safe in-app path ("/assignments/…?x=1"), or null when it is not one. */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 300) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (raw.includes("\\")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f]/.test(raw)) return null;
  if (/^\/[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  const path = url.pathname + url.search + url.hash;
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  // The auth pages themselves never come back as "next" (no loop).
  if (/^\/(login|register)(\/|\?|#|$)/.test(path)) return null;
  // Only the pages that are sent to sign-in with a next (keepAsNext) come back.
  if (!keepAsNext(url.pathname)) return null;
  return path;
}

/** The safe "next" path of a location.search ("?next=…"). */
export function nextFromSearch(search: string): string | null {
  return safeNextPath(new URLSearchParams(search).get("next"));
}

/** /login (or /register) with the next path, when there is a safe one. */
export function authPathWithNext(page: "/login" | "/register", next: string | null): string {
  const safe = safeNextPath(next);
  return safe ? `${page}?next=${encodeURIComponent(safe)}` : page;
}

/** Pages a signed-out visitor is sent back to after signing in (others go to the dashboard). */
export function keepAsNext(pathname: string): boolean {
  return /^\/assignments\/[0-9a-f-]{36}$/i.test(pathname);
}
