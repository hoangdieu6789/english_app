// New-password byte limit (lib/password.ts), the same 72 bytes as the backend (bcrypt).
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_PASSWORD_BYTES, passwordBytes, passwordTooLong } from "../lib/password.ts";
import { auth as vi } from "../lib/i18n/messages/vi/auth.ts";
import { auth as en } from "../lib/i18n/messages/en/auth.ts";

test("72 bytes is the limit", () => {
  assert.equal(MAX_PASSWORD_BYTES, 72);
  assert.equal(passwordTooLong("a".repeat(72)), false);
  assert.equal(passwordTooLong("a".repeat(73)), true);
});

test("counts UTF-8 bytes, not characters", () => {
  assert.equal(passwordBytes("ệ"), 3);
  assert.equal(passwordBytes("😀"), 4);
  assert.equal(passwordTooLong("ệ".repeat(24)), false); // 72 bytes
  assert.equal(passwordTooLong("ệ".repeat(25)), true); // 25 letters, 75 bytes
});

test("the message exists in both languages with the {max} slot", () => {
  for (const m of [vi, en]) assert.match(m["auth.error.passwordTooLong"], /\{max\}/);
  assert.notEqual(vi["auth.error.passwordTooLong"], en["auth.error.passwordTooLong"]);
});
