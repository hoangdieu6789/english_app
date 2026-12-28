// Plans and usage (lib/billing.ts, SUB-001 P2): the meter, the renewal banner, prices and the
// paywall rules. Run: node --test scripts/billing.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bannerDismissKey,
  bannerMessage,
  daysUntil,
  formatVnd,
  heroPrice,
  isQuotaBody,
  paywallNoteKind,
  limitOf,
  localDay,
  mockTestHeader,
  planCopyParams,
  meterRows,
  meterState,
  openOrder,
  opensPaywall,
  perDay,
  savePct,
} from "../lib/billing.ts";

test("meter: share, units left and tone", () => {
  assert.deepEqual(meterState({ limit: 10, used: 7 }), { unlimited: false, left: 3, pct: 70, tone: "ok" });
  assert.equal(meterState({ limit: 10, used: 8 }).tone, "warn");
  assert.deepEqual(meterState({ limit: 10, used: 10 }), { unlimited: false, left: 0, pct: 100, tone: "full" });
  assert.equal(meterState({ limit: 10, used: 12 }).left, 0, "a lowered limit never shows negative turns");
  assert.equal(meterState({ limit: -1, used: 99 }).unlimited, true);
  assert.equal(meterState({ limit: 0, used: 0 }).tone, "full");
});

test("meter rows: one per metric, the day limit first, in the fixed metric order", () => {
  const rows = meterRows([
    { metric: "mock_tests", period: "month", limit: 20, used: 2, resetsAt: null },
    { metric: "mock_tests", period: "day", limit: 3, used: 1, resetsAt: null },
    { metric: "speech_scoring", period: "day", limit: 80, used: 5, resetsAt: null },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.main.metric, r.main.period, r.also.map((a) => a.period)]),
    [
      ["speech_scoring", "day", []],
      ["mock_tests", "day", ["month"]],
    ],
  );
});

test("renewal banner: message per milestone, dismissed per day and milestone", () => {
  const b = (kind, daysLeft) => ({ kind, daysLeft, endsAt: "2027-01-08T00:00:00Z" });
  assert.deepEqual(bannerMessage(b("ends_soon", 7)), { key: "billing.banner.endsSoon", params: { n: 7 } });
  assert.deepEqual(bannerMessage(b("last_day", 0)), { key: "billing.banner.lastDay", params: {} });
  assert.deepEqual(bannerMessage(b("grace", 2)), { key: "billing.banner.grace", params: { n: 2 } });
  assert.deepEqual(bannerMessage(b("trial_ends_soon", 2)), { key: "billing.banner.trialEndsSoon", params: { n: 2 } });
  assert.equal(bannerMessage(null), null);
  assert.notEqual(bannerDismissKey(b("ends_soon", 7), "2027-01-01"), bannerDismissKey(b("ends_soon", 3), "2027-01-01"), "T-3 shows again after T-7 was hidden");
  assert.notEqual(bannerDismissKey(b("grace", 2), "2027-01-01"), bannerDismissKey(b("grace", 2), "2027-01-02"), "back the next day");
});

test("prices: per day, saving, hero plan, VND format", () => {
  assert.equal(perDay(379000, 3), 4200);
  assert.equal(perDay(149000, 1), 5000);
  assert.equal(savePct(379000, 3, 149000), 15);
  assert.equal(savePct(649000, 6, 149000), 27);
  assert.equal(savePct(149000, 1, 149000), 0);
  const prices = [
    { id: "premium_1m", months: 1, founding: false },
    { id: "founding_3m", months: 3, founding: true },
    { id: "premium_3m", months: 3, founding: false },
  ];
  assert.equal(heroPrice(prices), "founding_3m", "the founding 3-month price leads when offered");
  assert.equal(heroPrice(prices.filter((p) => !p.founding)), "premium_3m");
  assert.equal(heroPrice([]), null);
  assert.match(formatVnd(149000, "vi"), /149\.000/);
  assert.match(formatVnd(149000, "en"), /149,000/);
});

