// Teachers and classes (lib/classes.ts, SUB-001 P4): code normalisation (same rule as the
// API), join path, consent version, member sorting and display helpers; the message files say
// what the teacher sees and never sees.
// Run: node --test scripts/classes.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bandText,
  CLASS_CONSENT_VERSION,
  CLASS_NAME_MAX,
  CLASS_SHARED,
  classNameLength,
  classNameTooLong,
  clearPendingJoin,
  daysUntil,
  formatClassCode,
  isInactive,
  joinCodeFromHash,
  joinPath,
  normalizeClassCode,
  PENDING_JOIN_KEY,
  reloadJoinWithCode,
  savePendingJoin,
  sortMembers,
  takePendingJoinPath,
} from "../lib/classes.ts";

const root = new URL("..", import.meta.url).pathname;

test("class codes: the API's alphabet, case and dashes ignored", () => {
  assert.equal(normalizeClassCode("abcd-2345"), "ABCD2345");
  assert.equal(normalizeClassCode(" ab cd 23 45 "), "ABCD2345");
  for (const bad of ["", "ABCD234", "ABCD23456", "ABCDI234", "ABCDO234", "ABCD0234", "ABCD1234", "ABCD_234", "ÁBCD2345", "../admin"]) {
    assert.equal(normalizeClassCode(bad), null, bad);
  }
  assert.equal(formatClassCode("ABCD2345"), "ABCD-2345");
  assert.equal(joinPath("ABCD2345"), "/join#ABCD2345", "the code rides in the fragment");
});

test("join links: the code from the fragment, like the API's rule", () => {
  assert.equal(joinCodeFromHash("#ABCD2345"), "ABCD2345");
  assert.equal(joinCodeFromHash("#abcd-2345"), "ABCD2345");
  assert.equal(joinCodeFromHash("#abcd%2D2345"), "ABCD2345");
  for (const bad of ["", "#", "#ABCD1234", "#%E0%A4%A", "#" + "A".repeat(40), "#invite=abc"]) assert.equal(joinCodeFromHash(bad), null, bad);
});

test("a join code opened while signed out survives sign-in once, for an hour", () => {
  const mem = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
  };
  const now = Date.parse("2026-12-28T10:00:00Z");
  const s = mem();
  assert.equal(takePendingJoinPath(s, now), null, "nothing saved");
  savePendingJoin(s, "ABCD2345", now);
  assert.equal(takePendingJoinPath(s, now + 10 * 60_000), "/join#ABCD2345");
  assert.equal(takePendingJoinPath(s, now + 10 * 60_000), null, "taken once");
  savePendingJoin(s, "ABCD2345", now);
  assert.equal(takePendingJoinPath(s, now + 61 * 60_000), null, "older than an hour");
  assert.equal(s.m.has(PENDING_JOIN_KEY), false, "an old one is removed too");
  savePendingJoin(s, "ABCD2345", now);
  clearPendingJoin(s);
  assert.equal(takePendingJoinPath(s, now), null, "cleared once joined");
  for (const raw of ["not json", '{"code":"ABCD1234","at":0}', '{"code":5,"at":1}', '{"code":"ABCD2345"}']) {
    s.setItem(PENDING_JOIN_KEY, raw);
    assert.equal(takePendingJoinPath(s, now), null, raw);
  }
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
  savePendingJoin(broken, "ABCD2345", now);
  assert.equal(takePendingJoinPath(broken, now), null, "blocked storage never throws");
});

test("consent v3 lists the e-mail, the join date (v2) and class homework results (CLS-002)", () => {
  assert.equal(CLASS_CONSENT_VERSION, "2026-12-class-v3");
  assert.ok(CLASS_SHARED.includes("email") && CLASS_SHARED.includes("joined"));
  for (const k of ["homeworkDone", "homeworkBands", "homeworkWords"]) assert.ok(CLASS_SHARED.includes(k), k);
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

test("consent_outdated: Reload puts the code back in the fragment, then reloads the page (round 3)", () => {
  const calls = [];
  const win = {
    history: { state: { k: 1 }, replaceState: (st, _t, url) => calls.push(["replace", st, url]) },
    location: { reload: () => calls.push(["reload"]) },
  };
  reloadJoinWithCode("ABCD2345", win);
  assert.deepEqual(calls, [["replace", { k: 1 }, "/join#ABCD2345"], ["reload"]]);
  // After the load the page reads the same code again.
  assert.equal(joinCodeFromHash("#ABCD2345"), "ABCD2345");
  const view = readFileSync(root + "components/classes/join-view.tsx", "utf8");
  assert.match(view, /consent_outdated[\s\S]*reloadJoinWithCode\(c, window\)/);
  for (const lang of ["en", "vi"]) {
    const m = readFileSync(root + `lib/i18n/messages/${lang}/classes.ts`, "utf8");
    assert.match(m, /"join\.outdated\.reload":/);
  }
});

test("class name length: code points after collapsing spaces, like the API (Go runes)", () => {
  assert.equal(CLASS_NAME_MAX, 80);
  assert.equal(classNameLength("🎓"), 1); // 2 UTF-16 units
  assert.equal(classNameLength("👨\u200d👩\u200d👧"), 5); // 8 UTF-16 units
  assert.equal(classNameLength("  IELTS \n  7.0 "), 9);
  // 80 emoji = 160 UTF-16 units: the API accepts it, so the form must too.
  const emoji80 = "🎓".repeat(80);
  assert.equal(emoji80.length, 160);
  assert.equal(classNameTooLong(emoji80), false);
  assert.equal(classNameTooLong("🎓".repeat(81)), true);
  assert.equal(classNameTooLong("ă".repeat(80)), false);
  assert.equal(classNameTooLong("a".repeat(81)), true);
  // The inputs no longer cut at 80 UTF-16 units.
  for (const f of ["app/teacher/page.tsx", "app/teacher/classes/[id]/page.tsx"]) {
    const src = readFileSync(root + f, "utf8");
    assert.ok(!src.includes("maxLength={80}"), f);
    assert.ok(src.includes("classNameTooLong(name)"), f);
  }
});
