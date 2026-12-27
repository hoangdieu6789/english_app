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
