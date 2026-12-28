// Teachers and classes (lib/classes.ts, SUB-001 P4): code normalisation (same rule as the
// API), join path, consent version, member sorting and display helpers; the message files say
// what the teacher sees and never sees.
// Run: node --test scripts/classes.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bandText, CLASS_CONSENT_VERSION, CLASS_SHARED, daysUntil, formatClassCode, isInactive, joinPath, normalizeClassCode, sortMembers } from "../lib/classes.ts";

const root = new URL("..", import.meta.url).pathname;

test("class codes: the API's alphabet, case and dashes ignored", () => {
  assert.equal(normalizeClassCode("abcd-2345"), "ABCD2345");
  assert.equal(normalizeClassCode(" ab cd 23 45 "), "ABCD2345");
  for (const bad of ["", "ABCD234", "ABCD23456", "ABCDI234", "ABCDO234", "ABCD0234", "ABCD1234", "ABCD_234", "ÁBCD2345", "../admin"]) {
    assert.equal(normalizeClassCode(bad), null, bad);
  }
  assert.equal(formatClassCode("ABCD2345"), "ABCD-2345");
  assert.equal(joinPath("ABCD2345"), "/join/ABCD2345");
});

test("consent version and shared fields match the backend", () => {
  const svc = readFileSync(`${root}../backend/internal/service/class_service.go`, "utf8");
  assert.match(svc, new RegExp(`ClassConsentVersion = "${CLASS_CONSENT_VERSION}"`));
  const dto = readFileSync(`${root}../backend/internal/handler/dto_class.go`, "utf8");
  const shared = dto.match(/classSharedFields = \[\]string\{([^}]*)\}/)[1].match(/"([^"]+)"/g).map((s) => s.slice(1, -1));
  assert.deepEqual([...CLASS_SHARED], shared);
});

test("every shared field and the privacy lines are translated (vi, en)", () => {
  for (const lang of ["vi", "en"]) {
    const src = readFileSync(`${root}lib/i18n/messages/${lang}/classes.ts`, "utf8");
    for (const k of CLASS_SHARED) assert.match(src, new RegExp(`"classes\\.share\\.${k}":`), `${lang} ${k}`);
    assert.match(src, /"classes\.privacy\.never":/);
    assert.match(src, /"classes\.privacy\.since":/);
  }
});

test("band and inactivity helpers", () => {
  assert.equal(bandText(6.5), "6.5");
  assert.equal(bandText(7), "7.0");
  assert.equal(bandText(null), null);
  assert.equal(bandText(0), null);
  const now = Date.parse("2026-12-28T00:00:00Z");
  assert.equal(isInactive(null, now), true);
  assert.equal(isInactive("2026-12-27T00:00:00Z", now), false);
  assert.equal(isInactive("2026-12-20T00:00:00Z", now), true);
  assert.equal(daysUntil("2027-01-03T12:00:00Z", now), 7);
  assert.equal(daysUntil("2026-12-01T00:00:00Z", now), 0);
});

test("members: most recently active first, never active last, ties by e-mail", () => {
  const m = [
    { email: "c@x", lastActiveAt: null },
    { email: "b@x", lastActiveAt: "2026-12-20T00:00:00Z" },
    { email: "a@x", lastActiveAt: null },
    { email: "d@x", lastActiveAt: "2026-12-27T00:00:00Z" },
  ];
  assert.deepEqual(sortMembers(m).map((x) => x.email), ["d@x", "b@x", "a@x", "c@x"]);
  assert.equal(m[0].email, "c@x", "input not mutated");
});

test("the teacher table and API types have no audio or transcript field", () => {
  const api = readFileSync(`${root}lib/classes-api.ts`, "utf8");
  const summary = api.match(/export type MemberSummary = \{([\s\S]*?)\};/)[1];
  for (const bad of ["audio", "transcript", "recogn", "reference", "url", "word", "phoneme"]) assert.doesNotMatch(summary.toLowerCase(), new RegExp(bad), bad);
});
