// Shared examiner-flow helpers (lib/ielts-flow/flow.ts, lib/ielts-flow/mock-answers.ts), used by
// the mock test and live practice. Run: npm run test:ielts-flow
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// lib/ielts-flow/*.ts import "./flow", "../mock-test", "../examiner" (no extension, like the app):
// resolve them to the .ts files.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if ((spec.startsWith(".") || spec.startsWith("file:")) && !spec.endsWith(".ts")) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

const F = await import("../lib/ielts-flow/flow.ts");
const A = await import("../lib/ielts-flow/mock-answers.ts");
const { buildPlan, PART2_TALK_SECONDS } = await import("../lib/mock-test.ts");

const rubric = (fc, lr, gra, pron) => ({
  criteria: [
    { id: "fluency_coherence", band: fc },
    { id: "lexical_resource", band: lr },
    { id: "grammatical_range_accuracy", band: gra },
  ],
  pronunciation: { assessed: true, band: pron },
});
const att = (id, gradingStatus = "done", extra = {}) => ({ id, gradingStatus, rubric: rubric(6, 6, 6, 6), recognizedText: "", ...extra });
const done = (id, extra = {}) => ({ state: "done", attempt: att(id, extra.gradingStatus ?? "done", extra.attempt), at: 1000, ...(extra.stale ? { stale: true } : {}) });
const pend = (id, stale) => ({ state: "done", attempt: att(id, "pending"), at: 1000, ...(stale ? { stale: true } : {}) });

test("timing constants are the ones both flows used", () => {
  assert.equal(F.POLL_LIMIT_MS, 180000);
  assert.equal(F.POLL_INTERVAL_MS, 3000);
  assert.equal(F.FOLLOWUP_WAIT_MS, 20000);
});

test("timeout resolves with null after the time", async () => {
  const t0 = Date.now();
  assert.equal(await F.timeout(20), null);
  assert.ok(Date.now() - t0 >= 15);
});

test("pending = done, AI still scoring, not stale; busy counts sending too", () => {
  assert.equal(F.isPendingAnswer(pend("a")), true);
  assert.equal(F.isPendingAnswer(pend("a", true)), false);
  assert.equal(F.isPendingAnswer(done("a")), false);
  assert.equal(F.isPendingAnswer({ state: "sending" }), false);
  assert.equal(F.isPendingAnswer({ state: "failed", error: "x" }), false);
  assert.equal(F.isBusyAnswer({ state: "sending" }, "sending"), true);
  assert.equal(F.isBusyAnswer(pend("a"), "sending"), false);
  assert.equal(F.isBusyAnswer(pend("a"), "grading"), true);
  assert.equal(F.isBusyAnswer({ state: "sending" }, "grading"), true);
  assert.equal(F.isBusyAnswer(pend("a", true), "grading"), false);
  assert.equal(F.isBusyAnswer(done("a"), "grading"), false);
});

test("pendingAttempts lists only the polled answers, with when and what is known", () => {
  const p = pend("p1");
  assert.deepEqual(F.pendingAttempts([{ state: "sending" }, p, pend("p2", true), done("d")]), [{ id: "p1", at: 1000, last: p.attempt }]);
});

test("settleAnswer puts the attempt back into its answer only, keeping other objects", () => {
  const a = pend("x");
  const b = pend("y");
  const graded = att("x");
  const out = F.settleAnswer(a, "x", graded, false);
  assert.notEqual(out, a);
  assert.deepEqual(out, { ...a, attempt: graded, stale: false });
  assert.equal(F.settleAnswer(b, "x", graded, false), b);
  const s = { state: "sending" };
  assert.equal(F.settleAnswer(s, "x", graded, false), s);
});

test("failedAnswer: message or fallback, quota on HTTP 429", () => {
  assert.deepEqual(F.failedAnswer(Object.assign(new Error("Daily limit"), { status: 429 }), "fb"), { state: "failed", error: "Daily limit", quota: true });
  assert.deepEqual(F.failedAnswer(Object.assign(new Error("boom"), { status: 500 }), "fb"), { state: "failed", error: "boom", quota: false });
  assert.deepEqual(F.failedAnswer({ status: 429 }, "fb"), { state: "failed", error: "fb", quota: true });
  assert.deepEqual(F.failedAnswer("x", "fb"), { state: "failed", error: "fb", quota: false });
});

