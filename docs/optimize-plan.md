# SpeakUp optimize and best-practice plan (2026-12-26)

Sources (full findings, file:line, why it matters):
- UI review: `~/.hermes/cache/scratch/speakup-review/ui-review.md` (UI-01 .. UI-33)
- Code review: `~/.hermes/cache/scratch/speakup-review/code-review.md` (CODE-01 .. CODE-30)

Rules for every round
- One branch + git worktree per round (`../wt-<name>`), built from the latest local `master`.
- Real checks: `go vet` + `go test ./...`, `npx tsc --noEmit`, `npm run lint`, `npm run check-ui`, every `npm run test:*`, `next build`; browser check at 1280 and 390 px, vi + en, dark + light for UI work.
- Fresh fail-closed reviewer per round; fix, re-review until it passes; merge locally into `master`.
- Nothing is pushed or deployed without David's "go". Behaviour changes that affect users, data or security wait for David's decision (section D).

## Round A: UI quick wins (safe, small)
| # | Item | Status |
|---|------|--------|
| A1 | UI-03 header chips say "No streak yet / No band yet" when the request failed: show "—" | done (commit fe84dd9) |
| A2 | UI-04 Games tower card text one word wide on phones; "Not yet" on error | done (commit 615fd57, 7518763) |
| A3 | UI-05 listening delete button covers the "Making…" chip; block delete while making | done (commit 923f56f) |
| A4 | UI-10 aria-live for scores (Notebook review, shadowing result) | done (commit 8fe7ff5; shadowing already announces the score by moving focus to the result heading, so no second live region) |
| A5 | UI-08 remove vendor/dev words from learner copy (Azure, rubric v2, groq/llama, AI calls), vi + en | done (commit fad40c7; the Progress "IELTS graders" card still lists provider/model data, see UI-08 follow-up) |
| A6 | UI-09 mock-test rules/hints 16px+, "reloading ends the test" as a warning | done (commit dcbfa04) |
| A7 | UI-12 + UI-17 Practice tabs fit at 390 px (short labels); one "Record" label | done (commit 034869b) |
| A8 | UI-19, UI-25, UI-30, UI-21, UI-31: hard-coded "band", US spelling, fixed "60 floors", 44 px remove button, label voices | done (commit 3de2f7a; UI-30 in 615fd57; vi cue-card hint only in Practice, mock-test left as is) |