test("paywall: only quota bodies, never for TTS clips", () => {
  const body = { code: "quota_exceeded", message: "x", metric: "ielts_grading", period: "day", limit: 2, plan: "free", resetsAt: null, upgrade: true };
  assert.equal(isQuotaBody(body), true);
  assert.equal(isQuotaBody({ code: "forbidden", message: "x" }), false);
  assert.equal(isQuotaBody(null), false);
  assert.equal(opensPaywall(body), true);
  assert.equal(opensPaywall({ ...body, metric: "tts_clips" }), false);
});

test("orders and dates", () => {
  const now = new Date("2027-01-01T00:00:00Z");
  assert.equal(daysUntil("2027-01-03T12:00:00Z", now), 3);
  assert.equal(daysUntil("2026-12-30T00:00:00Z", now), 0);
  assert.equal(daysUntil(null, now), 0);
  const o = (id, status, expired) => ({ id, status, expired });
  assert.equal(openOrder([o("a", "paid", false), o("b", "pending", true), o("c", "pending", false)]).id, "c");
  assert.equal(openOrder([o("a", "canceled", false)]), null);
});

test("mock-test header only on the covered paths, and only while a test runs", () => {
  assert.equal(mockTestHeader("/pronunciation/attempts", "abc"), "abc");
  assert.equal(mockTestHeader("/ielts/followup", "abc"), "abc");
  assert.equal(mockTestHeader("/pronunciation/word", "abc"), null);
  assert.equal(mockTestHeader("/coach/sample", "abc"), null);
  assert.equal(mockTestHeader("/pronunciation/attempts", null), null, "cleared after the test");
});

test("dismiss key uses the local date", () => {
  // 23:30 local on 31 Dec is still 31 Dec, whatever the UTC date.
  assert.equal(localDay(new Date(2026, 11, 31, 23, 30)), "2026-12-31");
  assert.equal(localDay(new Date(2027, 0, 1, 0, 5)), "2027-01-01");
});

test("paywall and trial copy numbers come from the live limits", () => {
  const limits = [
    { plan: "premium", metric: "ielts_grading", period: "day", max: 25 },
    { plan: "premium", metric: "speech_scoring", period: "day", max: 90 },
    { plan: "premium", metric: "mock_tests", period: "month", max: 20 },
    { plan: "premium", metric: "mock_tests", period: "day", max: 3 },
    { plan: "trial", metric: "mock_tests", period: "total", max: 3 },
  ];
  assert.equal(limitOf(limits, "premium", "mock_tests", "day"), 3);
  assert.equal(limitOf(limits, "free", "mock_tests", "day"), null);
  const p = planCopyParams(limits);
  assert.equal(p.speech, 90, "an admin change shows at once");
  assert.equal(p.grading, 25);
  assert.equal(p.mocks, 20);
  assert.equal(p.trialMocks, 3);
  assert.equal(p.trialDays, 7);
  assert.equal(planCopyParams([{ plan: "premium", metric: "speech_scoring", period: "day", max: -1 }]).speech, "∞");
  assert.equal(planCopyParams([]).grading, "?");
});

test("paywall note: the daily AI limit of every account is named, never 'You are on Premium' for a Free learner (round 3)", () => {
  assert.equal(paywallNoteKind({ plan: "free", upgrade: false, cap: true }), "cap");
  assert.equal(paywallNoteKind({ plan: "premium", upgrade: false, cap: true }), "cap");
  assert.equal(paywallNoteKind({ plan: "premium", upgrade: false }), "premium");
  assert.equal(paywallNoteKind({ plan: "free", upgrade: true }), "upgrade");
  for (const lang of ["en", "vi"]) {
    const m = readFileSync(new URL(`../lib/i18n/messages/${lang}/billing.ts`, import.meta.url), "utf8");
    assert.match(m, /"paywall\.capNote": "[^"]*\{n\}/);
    assert.match(m, /"paywall\.titleCap":/);
  }
});