test("pollAttempt: graded settles, pending goes on, expired pending turns stale", async () => {
  const p = { id: "a", at: 0, last: att("a", "pending") };
  const graded = att("a");
  assert.deepEqual(await F.pollAttempt(p, async () => graded, 1000), { attempt: graded, settled: true, stale: false });
  const still = att("a", "pending");
  assert.deepEqual(await F.pollAttempt(p, async () => still, 1000), { attempt: still, settled: false, stale: false });
  assert.deepEqual(await F.pollAttempt(p, async () => still, F.POLL_LIMIT_MS + 1), { attempt: still, settled: true, stale: true });
  // exactly at the limit is not expired yet (> not >=)
  assert.equal((await F.pollAttempt(p, async () => still, F.POLL_LIMIT_MS)).settled, false);
});

test("pollAttempt: a failed request throws before the limit, stops with what is known after it", async () => {
  const p = { id: "a", at: 0, last: att("a", "pending") };
  const boom = async () => {
    throw new Error("offline");
  };
  await assert.rejects(F.pollAttempt(p, boom, 1000), /offline/);
  assert.deepEqual(await F.pollAttempt(p, boom, F.POLL_LIMIT_MS + 1), { attempt: p.last, settled: true, stale: true });
});

test("pollAttempt reads the clock before the request (as the inline copies did)", async () => {
  const p = { id: "a", at: Date.now(), last: att("a", "pending") };
  const r = await F.pollAttempt(p, async (id) => att(id, "pending"));
  assert.equal(r.settled, false);
});

const text = "I like reading books in the evening";
test("followupQuestion asks with the transcript and trims the question", async () => {
  const calls = [];
  const fetchFollowup = async (part, topic, turns) => {
    calls.push({ part, topic, turns });
    return { question: "  Why in the evening?  " };
  };
  const q = await F.followupQuestion({ part: "part1", topic: "Books", question: " Do you read? ", sent: Promise.resolve(att("a", "done", { recognizedText: text })), fetchFollowup });
  assert.equal(q, "Why in the evening?");
  assert.deepEqual(calls, [{ part: "part1", topic: "Books", turns: [{ question: "Do you read?", answer: text }] }]);
});

test("followupQuestion: null for a short or missing transcript (no request), an empty reply, or a failure", async () => {
  let called = 0;
  const fetchFollowup = async () => {
    called++;
    return { question: "Q?" };
  };
  assert.equal(await F.followupQuestion({ part: "part3", topic: "T", question: "Q", sent: Promise.resolve(att("a", "done", { recognizedText: "yes" })), fetchFollowup }), null);
  assert.equal(await F.followupQuestion({ part: "part3", topic: "T", question: "Q", sent: Promise.resolve(null), fetchFollowup }), null);
  assert.equal(called, 0);
  const sent = Promise.resolve(att("a", "done", { recognizedText: text }));
  assert.equal(await F.followupQuestion({ part: "part3", topic: "T", question: "Q", sent, fetchFollowup: async () => ({ question: "   " }) }), null);
  assert.equal(await F.followupQuestion({ part: "part3", topic: "T", question: "Q", sent, fetchFollowup: async () => ({}) }), null);
  assert.equal(
    await F.followupQuestion({
      part: "part3",
      topic: "T",
      question: "Q",
      sent,
      fetchFollowup: async () => {
        throw new Error("429");
      },
    }),
    null,
  );
  assert.equal(await F.followupQuestion({ part: "part3", topic: "T", question: "Q", sent: Promise.reject(new Error("upload")), fetchFollowup }), null);
});

test("followupQuestion gives up after waitMs", async () => {
  const never = () => new Promise(() => {});
  const t0 = Date.now();
  assert.equal(await F.followupQuestion({ part: "part1", topic: "T", question: "Q", sent: never(), fetchFollowup: never, waitMs: 30 }), null);
  assert.ok(Date.now() - t0 >= 25);
});

