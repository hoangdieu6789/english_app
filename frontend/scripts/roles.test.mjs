// Admin roles (lib/roles.ts): the console's show/hide rules match the API's.
// Run: node --test scripts/roles.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { actBlock, ASSIGNABLE_ROLES, canSetRoles, canTeach, isStaff } from "../lib/roles.ts";

test("only owners and admins see the console", () => {
  assert.equal(isStaff("owner"), true);
  assert.equal(isStaff("admin"), true);
  for (const r of ["learner", "teacher", "", undefined, "OWNER", "superuser"]) assert.equal(isStaff(r), false, String(r));
});

test("teacher pages: teacher and owner only (an admin is not a teacher)", () => {
  assert.equal(canTeach("teacher"), true);
  assert.equal(canTeach("owner"), true);
  for (const r of ["admin", "learner", "", undefined, "TEACHER"]) assert.equal(canTeach(r), false, String(r));
});

test("only the owner sets roles; owner is never assignable", () => {
  assert.equal(canSetRoles("owner"), true);
  assert.equal(canSetRoles("admin"), false);
  assert.deepEqual([...ASSIGNABLE_ROLES], ["learner", "teacher", "admin"]);
});

test("act rules: never yourself, only users ranked below you", () => {
  const cases = [
    ["owner", "admin", "", false],
    ["owner", "learner", "", false],
    ["owner", "owner", "rank", false],
    ["owner", "owner", "self", true],
    ["admin", "learner", "", false],
    ["admin", "teacher", "", false],
    ["admin", "admin", "rank", false],
    ["admin", "owner", "rank", false],
    ["admin", "admin", "self", true],
    ["learner", "learner", "rank", false],
    [undefined, "learner", "rank", false],
  ];
  for (const [actor, target, want, self] of cases) {
    assert.equal(actBlock(actor, "me", target, self ? "me" : "other"), want, `${actor} on ${target} self=${self}`);
  }
});
