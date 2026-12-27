// Browser error reports (lib/error-report.ts, CODE-30): dedupe, the per-page cap, the
// extension filter, sendBeacon with the fetch keepalive fallback, no query string, never throws.
// Run: npm test. navigator, fetch, location and window are fakes.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const root = new URL("../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, root).href, ctx);
    return next(spec, ctx);
  },
});

const { reportClientError, installErrorReporting, isExtensionError, resetErrorReporting, MAX_REPORTS, describe: describeError } = await import("../lib/error-report.ts");
const { API_BASE_URL } = await import("../lib/http.ts");

let beacons = [];
let fetches = [];
let beaconAnswer = true;

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

beforeEach(() => {
  resetErrorReporting();
  beacons = [];
  fetches = [];
  beaconAnswer = true;
  setGlobal("navigator", {
    sendBeacon(url, body) {
      beacons.push({ url, body: JSON.parse(body) });
      return beaconAnswer;
    },
  });
  setGlobal("fetch", async (url, init) => {
    fetches.push({ url, init, body: JSON.parse(init.body) });
    return new Response(null, { status: 204 });
  });
  setGlobal("location", { pathname: "/reset-password", search: "?token=SECRET", href: "https://x/reset-password?token=SECRET" });
});

const err = (msg, frame = "at f (https://app.example/_next/a.js:1:1)") => {
  const e = new Error(msg);
  e.stack = `Error: ${msg}\n    ${frame}`;
  return e;
};

test("a report goes by sendBeacon to /client-errors with the path only", () => {
  assert.equal(reportClientError(err("boom"), "boundary"), true);
  assert.equal(beacons.length, 1);
  assert.equal(fetches.length, 0);
  assert.equal(beacons[0].url, `${API_BASE_URL}/client-errors`);
  const b = beacons[0].body;
  assert.equal(b.message, "Error: boom");
  assert.equal(b.url, "/reset-password");
  assert.equal(b.source, "boundary");
  assert.match(b.stack, /a\.js/);
  assert.ok(!JSON.stringify(b).includes("SECRET"));
});

test("the same error is sent once", () => {
  reportClientError(err("same"));
  reportClientError(err("same"));
  reportClientError("same string");
  reportClientError("same string");
  assert.equal(beacons.length, 2);
  // Same message from another place is another error.
  reportClientError(err("same", "at g (https://app.example/_next/b.js:2:2)"));
  assert.equal(beacons.length, 3);
});

test(`at most ${MAX_REPORTS} reports per page load`, () => {
  for (let i = 0; i < MAX_REPORTS + 3; i++) reportClientError(err(`e${i}`));
  assert.equal(beacons.length, MAX_REPORTS);
  assert.equal(reportClientError(err("one more")), false);
});

test("errors of browser extensions and noise are ignored", () => {
  assert.equal(reportClientError(err("ext", "at x (chrome-extension://abcdef/content.js:1:1)")), false);
  assert.equal(reportClientError(err("ext", "x@moz-extension://abc/c.js:1:1")), false);
  assert.equal(reportClientError("oops", "error", "safari-web-extension://abc/c.js"), false);
  assert.equal(reportClientError("Script error.", "error"), false);
  assert.equal(reportClientError("ResizeObserver loop completed with undelivered notifications.", "error"), false);
  assert.equal(beacons.length, 0);
  assert.equal(isExtensionError("https://app.example/a.js"), false);
  assert.equal(isExtensionError(undefined, "chrome-extension://x/y.js"), true);
});

test("fetch keepalive when sendBeacon refuses or is missing", () => {
  beaconAnswer = false;
  reportClientError(err("refused"));
  assert.equal(beacons.length, 1);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].init.keepalive, true);
  assert.equal(fetches[0].init.method, "POST");
  assert.equal(fetches[0].init.credentials, "include");
  assert.equal(fetches[0].body.message, "Error: refused");

  setGlobal("navigator", {});
  reportClientError(err("no beacon"));
  assert.equal(fetches.length, 2);
});

test("never throws: a throwing beacon, a rejecting fetch, odd values", async () => {
  setGlobal("navigator", { sendBeacon() { throw new Error("blocked"); } });
  setGlobal("fetch", () => Promise.reject(new Error("offline")));
  assert.doesNotThrow(() => reportClientError(err("x")));
  setGlobal("fetch", () => { throw new Error("sync"); });
  assert.doesNotThrow(() => reportClientError(err("y")));
  const cyclic = {};
  cyclic.self = cyclic;
  assert.doesNotThrow(() => reportClientError(cyclic));
  assert.doesNotThrow(() => reportClientError(undefined));
  await new Promise((r) => setTimeout(r, 0)); // the rejected fetch must not be unhandled
});