test("followupQuestion aborts the follow-up request at waitMs (the server then stops the AI call)", async () => {
  let signal;
  const fetchFollowup = (_p, _t, _turns, s) => {
    signal = s;
    return new Promise((_resolve, reject) => s.addEventListener("abort", () => reject(new Error("aborted"))));
  };
  const sent = Promise.resolve(att("a", "done", { recognizedText: text }));
  assert.equal(await F.followupQuestion({ part: "part1", topic: "T", question: "Q", sent, fetchFollowup, waitMs: 30 }), null);
  assert.ok(signal, "the request got a signal");
  assert.equal(signal.aborted, true);
});

test("followupQuestion: no request once waitMs has passed, and no abort for an answer in time", async () => {
  let called = 0;
  let late;
  const sentLate = new Promise((resolve) => {
    late = () => resolve(att("a", "done", { recognizedText: text }));
  });
  const fetchFollowup = async () => {
    called++;
    return { question: "Q?" };
  };
  assert.equal(await F.followupQuestion({ part: "part1", topic: "T", question: "Q", sent: sentLate, fetchFollowup, waitMs: 20 }), null);
  late(); // the upload only finishes after the wait
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(called, 0);

  let signal;
  const q = await F.followupQuestion({
    part: "part1",
    topic: "T",
    question: "Q",
    sent: Promise.resolve(att("a", "done", { recognizedText: text })),
    fetchFollowup: async (_p, _t, _turns, s) => {
      signal = s;
      return { question: "Why?" };
    },
    waitMs: 1000,
  });
  assert.equal(q, "Why?");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(signal.aborted, false);
});

test("statusLine puts a pending 'Got it' in front of the next line", () => {
  assert.equal(F.statusLine(true, "Got it.", "The examiner is asking"), "Got it. The examiner is asking");
  assert.equal(F.statusLine(false, "Got it.", "The examiner is asking"), "The examiner is asking");
  assert.equal(F.statusLine(true, "Got it.", ""), "Got it. ");
});

// ---- mock-answers ----

test("withAnswer / withPiece return new lists and leave the old one alone", () => {
  const list = [undefined, { status: "skipped" }];
  const next = A.withAnswer(list, 3, { status: "skipped" });
  assert.notEqual(next, list);
  assert.equal(list.length, 2);
  assert.equal(next.length, 4);
  assert.deepEqual([next[0], next[1], next[2], next[3]], [undefined, { status: "skipped" }, undefined, { status: "skipped" }]);
  const sent = [{ status: "sent", pieces: [{ state: "sending", seconds: 50 }, { state: "sending", seconds: 20 }] }];
  const p = { state: "failed", error: "x", quota: false, seconds: 20 };
  const out = A.withPiece(sent, 0, 1, p);
  assert.deepEqual(out[0].pieces, [{ state: "sending", seconds: 50 }, p]);
  assert.equal(sent[0].pieces[1].state, "sending");
  // not sent (skipped / missing): unchanged, same list
  const skipped = [{ status: "skipped" }];
  assert.equal(A.withPiece(skipped, 0, 0, p), skipped);
  assert.equal(A.withPiece([], 0, 0, p).length, 0);
});

test("answerBands: one graded piece as is, several combined by length, pending and failed left out", () => {
  assert.deepEqual(A.answerBands(undefined), {});
  assert.deepEqual(A.answerBands({ status: "skipped" }), {});
  const one = { status: "sent", pieces: [{ ...done("a"), seconds: 0, attempt: att("a", "done", { rubric: rubric(7, 6, 5, 6.5) }) }] };
  assert.deepEqual(A.answerBands(one), { fluency_coherence: 7, lexical_resource: 6, grammatical_range_accuracy: 5, pronunciation: 6.5 });
  const two = {
    status: "sent",
    pieces: [
      { state: "done", at: 0, seconds: 50, attempt: att("a", "done", { rubric: rubric(8, 6, 6, 6) }) },
      { state: "done", at: 0, seconds: 25, attempt: att("b", "done", { rubric: rubric(5, 6, 6, 6) }) },
      { state: "done", at: 0, seconds: 25, attempt: att("c", "pending", { rubric: rubric(1, 1, 1, 1) }) },
      { state: "failed", error: "x", seconds: 10 },
    ],
  };
  assert.deepEqual(A.answerBands(two), { fluency_coherence: 7, lexical_resource: 6, grammatical_range_accuracy: 6, pronunciation: 6 });
});

