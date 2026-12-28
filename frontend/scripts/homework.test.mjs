// Class homework (lib/homework.ts, CLS-002): due dates, word list split, Zalo message, practice
// links, item picking, statuses, seat prices; the API types and teacher components have no
// audio / transcript field; every message key is in vi and en.
// Run: node --test scripts/homework.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HOMEWORK_MAX_TRIES,
  NOTE_MAX,
  WORDS_MAX,
  WORDS_MIN,
  bandLabel,
  daysLeft,
  defaultDueAt,
  fromLocalInput,
  homeworkFromSearch,
  homeworkPracticePath,
  nextOpenItem,
  noteLength,
  pickItem,
  poolPercent,
  seatPrice,
  sortHomeworkMembers,
  sortLearnerAssignments,
  splitWords,
  toLocalInput,
  wordPassed,
  zaloMessage,
  classPoolReason,
  triesByPosition,
} from "../lib/homework.ts";

const root = new URL("..", import.meta.url).pathname;
const go = (f) => readFileSync(`${root}../backend/internal/${f}`, "utf8");

test("limits match the backend", () => {
  const svc = go("service/homework_service.go");
  assert.match(svc, new RegExp(`AssignmentMaxTries\\s+= ${HOMEWORK_MAX_TRIES}\\b`));
  assert.match(svc, new RegExp(`AssignmentMinWords\\s+= ${WORDS_MIN}\\b`));
  assert.match(svc, new RegExp(`AssignmentMaxWords\\s+= ${WORDS_MAX}\\b`));
  assert.match(svc, new RegExp(`AssignmentMaxNote\\s+= ${NOTE_MAX}\\b`));
  const seats = go("service/seat_service.go");
  assert.match(seats, /SeatPriceMonth\s+= 49000/);
  assert.match(seats, /SeatPrice3Months\s+= 129000/);
  assert.match(seats, /SeatPriceFounding\s+= 35000/);
});

test("default due: 7 days later at 23:59 local time", () => {
  const d = defaultDueAt(new Date(2026, 11, 28, 22, 30));
  assert.equal(d.getFullYear(), 2027);
  assert.equal(d.getMonth(), 0);
  assert.equal(d.getDate(), 4);
  assert.equal(d.getHours(), 23);
  assert.equal(d.getMinutes(), 59);
  assert.equal(toLocalInput(d), "2027-01-04T23:59");
  assert.equal(fromLocalInput("2027-01-04T23:59"), d.toISOString());
  assert.equal(fromLocalInput(""), null);
  assert.equal(fromLocalInput("nope"), null);
});

test("word lists split like the API; note length counts code points", () => {
  assert.deepEqual(splitWords(" study,studies\nenvironment;\r\n  , protect "), ["study", "studies", "environment", "protect"]);
  assert.equal(noteLength(" 🎓 ố "), 3);
});

test("Zalo message: vi template, title, date, link", () => {
  const vi = readFileSync(`${root}lib/i18n/messages/vi/homework.ts`, "utf8").match(/"assign\.zalo": "([^"]+)"/)[1];
  const msg = zaloMessage(vi, "Describe a place", "T6, 10/01 23:59", "https://app.example/assignments/abc");
  assert.equal(msg, "📚 Bài tập Speaking: Describe a place. Hạn: T6, 10/01 23:59. Làm tại: https://app.example/assignments/abc");
  // A title that ends with punctuation gets no second full stop (round-1 review).
  for (const title of ["Tuần 3…", "Go!", "Why?", "Bài 2."]) {
    const m = zaloMessage(vi, title, "T6", "L");
    assert.ok(m.includes(`${title} Hạn: T6`), m);
    assert.doesNotMatch(m, /[.!?…]\. Hạn/u);
  }
  const en = readFileSync(`${root}lib/i18n/messages/en/homework.ts`, "utf8").match(/"assign\.zalo": "([^"]+)"/)[1];
  assert.ok(zaloMessage(en, "  Week 3!  ", "Fri", "L").includes("Week 3! Due: Fri"));
});

test("homework tries per question and the class-pool reasons", () => {
  assert.deepEqual(triesByPosition([{ position: 0, triesLeft: 2 }, { position: 2, triesLeft: 0 }], [0, 1, 2]), [2, 0, 0]);
  assert.ok(classPoolReason("class_pool_empty") && classPoolReason("class_pool_daily"));
  assert.ok(!classPoolReason("plan_limit") && !classPoolReason(undefined));
});

test("vi copy uses Vietnamese for the Zalo button", () => {
  const vi = readFileSync(`${root}lib/i18n/messages/vi/homework.ts`, "utf8");
  assert.match(vi, /"assign\.copyZalo": "Sao chép tin nhắn Zalo"/);
});