test("the body stays under the 8 KB backend limit", () => {
  const e = new Error("big");
  e.stack = "Error: big\n" + "ü€".repeat(5000);
  reportClientError(e);
  const raw = JSON.stringify(beacons[0].body);
  assert.ok(new TextEncoder().encode(raw).length <= 8 * 1024, `body is ${raw.length}`);
});

test("installErrorReporting reports window errors and rejections, and cleans up", () => {
  const listeners = {};
  const target = {
    addEventListener(type, fn) { listeners[type] = fn; },
    removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; },
  };
  const stop = installErrorReporting(target);
  listeners.error({ error: err("uncaught"), message: "uncaught", filename: "https://app.example/a.js" });
  listeners.error({ error: null, message: "from ext", filename: "chrome-extension://abc/x.js" });
  listeners.unhandledrejection({ reason: err("rejected") });
  assert.deepEqual(beacons.map((b) => [b.body.source, b.body.message]), [
    ["error", "Error: uncaught"],
    ["unhandledrejection", "Error: rejected"],
  ]);
  stop();
  assert.deepEqual(Object.keys(listeners), []);
  assert.doesNotThrow(() => installErrorReporting(undefined)());
});

test("installErrorReporting is idempotent per target (HMR, StrictMode, module + effect)", () => {
  const added = [];
  const target = {
    addEventListener(type, fn) { added.push([type, fn]); },
    removeEventListener(type, fn) { const i = added.findIndex((a) => a[0] === type && a[1] === fn); if (i >= 0) added.splice(i, 1); },
  };
  const stop1 = installErrorReporting(target);
  const stop2 = installErrorReporting(target);
  assert.equal(added.length, 2, "one error + one unhandledrejection listener");
  assert.equal(stop2, stop1);
  // The marker is a global symbol, so another copy of the module (HMR) sees it too.
  assert.equal(typeof target[Symbol.for("speakup.errorReporting")], "function");
  stop1();
  assert.equal(added.length, 0);
  assert.equal(target[Symbol.for("speakup.errorReporting")], undefined);
  installErrorReporting(target); // after a clean-up it installs again
  assert.equal(added.length, 2);
  // A frozen target still gets listeners, it just cannot be marked.
  const frozen = Object.freeze({ addEventListener() {}, removeEventListener() {} });
  assert.doesNotThrow(() => installErrorReporting(frozen)());
});

test("non-Error rejections get a useful message", () => {
  const cyclic = {};
  cyclic.self = cyclic;
  class ApiFailure { constructor() { this.code = 42; } }
  const cases = [
    [new Response("x", { status: 500 }), "Response 500"],
    [Object.create(Response.prototype), "[object Response]"], // a Response whose getters throw
    [{ constructor: { name: "Response" }, status: 404, url: "https://api.example/api/auth/reset-password?token=SECRET" }, "Response 404 /api/auth/reset-password"],
    [{}, "Object"],
    [Object.create(null), "[object Object]"],
    [cyclic, "Object"],
    [new ApiFailure(), 'ApiFailure {"code":42}'],
    [{ status: "bad", detail: "x" }, 'Object {"status":"bad","detail":"x"}'],
    [{ name: "AbortError", message: "aborted" }, "AbortError: aborted"],
    [{ message: "plain" }, "Object: plain"],
    [[1, 2], "Array [1,2]"],
    [42, "42"],
    [undefined, "undefined"],
    [null, "null"],
    [10n, "10"],
  ];
  for (const [value, want] of cases) {
    let got;
    assert.doesNotThrow(() => (got = describeError(value).message));
    if (want !== null) assert.equal(got, want);
  }
  // Through the reporter: the text reaches the beacon, never the query string.
  reportClientError({ constructor: { name: "Response" }, status: 401, url: "/api/me?token=SECRET" }, "unhandledrejection");
  assert.equal(beacons[0].body.message, "Response 401 /api/me");
});

test("an unknown source is sent as manual", () => {
  reportClientError(err("s"), "bogus");
  assert.equal(beacons[0].body.source, "manual");
});
