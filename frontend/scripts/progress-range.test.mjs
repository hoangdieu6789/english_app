// Progress chart range (lib/progress-range.ts). Run: npm run test:progress
import { test } from "node:test";
import assert from "node:assert/strict";
import { chartRange } from "../lib/progress-range.ts";

const p = (start, accuracy) => ({ start, accuracy, fluency: accuracy + 1 });

test("no practice: no chart", () => {
  assert.equal(chartRange("2026-11-04", "", [], []), null);
});

test("2 days of practice: 2 daily points", () => {
  const r = chartRange("2026-11-04", "2026-11-03", [p("2026-11-03", 90), p("2026-11-04", 95)], []);
  assert.equal(r.unit, "day");
  assert.deepEqual(r.keys, ["2026-11-03", "2026-11-04"]);
  assert.deepEqual(r.accuracy, [90, 95]);
});

test("first day today: 1 point", () => {
  const r = chartRange("2026-11-04", "2026-11-04", [p("2026-11-04", 80)], []);
  assert.deepEqual(r.keys, ["2026-11-04"]);
});

test("14 days: daily with gaps; 15 days: weekly", () => {
  const d = chartRange("2026-11-14", "2026-11-01", [p("2026-11-01", 70), p("2026-11-14", 90)], []);
  assert.equal(d.unit, "day");
  assert.equal(d.keys.length, 14);
  assert.equal(d.accuracy[1], null);
  const w = chartRange("2026-11-15", "2026-11-01", [], [p("2026-10-26", 70), p("2026-11-09", 90)]);
  assert.equal(w.unit, "week");
  assert.deepEqual(w.keys, ["2026-10-26", "2026-11-02", "2026-11-09"]);
  assert.deepEqual(w.accuracy, [70, null, 90]);
});

test("months of practice: at most 10 latest weeks", () => {
  const w = chartRange("2026-11-04", "2026-03-01", [], [p("2026-11-02", 88)]);
  assert.equal(w.unit, "week");
  assert.equal(w.keys.length, 10);
  assert.equal(w.keys[0], "2026-08-31");
  assert.equal(w.keys[9], "2026-11-02");
  assert.equal(w.accuracy[9], 88);
});

// Header streak chip / account band line (lib/load-state.ts, used by components/app-shell.tsx).
import { loadState, NO_DATA, shellState } from "../lib/load-state.ts";

test("streak/band: a failed request is 'failed', never 'empty' (no 'No streak yet')", () => {
  assert.equal(loadState(undefined, true, 0), "failed");
  assert.equal(loadState(undefined, false, 0), "loading");
  assert.equal(loadState({ streak: 0 }, false, 0), "empty");
  assert.equal(loadState({ streak: 30 }, false, 30), "value");
  // Data from an earlier success still wins over a failed refetch.
  assert.equal(loadState({ streak: 30 }, true, 30), "value");
  assert.equal(NO_DATA, "—");
});

test("app shell: a failed /auth/me refetch keeps the signed-in user (no /login on a focus refetch after sleep)", () => {
  const me = { id: "u1", email: "a@b.c", lang: "vi" };
  assert.equal(shellState(undefined, false), "loading");
  assert.equal(shellState(me, false), "ready");
  // React Query keeps data with isError after a failed background refetch.
  assert.equal(shellState(me, true), "ready", "never signed out by a network blip");
  // No user yet and the first load failed: the shell sends to /login (a 401 is also sent there by lib/http.ts).
  assert.equal(shellState(undefined, true), "signed-out");
  assert.equal(shellState(null, true), "signed-out");
});
