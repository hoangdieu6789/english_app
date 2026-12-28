// The "next" page after sign-in (lib/next-path.ts, CLS-002 F7): only same-origin paths with one
// leading slash, no scheme, no backslash, no control characters.
// Run: node --experimental-strip-types --test scripts/next-path.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { authPathWithNext, keepAsNext, nextFromSearch, safeNextPath } from "../lib/next-path.ts";

const A = "/assignments/0b6f5a52-3c2e-4a8e-9d6e-1f2a3b4c5d6e";

test("in-app paths are kept (query and fragment too)", () => {
  assert.equal(safeNextPath(A), A);
  assert.equal(safeNextPath("/practice?assignment=x&item=2"), "/practice?assignment=x&item=2");
  assert.equal(safeNextPath("/join#ABCD2345"), "/join#ABCD2345");
});

test("other origins, schemes, backslashes and controls are refused", () => {
  for (const bad of [
    null,
    "",
    "assignments/x",
    "//evil.example/x",
    "///evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "/%5C%5Cevil.example".replace("%5C%5C", "\\\\"),
    "https://evil.example/x",
    "javascript:alert(1)",
    "/javascript:alert(1)",
    "/ x",
    "/x\ny",
    "/x\u0000",
    "\t/x",
    "/" + "a".repeat(400),
    "/login?next=/x",
    "/register",
  ]) {
    assert.equal(safeNextPath(bad), null, String(bad));
  }
});

test("percent-encoded slashes stay a path on the same origin", () => {
  assert.equal(safeNextPath("/%2F%2Fevil.example"), "/%2F%2Fevil.example");
});

test("search and auth links", () => {
  assert.equal(nextFromSearch("?next=" + encodeURIComponent(A)), A);
  assert.equal(nextFromSearch("?next=//evil.example"), null);
  assert.equal(nextFromSearch(""), null);
  assert.equal(authPathWithNext("/login", A), "/login?next=" + encodeURIComponent(A));
  assert.equal(authPathWithNext("/register", "https://evil.example"), "/register");
  assert.equal(authPathWithNext("/login", null), "/login");
});

test("only assignment pages come back after sign-in", () => {
  assert.ok(keepAsNext(A));
  assert.ok(!keepAsNext("/dashboard"));
  assert.ok(!keepAsNext("/assignments"));
  assert.ok(!keepAsNext(A + "/x"));
});
