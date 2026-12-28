// Invite links (lib/invite-link.ts): the token is read from the fragment only.
// Run: node --test scripts/invite-link.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { inviteFromHash, urlWithoutHash } from "../lib/invite-link.ts";

const TOK = "3f9c1d2e7a4b5c6d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d";

test("reads #invite=<token>", () => {
  assert.equal(inviteFromHash(`#invite=${TOK}`), TOK);
  assert.equal(inviteFromHash(`invite=${TOK}`), TOK);
  assert.equal(inviteFromHash(`#lang=vi&invite=${TOK}`), TOK);
});

test("no or odd token: empty", () => {
  for (const h of ["", "#", "#invite=", "#other=1", "#invite=<script>", "#invite=a%20b", `#invite=${"a".repeat(129)}`]) {
    assert.equal(inviteFromHash(h), "", h);
  }
});

test("the address bar keeps path and query, drops the fragment", () => {
  assert.equal(urlWithoutHash("/register", ""), "/register");
  assert.equal(urlWithoutHash("/register", "?lang=vi"), "/register?lang=vi");
});
