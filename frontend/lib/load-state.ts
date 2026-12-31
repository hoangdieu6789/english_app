// What a summary number shows while its request is loading, failed or done.
// A failed request must never read as "no streak yet" / "not yet": that tells a learner
// with real progress that they have none. Pure, so it is tested in node.

export type LoadState = "loading" | "failed" | "empty" | "value";

/**
 * `data` is the query data (undefined until the first success), `isError` the query error flag,
 * `n` the number picked from the data (streak, band, floor). Data from an earlier success
 * still wins over a later failed refetch.
 */
export function loadState(data: unknown, isError: boolean, n: number | null | undefined): LoadState {
  if (data === undefined || data === null) return isError ? "failed" : "loading";
  return n != null && n > 0 ? "value" : "empty";
}

/** Placeholder shown instead of a number when the request failed. */
export const NO_DATA = "—";

export type ShellState = "loading" | "ready" | "signed-out";

/**
 * What the app shell does with GET /auth/me (`data`, `isError` of the query). The user from an
 * earlier success wins over a failed refetch: the refetch on window focus can fail because the
 * network is not back yet after sleep, and that must not sign the learner out. A real end of the
 * session (401 after the refresh) is sent to /login by lib/http.ts with a full page load. Only a
 * first load that fails ("signed-out") goes to /login from the shell.
 */
export function shellState(data: unknown, isError: boolean): ShellState {
  if (data !== undefined && data !== null) return "ready";
  return isError ? "signed-out" : "loading";
}
