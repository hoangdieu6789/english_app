// The one HTTP client (lib/http.ts): 401 -> refresh -> retry, the multi-tab retry after a
// failed refresh, the redirect to /login, shared refreshes, request() and ApiError.
// Run: npm run test:http (or npm test). fetch and window are fakes.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// lib/http.ts imports "@/lib/i18n/current" (the app's alias, no extension): resolve it here.
const root = new URL("../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, root).href, ctx);
    return next(spec, ctx);
  },
});

const { apiFetch, request, postJSON, errorFrom, ApiError, renewSession, API_BASE_URL } = await import("../lib/http.ts");
const { setCurrentLang } = await import("../lib/i18n/current.ts");

/** A fake fetch: answer(url, init, n) returns { status, body } (or a Promise of it). */
let calls = [];
let answer = () => ({ status: 200, body: "{}" });
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url).replace(API_BASE_URL, ""), init });
  const a = await answer(String(url).replace(API_BASE_URL, ""), init, calls.length);
  if (a instanceof Error) throw a;
  return new Response(a.body ?? null, { status: a.status, statusText: a.statusText ?? "" });
};

/** A fake browser window; assigned holds the URLs passed to location.assign. */
function fakeWindow(pathname = "/practice") {
  const w = { location: { pathname, assigned: [], assign(u) { this.assigned.push(u); } } };
  globalThis.window = w;
  return w;
}

beforeEach(() => {
  calls = [];
  answer = () => ({ status: 200, body: "{}" });
  delete globalThis.window;
  setCurrentLang("vi");
});

const paths = () => calls.map((c) => `${c.init.method ?? "GET"} ${c.url}`);

test("a call sends the language header and the cookies", async () => {
  setCurrentLang("en");
  const res = await apiFetch("/review", { headers: { Accept: "application/json" } });
  assert.equal(res.status, 200);
  assert.deepEqual(paths(), ["GET /review"]);
  const { init } = calls[0];
  assert.equal(init.credentials, "include");
  assert.equal(init.headers.get("X-App-Lang"), "en");
  assert.equal(init.headers.get("Accept"), "application/json");
});

test("401 -> refresh -> the call is repeated once and its answer returned", async () => {
  const w = fakeWindow();
  answer = (url, _init, n) => {
    if (url === "/auth/refresh") return { status: 204 };
    return n === 1 ? { status: 401, body: '{"message":"invalid or expired access token"}' } : { status: 200, body: '{"ok":true}' };
  };
  const res = await apiFetch("/progress/summary");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.deepEqual(paths(), ["GET /progress/summary", "POST /auth/refresh", "GET /progress/summary"]);
  assert.equal(calls[1].init.credentials, "include");
  assert.deepEqual(w.location.assigned, []);
});

test("a failed refresh still repeats the call once (another tab may have rotated the token)", async () => {
  const w = fakeWindow();
  answer = (url, _init, n) => {
    if (url === "/auth/refresh") return { status: 401 };
    return n === 1 ? { status: 401 } : { status: 200, body: "{}" };
  };
  const res = await apiFetch("/review");
  assert.equal(res.status, 200);
  assert.deepEqual(paths(), ["GET /review", "POST /auth/refresh", "GET /review"]);
  assert.deepEqual(w.location.assigned, [], "the other tab's cookie worked: no redirect");
});

test("refresh fails and the repeat is 401 too: the session is over, reload to /login", async () => {
  const w = fakeWindow("/review");
  answer = (url) => (url === "/auth/refresh" ? { status: 401 } : { status: 401 });
  const res = await apiFetch("/review");
  assert.equal(res.status, 401);
  assert.deepEqual(paths(), ["GET /review", "POST /auth/refresh", "GET /review"], "no second refresh, no loop");
  assert.deepEqual(w.location.assigned, ["/login"]);
});

test("a refresh that throws (network) counts as failed; the call is still repeated", async () => {
  const w = fakeWindow();
  answer = (url, _init, n) => (url === "/auth/refresh" ? new TypeError("network") : n === 1 ? { status: 401 } : { status: 500 });
  const res = await apiFetch("/games");
  assert.equal(res.status, 500);
  assert.deepEqual(paths(), ["GET /games", "POST /auth/refresh", "GET /games"]);
  assert.deepEqual(w.location.assigned, []);
});

