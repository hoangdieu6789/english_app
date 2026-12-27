// Page states for a query (lib/query-state.ts).
// Run: node --experimental-strip-types --test scripts/query-state.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isClientError, queryView, shouldRetryQuery } from "../lib/query-state.ts";

const base = { data: undefined, isError: false, isLoading: false, isFetching: false, errorUpdatedAt: 0 };

test("first load: loading, not failed", () => {
  assert.deepEqual(queryView({ ...base, isLoading: true, isFetching: true }), { failed: false, retrying: false, loading: true });
});

test("failed: error state, not retrying", () => {
  assert.deepEqual(queryView({ ...base, isError: true, errorUpdatedAt: 5 }), { failed: true, retrying: false, loading: false });
});

test("Try again on a never-loaded query (v5: back to pending) stays failed and retrying", () => {
  // status "pending" + fetching again: isError false, isLoading true, but errorUpdatedAt is set.
  const v = queryView({ ...base, isLoading: true, isFetching: true, errorUpdatedAt: 5 });
  assert.deepEqual(v, { failed: true, retrying: true, loading: false });
});

test("retry succeeded: data wins", () => {
  assert.deepEqual(queryView({ ...base, data: { a: 1 }, errorUpdatedAt: 5 }), { failed: false, retrying: false, loading: false });
});

test("a failed background refetch keeps the old data on screen", () => {
  assert.equal(queryView({ ...base, data: [], isError: true, errorUpdatedAt: 9 }).failed, false);
});

test("disabled query that never ran: nothing to show", () => {
  assert.deepEqual(queryView(base), { failed: false, retrying: false, loading: false });
});

test("client errors: 4xx except 408 and 429", () => {
  for (const s of [400, 401, 403, 404, 422]) assert.equal(isClientError({ status: s }), true, String(s));
  for (const s of [408, 429, 500, 502, 503]) assert.equal(isClientError({ status: s }), false, String(s));
  assert.equal(isClientError(new Error("network")), false);
  assert.equal(isClientError(null), false);
  assert.equal(isClientError({ status: "404" }), false);
});

test("default retry: once for network/5xx/408/429, never for other 4xx", () => {
  assert.equal(shouldRetryQuery(0, new Error("Failed to fetch")), true);
  assert.equal(shouldRetryQuery(1, new Error("Failed to fetch")), false);
  assert.equal(shouldRetryQuery(0, { status: 500 }), true);
  assert.equal(shouldRetryQuery(0, { status: 429 }), true);
  assert.equal(shouldRetryQuery(0, { status: 408 }), true);
  assert.equal(shouldRetryQuery(0, { status: 404 }), false);
  assert.equal(shouldRetryQuery(0, { status: 400 }), false);
});

// A numeric `retry: N` on a query would retry 4xx answers again (bad id, not found...);
// queries use the app default (lib/react-query-provider.tsx) or a function that keeps
// isClientError() non-retried. `retry: false` (no retry at all) is fine.
test("no query or mutation overrides the default with a numeric retry", () => {
  const root = new URL("..", import.meta.url).pathname;
  const offenders = [];
  const walk = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(e.name)) {
        readFileSync(join(root, rel), "utf8").split("\n").forEach((line, i) => {
          if (/\bretry:\s*(\d|true\b)/.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
      }
    }
  };
  for (const dir of ["app", "components", "lib"]) walk(dir);
  assert.deepEqual(offenders, []);
});