test("practice link and search parsing", () => {
  const id = "0b7c8a3e-1f2d-4c5b-9a8e-7d6c5b4a3f21";
  assert.equal(homeworkPracticePath(id), `/practice?assignment=${id}`);
  assert.equal(homeworkPracticePath(id, 2), `/practice?assignment=${id}&item=2`);
  assert.deepEqual(homeworkFromSearch(`?assignment=${id.toUpperCase()}&item=3`), { id, item: 3 });
  assert.deepEqual(homeworkFromSearch(`?assignment=${id}&item=99`), { id, item: null });
  assert.deepEqual(homeworkFromSearch(`?assignment=${id}&item=-1`), { id, item: null });
  assert.equal(homeworkFromSearch("?assignment=../../admin"), null);
  assert.equal(homeworkFromSearch(""), null);
});

test("pick the item to open and the next open one", () => {
  const items = [
    { position: 0, taskType: "part2", result: { lastAt: "x" }, triesLeft: 1 },
    { position: 1, taskType: "part3", result: null, triesLeft: 2 },
    { position: 2, taskType: "part3", result: null, triesLeft: 2 },
  ];
  assert.equal(pickItem(items, null).position, 1);
  assert.equal(pickItem(items, 0).position, 0);
  assert.equal(pickItem(items, 7).position, 1);
  assert.equal(pickItem([], null), null);
  const done = items.map((i) => ({ ...i, result: { lastAt: "x" }, triesLeft: 0 }));
  assert.equal(pickItem(done, null).position, 0);
  assert.equal(nextOpenItem(items, 1).position, 2);
  assert.equal(nextOpenItem(items, 2).position, 1);
  assert.equal(nextOpenItem(done, 0), null);
});

test("days left, band label, word pass, pool percent", () => {
  const now = new Date(2027, 0, 1, 10);
  assert.equal(daysLeft(new Date(2027, 0, 1, 23, 59).toISOString(), now), 0);
  assert.equal(daysLeft(new Date(2027, 0, 3, 1).toISOString(), now), 2);
  assert.equal(daysLeft(new Date(2026, 11, 31).toISOString(), now), -1);
  assert.equal(bandLabel(6), "6.0");
  assert.equal(bandLabel(5.5), "5.5");
  assert.equal(bandLabel(null), null);
  assert.equal(wordPassed(60), true);
  assert.equal(wordPassed(59), false);
  assert.equal(wordPassed(null), false);
  assert.equal(poolPercent(212, 450), 47);
  assert.equal(poolPercent(500, 450), 100);
  assert.equal(poolPercent(3, 0), 0);
});

test("seat prices match the backend rule", () => {
  assert.equal(seatPrice("manual_payment", 5, 1), 245000);
  assert.equal(seatPrice("manual_payment", 12, 3), 1548000);
  assert.equal(seatPrice("manual_payment", 5, 2), null);
  assert.equal(seatPrice("founding", 10, 12), 4200000);
  assert.equal(seatPrice("founding", 5, 13), null);
  assert.equal(seatPrice("trial", 10, 0), null);
});

test("sorting: teacher sees who has not started first; learner sees open, closest due first", () => {
  const m = sortHomeworkMembers([
    { status: "done", email: "a@x" },
    { status: "consent", email: "b@x" },
    { status: "not_started", email: "c@x" },
    { status: "late", email: "d@x" },
  ]);
  assert.deepEqual(m.map((x) => x.status), ["not_started", "late", "done", "consent"]);
  const l = sortLearnerAssignments([
    { id: "done", dueAt: "2027-01-05T00:00:00Z", closed: false, doneCount: 3, itemCount: 3 },
    { id: "later", dueAt: "2027-01-09T00:00:00Z", closed: false, doneCount: 0, itemCount: 3 },
    { id: "soon", dueAt: "2027-01-02T00:00:00Z", closed: false, doneCount: 1, itemCount: 3 },
    { id: "closed", dueAt: "2027-01-08T00:00:00Z", closed: true, doneCount: 0, itemCount: 3 },
  ]);
  assert.deepEqual(l.map((x) => x.id), ["soon", "later", "closed", "done"]);
});

test("the teacher's homework types and table hold no audio, transcript or feedback field", () => {
  const api = readFileSync(`${root}lib/homework-api.ts`, "utf8");
  const teacherTypes = api.slice(api.indexOf("export type HomeworkResult"), api.indexOf("export type AssignmentDetail")).replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
  for (const bad of ["audio", "transcript", "recogn", "feedback", "url", "phoneme", "text"]) assert.doesNotMatch(teacherTypes.toLowerCase(), new RegExp(bad), bad);
  const dto = go("handler/dto_homework.go");
  const goTypes = dto.slice(dto.indexOf("type homeworkCriteriaJSON"), dto.indexOf("type itemAverageJSON")).replace(/\/\/.*$/gm, "");
  for (const bad of ["audio", "transcript", "recogn", "feedback", "url", "phoneme"]) assert.doesNotMatch(goTypes.toLowerCase(), new RegExp(bad), bad);
});

test("every homework message key is in vi and en", () => {
  const keys = (lang) => [...readFileSync(`${root}lib/i18n/messages/${lang}/homework.ts`, "utf8").matchAll(/^\s+"([^"]+)":/gm)].map((m) => m[1]).sort();
  assert.deepEqual(keys("vi"), keys("en"));
  assert.ok(keys("en").length > 150);
});
