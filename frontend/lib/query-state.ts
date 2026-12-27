// What a page shows for one React Query query. Pure (no @/ imports), tested in node
// (scripts/query-state.test.mjs).
//
// Why not `isError && !data`: in React Query v5 a query that never loaded goes back to
// status "pending" while it refetches, so isError turns false during the retry and the error
// state (and its focused "Try again" button) would unmount, showing a skeleton instead.
// errorUpdatedAt stays set, so a failed-and-retrying query is still "failed" here.

export type QueryLike = {
  data: unknown;
  isError: boolean;
  isLoading: boolean;
  isFetching: boolean;
  errorUpdatedAt: number;
};

export type QueryView = {
  /** No data and the last attempt failed (also while "Try again" is running). Show ErrorState. */
  failed: boolean;
  /** "Try again" is running: spinner on the button, keep the error state on screen. */
  retrying: boolean;
  /** First load, nothing failed yet: show the skeleton. */
  loading: boolean;
};

export function queryView(q: QueryLike): QueryView {
  const failed = q.data === undefined && (q.isError || q.errorUpdatedAt > 0);
  return { failed, retrying: failed && q.isFetching, loading: !failed && q.isLoading };
}

/** The HTTP status carried by an API error (lib/http.ts errorFrom), if any. */
export function httpStatus(error: unknown): number | undefined {
  const s = (error as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : undefined;
}

/** A 4xx that will not change on retry (bad id, not found, forbidden...). 408 and 429 can. */
export function isClientError(error: unknown): boolean {
  const s = httpStatus(error);
  return s !== undefined && s >= 400 && s < 500 && s !== 408 && s !== 429;
}

/** Default query retry: once, and never for a client error. */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  return !isClientError(error) && failureCount < 1;
}