test("isBusy / pendingPieces / settlePiece over the pieces of every answer", () => {
  const answers = [
    { status: "sent", pieces: [{ ...pend("p1"), seconds: 50 }, { ...done("d1"), seconds: 20 }] },
    { status: "skipped" },
    undefined,
    { status: "sent", pieces: [{ state: "sending", seconds: 0 }] },
  ];
  assert.equal(A.isBusy(answers[0], "grading"), true);
  assert.equal(A.isBusy(answers[0], "sending"), false);
  assert.equal(A.isBusy(answers[3], "sending"), true);
  assert.equal(A.isBusy(answers[1], "grading"), false);
  assert.equal(A.isBusy(undefined, "grading"), false);
  assert.deepEqual(A.pendingPieces(answers), [{ id: "p1", at: 1000, last: answers[0].pieces[0].attempt }]);
  assert.equal(A.isPending(answers[0].pieces[0]), true);
  const graded = att("p1");
  const out = A.settlePiece(answers, "p1", graded, false);
  assert.deepEqual(out[0].pieces[0], { ...answers[0].pieces[0], attempt: graded, stale: false });
  assert.equal(out[0].pieces[1], answers[0].pieces[1]);
  assert.equal(out[1], answers[1]);
  assert.equal(out[2], undefined);
  assert.deepEqual(A.pendingPieces(out), []);
});

test("quotaMessage: the first 429 message of the test", () => {
  assert.equal(A.quotaMessage([undefined, { status: "skipped" }]), null);
  const answers = [
    { status: "sent", pieces: [{ state: "failed", error: "other", quota: false, seconds: 0 }] },
    { status: "sent", pieces: [{ ...done("a"), seconds: 0 }, { state: "failed", error: "Daily AI limit used up", quota: true, seconds: 0 }] },
    { status: "sent", pieces: [{ state: "failed", error: "later", quota: true, seconds: 0 }] },
  ];
  assert.equal(A.quotaMessage(answers), "Daily AI limit used up");
});

test("scoringsPerTest: one per answer, Part 2 talk in 55 s pieces, +4 with follow-ups", () => {
  const set = (id, questions, extra = {}) => ({ id, topic: `Topic ${id}`, prompt: "", points: [], questions, ...extra });
  const plan = buildPlan([set("p1", ["a?", "b?", "c?", "d?"])], set("c", ["x?", "y?", "z?"], { prompt: "Describe" }));
  assert.equal(plan.length, 8); // 4 + cue card + 3
  assert.equal(Math.ceil(PART2_TALK_SECONDS / 55), 3);
  assert.equal(A.scoringsPerTest(plan, false, 55), 10);
  assert.equal(A.scoringsPerTest(plan, true, 55), 14);
  assert.equal(A.scoringsPerTest([], false, 55), 0);
  // the inline formula the mock test had before the split
  const old = (p, followups = false) => p.reduce((n, s) => n + (s.part === "part2" ? Math.ceil(PART2_TALK_SECONDS / 55) : 1), 0) + (followups ? 2 * 2 : 0);
  for (const f of [false, true]) assert.equal(A.scoringsPerTest(plan, f, 55), old(plan, f));
});

test("linkLeavesPage: same-site links leave, other sites and #places on this page do not", () => {
  const here = { origin: "http://localhost:3000", pathname: "/mock-test", search: "" };
  const u = (s) => new URL(s, "http://localhost:3000/mock-test");
  assert.equal(A.linkLeavesPage(u("/practice"), here), true);
  assert.equal(A.linkLeavesPage(u("/mock-test"), here), true); // a reload of the page
  assert.equal(A.linkLeavesPage(u("/mock-test?x=1#a"), here), true);
  assert.equal(A.linkLeavesPage(u("#main"), here), false);
  assert.equal(A.linkLeavesPage(u("https://example.com/"), here), false);
});
