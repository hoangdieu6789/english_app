// Plans and usage (lib/billing.ts, SUB-001 P2): the meter, the renewal banner, prices and the
// paywall rules. Run: node --test scripts/billing.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bannerDismissKey,
  bannerMessage,
  daysUntil,
  formatVnd,
  heroPrice,
  isQuotaBody,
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
