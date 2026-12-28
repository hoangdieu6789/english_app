// Invite links carry the token in the URL fragment: /register#invite=<token>. Browsers never
// send the fragment to any server (no access, proxy or ingress log sees it); the register page
// reads it here, removes it from the address bar, and sends it in a POST body only.
// Pure (no @/ imports), so scripts/invite-link.test.mjs can load it in node.

/** The invite token in a location.hash ("#invite=abc", "#x=1&invite=abc"), or "". */
export function inviteFromHash(hash: string): string {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = (params.get("invite") ?? "").trim();
  // Tokens are 64 hex characters today; accept a little more, never anything odd or huge.
  return /^[A-Za-z0-9_-]{1,128}$/.test(token) ? token : "";
}

/** The URL to show once the token is read: the same path and query, no fragment. */
export function urlWithoutHash(pathname: string, search: string): string {
  return pathname + search;
}
