// The first-load budget logic of scripts/size-check.mjs (the check itself needs a `next build`).
// Run: node --test scripts/size-check.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { budgetsFrom, overBudget } from "./size-check.mjs";

test("budgets are 5% above the build, rounded up; '*' is the biggest", () => {
  const b = budgetsFrom([
    { route: "/practice", gzKB: 247.1 },
    { route: "/(auth)/login", gzKB: 204.7 },
  ]);
  assert.deepEqual(b, { "/practice": 260, "/(auth)/login": 215, "*": 260 });
});

test("a route over its budget fails; a new route uses '*'", () => {
  const budgets = { "/practice": 260, "*": 260 };
  assert.deepEqual(overBudget([{ route: "/practice", gzKB: 259.9 }], budgets), []);
  assert.deepEqual(overBudget([{ route: "/practice", gzKB: 260.1 }], budgets), [{ route: "/practice", gzKB: 260.1, budget: 260 }]);
  assert.deepEqual(overBudget([{ route: "/new", gzKB: 200 }], budgets), []);
  assert.equal(overBudget([{ route: "/new", gzKB: 270 }], budgets).length, 1);
});

test("the committed budget file covers the main routes", () => {
  const budgets = JSON.parse(readFileSync(new URL("./size-budget.json", import.meta.url), "utf8"));
  for (const r of ["/(auth)/login", "/dashboard", "/practice", "/sounds", "*"]) assert.equal(typeof budgets[r], "number", r);
});
