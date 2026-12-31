// Speed rules of round H1 (docs/optimize-plan.md) that a later edit could undo without any
// visible change: they are checked on the source text.
// Run: node --test scripts/speed.test.mjs (or npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("only the default language is imported statically; others load with import()", () => {
  const langs = src("lib/i18n/languages.ts");
  assert.match(langs, /^import \{ vi \} from "\.\/messages\/vi";$/m);
  assert.doesNotMatch(langs, /^import [^\n]*messages\/en/m, "messages/en must not be a static import");
  assert.match(langs, /en: \(\) => import\("\.\/messages\/en"\)/);
  // No other module pulls a whole non-default dictionary in either.
  for (const p of ["lib/i18n/index.tsx", "app/layout.tsx", "components/language-switcher.tsx"]) {
    assert.doesNotMatch(src(p), /messages\/en/, `${p} imports messages/en`);
  }
});

test("query defaults: 30 s for every query, 5 min for /auth/me", () => {
  assert.match(src("lib/react-query-provider.tsx"), /staleTime: 30_000/);
  assert.match(src("lib/auth-api.ts"), /queryFn: authApi\.me,\s*retry: false,\s*staleTime: 5 \* 60_000,/);
  // ...but a focus always refetches it (sign-in or role change in another tab).
  assert.match(src("lib/auth-api.ts"), /refetchOnWindowFocus: "always",/);
});

test("the app header uses the small endpoints and does not wait for /auth/me", () => {
  const shell = src("components/app-shell.tsx");
  assert.match(shell, /useQuery\(progressHeaderQuery\)/);
  assert.match(shell, /useQuery\(reviewCountQuery\)/);
  assert.doesNotMatch(shell, /\bprogressQuery\b|\breviewQuery\b/, "the header must not load the full summary or queue");
  assert.doesNotMatch(shell, /enabled: !!data/, "header queries start in parallel with me");
  assert.match(src("lib/progress-api.ts"), /`\/progress\/header\?tz=/);
  assert.match(src("lib/review-api.ts"), /apiFetch\("\/review\/count"\)/);
});

test("sign-in and sign-up drop the cache, so the long-lived `me` is fetched again", () => {
  for (const p of ["app/(auth)/login/page.tsx", "app/(auth)/register/page.tsx"]) {
    assert.match(src(p), /queryClient\.clear\(\);\n/, p);
  }
  assert.match(src("lib/use-logout.ts"), /qc\.clear\(\)/);
});
