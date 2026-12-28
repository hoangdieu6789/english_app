// payOS checkout helpers (lib/billing.ts, SUB-001 P3): the order page state, when it polls,
// and which checkout links it opens. Run: node --test scripts/billing-payos.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { orderPath, orderPollInterval, orderView, safeCheckoutUrl } from "../lib/billing.ts";

const order = (status, expired = false) => ({ status, expired });

test("order view: pending is waiting until it expires; closed states pass through", () => {
  assert.equal(orderView(order("pending")), "waiting");
  assert.equal(orderView(order("pending", true)), "expired");
  for (const s of ["paid", "expired", "canceled", "mismatch", "refunded"]) assert.equal(orderView(order(s)), s);
});

test("poll interval: the server hint within 2-15 s while waiting, stop when closed", () => {
  assert.equal(orderPollInterval(undefined), 3000, "first load");
  assert.equal(orderPollInterval({ order: order("pending"), pollAfterMs: 3000 }), 3000);
  assert.equal(orderPollInterval({ order: order("pending"), pollAfterMs: 100 }), 2000, "never faster than 2 s");
  assert.equal(orderPollInterval({ order: order("pending"), pollAfterMs: 60000 }), 15000, "never slower than 15 s");
  assert.equal(orderPollInterval({ order: order("pending"), pollAfterMs: 0 }), false, "server says done");
  assert.equal(orderPollInterval({ order: order("paid"), pollAfterMs: 3000 }), false);
  assert.equal(orderPollInterval({ order: order("pending", true), pollAfterMs: 3000 }), false, "expired: stop");
  assert.equal(orderPollInterval({ order: order("mismatch"), pollAfterMs: 3000 }), false);
});

test("checkout links: only https payOS pages", () => {
  assert.equal(safeCheckoutUrl("https://pay.payos.vn/web/abc123"), "https://pay.payos.vn/web/abc123");
  assert.equal(safeCheckoutUrl("https://dev.pay.payos.vn/web/x"), "https://dev.pay.payos.vn/web/x");
  for (const bad of ["http://pay.payos.vn/web/x", "https://pay.payos.vn.evil.example/x", "https://evilpayos.vn/x", "javascript:alert(1)", "", null, undefined, "not a url"]) {
    assert.equal(safeCheckoutUrl(bad), null, String(bad));
  }
});

test("order path", () => {
  assert.equal(orderPath("6f1c0f9e-1111-4222-8333-944445555666"), "/upgrade/orders/6f1c0f9e-1111-4222-8333-944445555666");
  assert.equal(orderPath("a/b"), "/upgrade/orders/a%2Fb");
});