test("no redirect on the sign-in pages or without a window", async () => {
  answer = () => ({ status: 401 });
  for (const page of ["/login", "/register", "/forgot-password", "/reset-password?token=x"]) {
    const w = fakeWindow(page.split("?")[0]);
    await apiFetch("/auth/me");
    assert.deepEqual(w.location.assigned, [], page);
  }
  delete globalThis.window;
  const res = await apiFetch("/auth/me"); // server side: nothing to reload
  assert.equal(res.status, 401);
});

test("the auth calls themselves never refresh", async () => {
  const w = fakeWindow();
  answer = () => ({ status: 401, body: '{"message":"invalid email or password"}' });
  for (const path of ["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout", "/auth/forgot-password", "/auth/reset-password"]) {
    calls = [];
    const res = await apiFetch(path, { method: "POST" });
    assert.equal(res.status, 401);
    assert.deepEqual(paths(), [`POST ${path}`], path);
  }
  assert.deepEqual(w.location.assigned, []);
});

test("parallel 401s share one refresh, then each call is repeated once", async () => {
  fakeWindow();
  let releaseRefresh;
  const refreshGate = new Promise((r) => (releaseRefresh = r));
  const seen = new Map();
  answer = async (url) => {
    if (url === "/auth/refresh") {
      await refreshGate;
      return { status: 204 };
    }
    const n = (seen.get(url) ?? 0) + 1;
    seen.set(url, n);
    return n === 1 ? { status: 401 } : { status: 200, body: JSON.stringify({ url }) };
  };
  const all = Promise.all(["/a", "/b", "/c"].map((p) => apiFetch(p)));
  await new Promise((r) => setTimeout(r, 10));
  releaseRefresh();
  const res = await all;
  assert.deepEqual(res.map((r) => r.status), [200, 200, 200]);
  assert.equal(paths().filter((p) => p === "POST /auth/refresh").length, 1);
  assert.equal(calls.length, 3 + 1 + 3);
  // A later 401 starts a new refresh (the shared one is cleared when it ends).
  seen.clear();
  calls = [];
  await apiFetch("/a");
  assert.deepEqual(paths(), ["GET /a", "POST /auth/refresh", "GET /a"]);
});

test("renewSession shares the refresh with apiFetch", async () => {
  let releaseRefresh;
  const gate = new Promise((r) => (releaseRefresh = r));
  answer = async (url, _init, n) => {
    if (url === "/auth/refresh") {
      await gate;
      return { status: 204 };
    }
    return n === 1 ? { status: 401 } : { status: 200 };
  };
  const a = apiFetch("/x");
  await new Promise((r) => setTimeout(r, 5));
  const b = renewSession();
  releaseRefresh();
  assert.equal(await b, true);
  assert.equal((await a).status, 200);
  assert.equal(paths().filter((p) => p === "POST /auth/refresh").length, 1);
});

test("request: JSON in and out, empty bodies, ApiError with the status", async () => {
  answer = () => ({ status: 200, body: '{"id":1}' });
  assert.deepEqual(await request("/auth/me", { method: "GET" }), { id: 1 });
  assert.equal(calls[0].init.headers.get("Content-Type"), "application/json");

  answer = () => ({ status: 202, body: "" });
  assert.equal(await postJSON("/auth/forgot-password", { email: "a@b.co" }), undefined);
  assert.equal(calls[1].init.body, '{"email":"a@b.co"}');
  answer = () => ({ status: 204 });
  assert.equal(await postJSON("/auth/logout"), undefined);
  assert.equal(calls[2].init.body, undefined);

  answer = () => ({ status: 409, body: '{"message":"email already registered"}' });
  const err = await postJSON("/auth/register", {}).catch((e) => e);
  assert.ok(err instanceof ApiError && err instanceof Error);
  assert.equal(err.status, 409);
  assert.equal(err.message, "email already registered");

  answer = () => ({ status: 502, statusText: "Bad Gateway", body: "<html>" });
  const err2 = await request("/auth/me").catch((e) => e);
  assert.equal(err2.status, 502);
  assert.equal(err2.message, "Bad Gateway", "not JSON: the status text");
});

test("errorFrom: the backend message, else the fallback; always an ApiError", async () => {
  const a = await errorFrom(new Response('{"message":"limit"}', { status: 429 }), "fallback");
  assert.ok(a instanceof ApiError);
  assert.equal(a.status, 429);
  assert.equal(a.message, "limit");
  const b = await errorFrom(new Response("{}", { status: 500 }), "Failed to load");
  assert.equal(b.message, "Failed to load");
  const c = await errorFrom(new Response("oops", { status: 503, statusText: "Service Unavailable" }), "x");
  assert.equal(c.message, "Service Unavailable");
});
