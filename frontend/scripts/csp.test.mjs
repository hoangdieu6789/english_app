import { test } from "node:test";
import assert from "node:assert/strict";
import { apiOrigin, buildCsp, STATIC_SECURITY_HEADERS } from "../lib/csp.ts";

const directives = (csp) => Object.fromEntries(csp.split("; ").map((d) => { const [k, ...v] = d.split(" "); return [k, v]; }));

test("apiOrigin", () => {
  assert.equal(apiOrigin("http://localhost:8080/api"), "http://localhost:8080");
  assert.equal(apiOrigin("http://english.localhost/api"), "http://english.localhost");
  assert.equal(apiOrigin("https://x.example.com:8443/api/"), "https://x.example.com:8443");
  assert.equal(apiOrigin(""), "");
  assert.equal(apiOrigin(undefined), "");
  assert.equal(apiOrigin("not a url"), "");
  assert.equal(apiOrigin("javascript:alert(1)"), "");
  // The images build with "/api" (same host as the page): no extra origin, 'self' covers it.
  assert.equal(apiOrigin("/api"), "");
  const d = Object.fromEntries(buildCsp({ nonce: "n", apiBaseUrl: "/api" }).split("; ").map((s) => { const [k, ...v] = s.split(" "); return [k, v]; }));
  assert.deepEqual(d["connect-src"], ["'self'"]);
});

test("production CSP: nonce scripts only, API origin for fetch and media", () => {
  const d = directives(buildCsp({ nonce: "abc123==", apiBaseUrl: "http://127.0.0.1:3999/api" }));
  assert.deepEqual(d["script-src"], ["'self'", "'nonce-abc123=='"]);
  assert.ok(!d["script-src"].includes("'unsafe-inline'") && !d["script-src"].includes("'unsafe-eval'"));
  assert.deepEqual(d["connect-src"], ["'self'", "http://127.0.0.1:3999"]);
  // External lesson audio (an imported lesson's audioUrl) must play.
  assert.deepEqual(d["media-src"], ["'self'", "blob:", "data:", "http://127.0.0.1:3999", "https:", "http:"]);
  assert.deepEqual(d["frame-ancestors"], ["'none'"]);
  assert.deepEqual(d["object-src"], ["'none'"]);
  assert.deepEqual(d["frame-src"], ["https://www.youtube-nocookie.com", "https://www.youtube.com"]);
  assert.ok(!("upgrade-insecure-requests" in d), "the cluster serves plain http");
});

test("dev CSP allows eval; no API origin when the base URL is invalid", () => {
  const d = directives(buildCsp({ nonce: "n", apiBaseUrl: "", dev: true }));
  assert.ok(d["script-src"].includes("'unsafe-eval'"));
  assert.deepEqual(d["connect-src"], ["'self'"]);
});

test("static headers", () => {
  const h = Object.fromEntries(STATIC_SECURITY_HEADERS.map(({ key, value }) => [key, value]));
  assert.equal(h["X-Frame-Options"], "DENY");
  assert.equal(h["X-Content-Type-Options"], "nosniff");
  assert.equal(h["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.equal(h["Permissions-Policy"], "microphone=(self), camera=(), geolocation=(self)");
});