## Round B: code quality (safe refactors, no behaviour change)
| # | Item | Status |
|---|------|--------|
| B1 | CODE-11 `safeGo` with recover for background goroutines | done (opt/code-safe): `internal/safego` Go/Run on all 8 unprotected background jobs (pronunciation grading already had its own recover); shutdown also waits on the ielts + practice WaitGroups |
| B2 | CODE-10 central HTTPErrorHandler that logs every 5xx cause (+ request id) | done: `middleware.ErrorHandler` + `SetInternal(err)` on 45 handler 5xx returns + `RequestID`; JSON body unchanged (tested against echo's default handler). slog/RequestLogger switch not done (log format change) |
| B3 | CODE-15 one `lib/band.ts` (bandColor/formatBand) | done: `bandColor`, `formatBand`, `formatHalfBand`; output checked against the old copies (`scripts/band.test.mjs`). useCountUp/webgl/reduced-motion/math helpers not in this round |
| B4 | CODE-17 `lib/query-keys.ts` factory for React Query keys | done: all 56 literals; equal arrays, hashes and prefix matches tested. `["me"]` as the single user source not in this round |
| B5 | CODE-26 umbrella `npm test` that runs every `test:*` | done: `npm test` = `node --test "scripts/*.test.mjs"` (307 tests) |
| B6 | CODE-27 dead code (BoltLine, clearGeo, unused tz) — NOT the design bundle (section D) | done (+ `sdel`, only used by clearGeo) |
| B7 | CODE-12a max password length (bcrypt 72 bytes) → 400 instead of 500 | done: register + reset answer 400 with an i18n message (vi/en); the forms check the UTF-8 byte limit first (`lib/password.ts`) |

## Round C: CI and medium UI
| # | Item | Status |
|---|------|--------|
| C1 | CODE-01 CI gate: tests/lint/tsc on PRs, images only after checks pass | done (commit eb9bf6d): `ci.yml` on every PR and on master pushes (same paths as images had + both workflow files): `go vet` + `go test`, `npm ci`, tsc, lint, check-ui, `npm test`. `images.yml` now runs on `workflow_run` of CI (success, push event, same repo) and builds CI's `head_sha`; tags (`sha-<short>` + `:latest`), arm64 runner and GHCR login unchanged; `workflow_dispatch` kept as a manual bypass. actionlint clean. Not done: Postgres service for the repository tests (they still skip without `TEST_DATABASE_URL`), SHA-pinned actions and `:latest` removal (CODE-25, David) |
| C4 | UI-01 sticky record bar on phones (Practice) | done (commit 275d50f): the existing button moved into `.pr-recbar` (direct child of the card), sticky above the tab bar at <= 640px with the safe-area inset; at 390x844 Record sits at y≈709-765 (was ≈1025). Desktop unchanged, no sideways scroll |
| C2 | UI-02 shared ErrorState with "Try again", React Query `retry: 1`, keep the Home hero | done: `components/error-state.tsx` (icon, title, plain line in `role=alert`, "Try again" calls `refetch`) on Home, Listening, lesson, Notebook (review + list), History (+ attempt, 404 vs network), Progress, Games, IELTS practice, Mock test; no raw backend messages. Home keeps the hero and "Start speaking" (retry also refetches the review/week cards). Queries `retry: 1`, mutations unchanged. UI-15: lesson, Wizard Tower card, IELTS question card and done-sets list use skeletons. Checked in the browser (390/1280, vi/en, light/dark, failing mock → Try again → data). Review r1 fixes: `lib/query-state.ts` `queryView` keeps the error state (and Home's hero) mounted with focus on the button during a retry, focus moves to the new content after; 4xx not retried and shown as not found on lesson/attempt pages; Home week card has its own compact error state |
| C3 | UI-07 plural support in i18n (Intl.PluralRules) | done: ICU-lite blocks `{n, plural, one {# card} other {# cards}}` in `lib/i18n/format.ts` (keys and `MessageKey` typing unchanged; vi keeps one form); ~40 English strings fixed (review, games, listen, dashboard, progress, notebook, pairs, sounds, tips, ielts, live, mock test); `scripts/i18n-plural.test.mjs` checks the logic and that every block in the message files resolves. Review r1: one block regex for check and parser (spaces optional), the raw block is never rendered (missing param → `other`, broken block → `other` or dropped), `Object.hasOwn` params. Practice messages not touched (other builder) |
| C5 | UI-11 + UI-22 keyboard support for tabs and the account menu | done (commits 6f87121, e29de1f, b1dd177): `lib/use-tabs.ts` (key maths in `lib/tab-keys.ts`, `npm run test:tabs`) on all 6 tab rows (Practice, Listening library + lesson, Notebook, Sound pairs, mouth 2D/3D): roving tabindex, Left/Right/Home/End, aria-controls + tabpanel, tablist aria-label. Automatic activation for views (Listening sources, Notebook, 2D/3D); manual for Practice Parts (lazy IELTS chunk, prefetch on focus kept), lesson Dictation, Sound pairs drills. Account menu: disclosure like More (no role=menu), Escape returns focus, Tab out closes. UI-20: streak chip and Notebook badge names via `.ds-sr-only` ("3 cards due"). Keyboard-tested in the browser at 1280 and 390 with the fetch mock |
| C6 | UI-33 load IELTS/live code only on its tab (Practice first-load size) | done (commit e1e57c5): `components/ielts-practice-slot.tsx` loads `ielts-practice` (+ live mode) with a manual `import()` on first Part tab (prefetch on hover/focus), reload message on chunk failure. /practice first-load JS (rootMainFiles + layout + page chunks from `.next`, gzip -9): 255.4 → 242.1 KB (raw 869.0 → 819.0 KB); Next 16 `next build` no longer prints sizes |
| C7 | CODE-14 split `mock-test.tsx`, share flow hooks with `live-practice.tsx` | done (opt/mock-split, commits ad4b143, 5150452, 688572b): `components/mock-test.tsx` (1123 → 57 lines, still the entry) + `components/mock-test/` (`use-mock-test.ts` flow 389, `use-mock-answers.ts` uploads/polling, `use-leave-guard.ts`, `intro`, `turn-view`, `answer-controls`, `step-indicator`, `report`, `shared`); `live-practice.tsx` 414 → 327. Shared: `lib/ielts-flow/flow.ts` (pure: `timeout`, POLL_LIMIT_MS / FOLLOWUP_WAIT_MS / 3 s poll, `pollAttempt`, `followupQuestion`, `failedAnswer` (429 → quota), pending/busy/settle, `statusLine`), `lib/ielts-flow/mock-answers.ts` (pure: answers/pieces, `answerBands`, `quotaMessage`, `scoringsPerTest`, `linkLeavesPage`), `lib/ielts-flow/use-examiner-turn.ts` (`stopVoice`, request token, run, "Got it" status, audio context unlock, unmount cleanup in the old order), `lib/ielts-flow/use-poll-attempts.ts`, `components/examiner-ui.tsx` (examiner speaking/thinking, mic-starting button, band chip, History link, grading line). No file over 400 lines. `scripts/ielts-flow.test.mjs` (19 tests, `npm run test:ielts-flow`). No behaviour change: 39 DOM snapshots (`main` outerHTML + text, timers masked) of mock test (intro, options, auto + manual flow with upload/poll/report, mic denied, live mode with Got it, AI follow-up wait, Part 2 prep/talk, rounding-off, report) and live practice (intro, asking, recording, answers, summary with bands) identical to master with mocked API/mic/voice |

## D: waiting for David's decision (behaviour / security / data)
- CODE-02 dependency upgrades — done (opt/deps, approved by David): next + eslint-config-next 16.2.10 → 16.5.3 (newest 16.x; brings postcss 8.5.23, sharp 0.35.6), `npm audit fix` inside the existing ranges (nanoid 3.3.20, source-map-js 1.3.0, baseline-browser-mapping, dev tree); `npm audit` (prod and all) 7/19 → 0 (was 1 critical + 4 high in prod). Backend `go 1.26.12`, echo v4.15.4 → v4.16.6, x/net 0.56 → 0.65, x/crypto 0.62, x/text 0.45, x/sys 0.51, x/sync 0.25, x/time 0.16; govulncheck 32 reachable → 0 (none in imported packages or required modules either). No API breaks; echo's new RealIP default does not apply (main sets `IPExtractor`). One reasoned lint disable for the new `no-location-assign-relative-destination` rule (`lib/http.ts`, full reload to /login on purpose). `next dev` 16.5 now rewrites the managed blocks in `frontend/AGENTS.md` (committed so the tree stays clean). `.github/dependabot.yml`: gomod /backend, npm /frontend, github-actions /, weekly, minor/patch grouped. Checks: go vet + `go test -race`, tsc, lint, check-ui, `npm test` (358), `next build`, browser smoke 390/1280 (login, dashboard, practice, listen, games; no console errors), both Docker images build (api 38.5 MB, web 220 MB).
- CODE-03 + CODE-05 atomic refresh-token rotation + DB transactions (reset password, refresh). **Done (opt/auth-sec):** one conditional `UPDATE ... RETURNING` + new token in one tx (two parallel refreshes: exactly one wins, the other 401); reuse detection (a token rotated > 30 s ago revokes all of the user's refresh tokens; logout/reset-revoked tokens are only refused), migration `000021_refresh_token_rotated`; `repository.WithTx` / `AuthTxRunner`, reset password in one tx; `apiFetch` repeats the call once after a failed refresh (multi-tab race). Postgres tests `service/auth_db_test.go`, `repository/tx_db_test.go`. Vocab `AddCard` / review `Upsert` loops not changed yet.
- CODE-04 JWT_REFRESH_PEPPER unused: use it as HMAC key (everyone logs in again) or remove it.
- CODE-06 put `/api/tts` cache misses behind the AI quota. **Done (opt/auth-sec):** a separate daily limit, not the AI quota: `TTS_DAILY_MISS_LIMIT` (default 300, 0 = none) counts only Azure cache misses per learner per UTC day (in memory, like the AI quota); failed misses do not count; over it → 429 with a message. Frontend: a 429 pauses Azure clips for 15 min (`lib/tts-pause.ts`, prefetches stop too) and the browser voice is used silently; dictation, transcript and notebook play through `speakNatural` (browser-voice fallback, no error banner). Tests `handler/tts_limit_test.go`, `scripts/tts-pause.test.mjs`.
- CODE-07 `/uploads/*` voice recordings served without auth. **Done (opt/auth-sec):** `handler/uploads_handler.go` behind `RequireAuth`: `<uuid>.wav` only to the attempt's owner (`pronunciation_attempts.audio_url`), `lessons/<uuid>.<ext>` by the lesson rule (shared or own, `lessons.audio_path`), `tts/<sha1>.mp3` to any signed-in learner; unknown / other learner's / deleted file → 404; `Cache-Control: private, max-age=86400` instead of 1-year `immutable`; `http.ServeContent` (Range, 304). Frontend: all stored audio was already same-site `<audio src>` (no cross-origin `new Audio(url)`); `<StoredAudio>` and the lesson player renew the session and reload once after a 401 (`lib/media-reload.ts`). Tests `handler/uploads_handler_test.go` (401/404/200/206/304), `repository/audio_access_db_test.go`, `scripts/media-reload.test.mjs`.
- CODE-13 COOKIE_SECURE default, minimum secret length.
- CODE-22 drop unused tables (sessions, vocab_gaps, progress_snapshots), clean expired tokens.
- CODE-27 delete the 13 MB design bundle `thi-t-k-trang-web-h-c-ti-ng-anh/`.
- CODE-28 security headers / CSP.
- UI-06 regroup navigation and use one name per page (Notebook/Words/review).

## Round E: low-priority polish (David: "Continue", 27/12)
| # | Item | Status |
|---|------|--------|
| E1 | UI-13 heading levels (one h1 per page, card titles as h2, welcome/not-found get h1 + main) | todo |
| E2 | UI-14 one card padding scale; UI-16 one back-link style (`.ds-back`) | todo |
| E3 | UI-23 eye icon for show/hide password; UI-32 login/register error without layout jump + `aria-invalid`/`aria-describedby` | todo |
| E4 | UI-24 welcome page (h1, styled Later, clear Save); UI-26 themed inline confirm instead of `window.confirm/alert` on listening delete | todo |
| E5 | UI-27 header title doesn't move between pages; UI-28 phone stat tiles 2 per row; UI-29 listening library shows lessons first on phones (form collapsed when lessons exist) | todo |
| E6 | UI-18 Vietnamese titles in one language style | todo |
| E7 | CODE-08 i18n without Echo in services; CODE-09 business rules from handlers into services; CODE-18 one route-registration style | todo |
| E8 | CODE-16 one frontend HTTP client and error type; CODE-19 validator for all request structs | todo |
| E9 | CODE-21 tests for auth handler cookies, JWT middleware, `lib/http.ts`; CODE-23 missing DB indexes; CODE-24 backend runtime alpine bump + HEALTHCHECK (root kept: PVC ownership) | todo |

## Later (Low, not planned yet)
UI-15 and UI-20 were done in round C. Still later: CODE-20 typed response DTOs, CODE-25 (SHA-pinned actions, `:latest`: David), CODE-29 shared quota state (only with more replicas), CODE-30 client error reporting.
