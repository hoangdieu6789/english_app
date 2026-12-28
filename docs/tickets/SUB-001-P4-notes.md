# SUB-001 P4 build notes: teachers, classes, join codes, summary-only class progress

Branch `feat/sub-p4-classes` (from `feat/sub-p3-payos` 7204e75; P3 had not moved at the end, so
no merge was needed). Plan: `SUB-001-subscription-rbac-plan.md` §9 (Teachers, organisations,
classes), [BR] default answer 9 (only teachers the owner marks; aggregates only, **no
recordings**), §1–3 RBAC patterns. Nothing pushed, merged or deployed.

## Commits

| Commit | What |
|---|---|
| 9d9adad | Migration 000028 + `db/queries/classes.sql` (sqlc v1.31.1) + class repository |
| 7840a2d | Teacher role, permissions, class service / handler / DTOs, routes, wiring, tests, route golden |
| f7d7200 | Frontend: /teacher, /teacher/classes/[id], /join/[code], Settings → Classes, admin Classes tab, owner can set teacher, vi/en, tests |
| 2fa388f | Fixes from the browser check |
| (this) | These notes, plan status line |

## Decisions

- **Who makes a teacher:** the owner only. `PUT /api/admin/users/:id/role` needs
  `admin.roles.write` (owner-only since P1), and teacher is now in `rbac.Assignable`
  (learner / teacher / admin). An admin cannot (403); the change is audited as `user.role.set`
  and signs the user out everywhere (P1 behaviour). Teachers are **not** given by invite
  (`rbac.InviteRole` stays admin / learner, matching the `invites` CHECK): plan answer 9 says the
  owner marks existing accounts.
- **Owner is also a teacher** (has `classes.manage` + `class.progress.read`, own classes only).
  **Admins are not teachers**: they get `admin.classes.read` (the list: name, teacher, member
  count, joining on/off, status; no join codes, no learner data).
- **Row-level authorization in SQL, not RLS** (plan §9): every teacher query takes the class id
  **and** `teacher_id = actor` (`classes.sql`), so another teacher's class is 404, the same as a
  class that does not exist. Member data comes only from memberships with `left_at IS NULL`.
- **Summary counted from the join on**: practice before joining stays private. Per current
  member: streak (local days, `?tz=`, default Asia/Ho_Chi_Minh), scored answers 7 / 30 days and
  since joining, average pronunciation (overall) and fluency score (30 days), average AI IELTS
  band estimate (rubric v2, 30 days, rounded to 0.5) with the count of banded answers, last
  active. No audio URL, reference / recognized text, word or phoneme data, or attempt rows ever
  leave the DB (aggregates in one `LATERAL` per member). "Last active" = last scored answer
  (`pronunciation_attempts`), not other activity.
- **Consent**: joining needs `"consent": true`; the join page shows the class, the teacher's
  e-mail and exactly what is shared / never shared (the API's `shares` list). The membership
  stores `joined_at` and `consent_version` (`2026-12-class-v1`, backend
  `service.ClassConsentVersion` = frontend `lib/classes.ts`; a test keeps them equal). Leaving or
  being removed ends access at once; rows are kept with `left_at` + `left_reason` (left / removed)
  for the audit trail; rejoining creates a new row.
- **Join codes**: 8 characters from `A-Z 2-9` without I, O, 0, 1 (32^8 ≈ 1.1e12), random,
  stored in clear (the teacher copies it again; it is a shareable class code, not a credential),
  unique while set, expiry default 14 days (1–90 on rotation). New code = old one stops at once;
  "joining off" clears it; archive clears it too. Codes of a demoted or disabled teacher stop
  working. The code reaches the API only in POST bodies (`/classes/preview`, `/classes/join`);
  the `/join/<code>` page URL does contain it (the task asked for that path) — low risk for a
  shareable, expiring code, but it is visible to the Next.js server log / ingress.
- **Brute force**: per learner, at most 10 code attempts (preview + join) per fixed 15-minute
  window, **in Postgres** (`class_join_attempts`, one atomic upsert claimed before the lookup, so
  parallel guesses cannot pass the limit; survives restarts and is shared by replicas). A right
  code refunds its attempt (only wrong codes use the budget); while locked even the right code
  waits. Plus a per-IP limit of 30/min on the two routes (in memory, like the auth limit).
- **Limits**: 50 open classes per teacher, 200 current members per class, class name 1–80
  (whitespace collapsed).
- **Demoted teacher**: classes stay in the DB but every teacher route is 403 and their codes stop;
  learners still see the class under Settings and can leave. Re-promotion restores access.
- Delete removes the class and its memberships (FK cascade); the audit log keeps
  `class.delete` with the member count and the earlier join/leave rows.

## Schema (000028_classes; up → down 1 → up gives the same `pg_dump -s`)

- `classes`: `teacher_id` (FK users, cascade), `name` (CHECK 1–80), `join_code` (CHECK
  `^[A-HJ-NP-Z2-9]{8}$`, partial UNIQUE where not null), `join_code_expires_at` (CHECK both or
  neither), `archived_at`, `created_at`, `updated_at`; indexes on (teacher, created) and created.
- `class_members`: BIGSERIAL id, `class_id` / `user_id` (cascade), `joined_at`,
  `consent_version`, `left_at`, `left_reason` (left | removed; CHECK both or neither, left ≥
  joined); partial UNIQUE (class, user) WHERE `left_at IS NULL`; index (user) for current rows.
- `class_join_attempts`: `user_id` PK (cascade), `window_start`, `attempts`.
- Down drops the three tables; users keep a `teacher` role (allowed by the 000024 CHECK).

## Permission matrix additions (backend/internal/rbac)

| permission | owner | admin | teacher | learner |
|---|:-:|:-:|:-:|:-:|
| classes.manage (own classes, codes, members) | yes | - | yes | - |
| class.progress.read (summary of current members of own classes) | yes | - | yes | - |
| admin.classes.read (all classes, list only) | yes | yes | - | - |

Role assignment: owner sets learner / teacher / admin (`admin.roles.write`); invites give
learner / admin only.

## Routes (routes.golden: 15 new; route table now also fails a `/api/teacher` route without auth + perm)

| Route | Guard |
|---|---|
| GET/POST `/api/teacher/classes` | auth + classes.manage |
| GET/PATCH/DELETE `/api/teacher/classes/:id` (`{name?, archived?}`) | auth + classes.manage, own class |
| POST/DELETE `/api/teacher/classes/:id/code` (`{days?}` new code / joining off) | auth + classes.manage, own class |
| GET `/api/teacher/classes/:id/members` | auth + classes.manage, own class |
| DELETE `/api/teacher/classes/:id/members/:userId` | auth + classes.manage, own class, current member |
| GET `/api/teacher/classes/:id/progress?tz=` | auth + class.progress.read, own class |
| GET `/api/classes` (my classes) | auth |
| POST `/api/classes/preview` `{code}` | auth + per-IP 30/min (`authRateLimit=true`) + per-learner DB limit |
| POST `/api/classes/join` `{code, consent}` | same |
| POST `/api/classes/:id/leave` | auth, own membership |
| GET `/api/admin/classes?q=&page=` | auth + admin.classes.read |

Errors carry `{code, message}` (vi/en): `class_not_found`, `member_not_found`, `class_invalid`,
`class_too_many`, `class_archived`, `class_code_invalid` (404), `class_join_limited` (429),
`consent_required` (400), `class_full`, `class_own` (409), `forbidden`.

Audit actions (target `class`): `class.create`, `class.update`, `class.archive`,
`class.unarchive`, `class.delete`, `class.code.regenerate` (days + expiry, never the code),
`class.code.disable`, `class.member.join` (actor = learner, consent version),
`class.member.leave`, `class.member.remove` (actor = teacher). Role → teacher: `user.role.set`.

## Tests

Backend (`internal/handler/class_db_test.go`, real Postgres, real router + permission middleware):
- `TestDBClassTeacherFlow`: learner 403 → owner sets teacher (audit) → same token works; name
  validation; create (code format, link, ~14-day expiry, audit); rename; new code stops the old
  one, audit detail has no code; joining off; expired code refused and shown as off; archive
  clears the code, new code on archived = 409, reopen; delete + audit; 50-class cap → 409.
- `TestDBClassIDOR`: teacher B on all 9 teacher routes of A's class → 404 and nothing changed;
  B's list excludes A's class; bad ids 400; learner and admin → 403 on every teacher route;
  no token 401; non-member not in progress, remove non-member 404; B's own class never shows A's
  learner; leave a class you are not in 404; teacher cannot join own class (409); admin list
  without codes / learner ids, learner + teacher 403 on it; demoted teacher 403 + codes stop;
  disabled teacher 403 `account_disabled` + codes stop.
- `TestDBClassJoinLeaveAndPrivacy`: preview (lower case + dash accepted, teacher e-mail,
  shares list); join without consent 400; no token 401; join twice = one row + one audit;
  consent version + joined_at stored; my classes; progress body has no secret / audio / transcript
  text (seeded attempts carry them); counts, averages, band, streak only after joining (moving
  the join back brings older practice in); bad tz 400; remove → gone at once + audit, rejoin =
  new row (2 rows kept); leave → gone at once + audit, leave twice 404; member count; vi message.
- `TestDBClassJoinBruteForce`: right codes never use the budget; **50 parallel wrong codes from
  50 IPs → exactly 10×404, 40×429 `class_join_limited`**; right code refused while locked;
  after the window it works and the counter is 0; per-IP: 35 accounts from one IP → 4–5 refused.
- `TestDTOClassProgressHasNoPrivateFields`: pins the exact JSON key set of the progress answer,
  rejects audio/url/transcript/text/word/phoneme-like keys, pins the domain struct fields,
  rounding and nulls.
- Updated: `TestDBAdminPrivilegeEscalation` (admin cannot make a teacher; owner can, audited;
  demote back), `TestAdminRoutesRealGuard` (25 admin routes), `TestPermissionMatrix`,
  `TestAssignableAndRank`; unit `TestNormalizeClassCode`, `TestNewClassCode`,
  `TestCleanClassName`.

Frontend: `scripts/classes.test.mjs` (code rule, consent version and shared fields equal to the
backend, vi/en keys, helpers, sorting, no private field in the type), `scripts/roles.test.mjs`
(teacher assignable, `canTeach`).

## Frontend

- Account menu "Teaching / Giảng dạy" for teachers and the owner → `/teacher` (create class,
  list with member count and code chip). Other roles get a "for teachers only" state.
- `/teacher/classes/[id]`: join code card (big code, expiry, link, copy code / copy link, new
  code, joining off), learners table (streak, answers 7/30, avg score, band AI estimate, last
  active + "inactive 7+ days" chip, joined date, remove with inline confirm), class settings
  (rename, archive/reopen, delete with confirm). Phone: the table turns into cards.
- `/join/<code>`: class, teacher e-mail, what the teacher sees / never sees, consent checkbox
  (message + focus when unticked), states for wrong/expired code, rate limited, own class, joined.
- Settings → Classes (`#classes`): enter a code → `/join/<code>`; my classes with Leave (confirm).
- Admin → Classes tab (list only); class audit actions labelled; owner can pick "Teacher" in the
  user role radio.

## Browser check (mock, http://localhost:3261)

Mock `~/.hermes/cache/scratch/sub4-ui/classes-mock.js` (on top of the P1 and P3 mocks; codes
ABCD2345 valid, ZZZZ9999 limited, MMMM7777 own). 390 and 1280, vi and en: teacher list, create,
class detail (code card, table, remove confirm with focus on Cancel, new code), non-teacher state
and no menu link, account menu link for a teacher, Settings → Classes (bad code error with
`aria-invalid`, list, leave), join page (consent error + focus, join → done, my classes updated;
404 / 429 / 409 states), admin Classes tab. One visible h1, no text under 14 px, no horizontal
page overflow at 390 / 1280.
Found and fixed: the learners table overflowed the page at 1280 (sr-only text in scrolled cells
escaped the scroll box; too many columns) → `position: relative` on the scroll box, answers
7/30 merged, joined date under the e-mail; consent list had no bullets; duplicate class row on
the join page; "Actions" label on phone cards.

## Checks (2026-12-28, final commit)

- Backend: `gofmt -l` clean; `go vet ./...` OK; `sqlc diff` (v1.31.1) clean;
  `CI_REQUIRE_DB=1 go test -race -count=1 ./...` 14/14 packages ok; `govulncheck@latest`:
  no vulnerabilities.
- Migrations: up → down 1 → up, `pg_dump -s` identical (apart from pg_dump's random
  `\restrict` token); the 27 dump has no class objects.
- Frontend: `tsc --noEmit` clean, `npm run lint` clean, `npm run check-ui` OK, `npm test`
  425/425, `next build` OK (`/teacher`, `/teacher/classes/[id]`, `/join/[code]`).
- Container left running: `speakup-sub4-pg` (postgres:16-alpine, 127.0.0.1:55441,
  throwaway). Remove with `colima ssh -- docker rm -f speakup-sub4-pg`.

## Not built / left

- Organisations and seats (plan §9: org-paid Premium for members), class assignments,
  leaderboards, weak sounds/words per learner (plan §9 lists them; left out to keep the summary
  minimal), teacher hearing recordings (answer 9: never without a later opt-in).
- Teacher-side CSV export; per-class notifications.
- The per-IP join limit is in memory (per replica), like the auth limit; the per-learner limit is
  in Postgres.
- Streak test uses "today" in Vietnam time: a run exactly around local midnight could flake.
- Existing learners have no terms re-consent yet (P1-b); the class consent is separate.
- Business gate from the review still applies: P4 only after ≥1 tutor with ≥10 students asks and
  ≥20 paying learners.


## Review fixes (integration branch `integ/sub-p124`)

Review FAILED with 1 CRITICAL. **Migration 000028 was edited in place** (never deployed).

| Commit | What |
|---|---|
| 890e456 | Backend: consent v2, removed learners, `/join#CODE` links, name characters, code days error, FK indexes, tests |
| c10cbfc | Frontend: consent v2 strings, `/join#CODE` page kept through sign-in, full / own / removed states, tests |
| (notes commit) | These notes |

**CRITICAL: the consent omitted data the teacher sees.** `/members` and `/progress` return the
learner's e-mail and join date, so `classSharedFields` (dto_class.go) and `CLASS_SHARED`
(lib/classes.ts) now start with `email`, `joined` (en/vi `classes.share.email|joined`), and the
version is `2026-12-class-v2` on both sides. `TestClassConsentCoversEveryMemberField` maps every
JSON field of the member list and the progress table to a consent entry (a new field fails until
it is listed); `scripts/classes.test.mjs` checks the version, the two fields and the backend list.
The teacher hint no longer says learners see "exactly what you can see" (now: "the full list of
what you will see about them"); the checkbox agrees to "the information above".

**Suggestions done.**
- A removed learner cannot rejoin with the same code: `classes.join_code_set_at` (set with every
  code, NULL when joining is off, CHECK-paired with `join_code`); preview and join refuse a
  learner with a `removed` row whose `left_at` is after it → 403 `class_removed` (vi/en). A new
  code lets them in. Leaving by themselves does not block. The remove dialog says so.
- Join links are `FRONTEND_ORIGIN/join#CODE`: `app/join/page.tsx` reads the fragment, removes it
  with `replaceState` (like `/register#invite=`), also on `hashchange`. `/join/[code]` stays as a
  fallback; both use `components/classes/join-view.tsx`.
- Signed out: the join page saves the code in sessionStorage (`speakup.pendingJoin`, 1 hour,
  taken once); login and register go on to `/join#CODE` instead of /dashboard or /welcome; the
  join view clears it once signed in.
- The join page tells 409 `class_full` from `class_own`, and shows `class_removed`.
- Class names with control or format characters (Unicode Cc/Cf: NUL, bidi overrides, zero-width,
  BOM) → 400 `class_invalid` (NUL used to give a 500).
- Join code days outside 1..90 → 400 `class_code_days` (own message).
- `class_members`: plain indexes on `class_id` and `user_id` (the partial user index is replaced).

**Live check** (real API, fresh DB): signed out, `/join#CODE` → /login with the code saved and
the fragment gone; signing in as the learner landed on `/join` with the consent list (e-mail,
join date, streak, …); joining worked; after the teacher removed the learner the same link showed
"You can't join with this code"; NUL / bidi names → 400; `days: 91` → 400.

**Gates (2026-12-28, integration branch after these commits).** Backend: `gofmt -l` clean,
`go vet ./...` OK, `sqlc diff` (v1.31.1) clean, `CI_REQUIRE_DB=1 go test -race -count=1 ./...`
14/14 packages ok on a fresh throwaway DB (0 skipped), `govulncheck@latest`: no vulnerabilities.
Migrations on a fresh DB: up → down -all (0 tables) → up, and down 2 → up: `pg_dump -s`
identical; the 26 dump has no P3/P4 object. Frontend: `tsc --noEmit`, `npm run lint`,
`npm run check-ui` OK, `npm test` 457/457, `next build` OK (`/join`, `/join/[code]`,
`/unsubscribe`, `/upgrade/orders/[id]`).

## Review round 2 fixes (integration branch `integ/sub-p124`)

| Commit | What |
|---|---|
| 388d7df | Backend: consent version on join / re-join, no `attemptsSinceJoined`, visible class names, consent test walks every teacher route |
| 4d1bc06 | Frontend: `/join/[code]` deleted, pending code only when signed out, cleared on logout, `consentVersion` sent |
| 9b843a3 | IELTS results: `plan_limit` = locked (+ /upgrade), `usage_unavailable` = try again |
| (notes commit) | These notes |

**C1 consent covers every teacher field.** `attemptsSinceJoined` is gone from the progress DTO
(the UI never showed it). `TestClassConsentCoversEveryMemberField` no longer lists DTO types: it
calls every GET route under `/api/teacher` of the real router (from `e.Routes()`) for a class with
a member who practised, walks every JSON object, and every object with `userId` or `email` may
only have keys mapped to a consent entry; it also checks the member data was really seen.
Mutation: putting `attemptsSinceJoined` back fails it.

**Consent version from the client.** `POST /api/classes/join` takes `consentVersion` (the page's
`CLASS_CONSENT_VERSION`); anything else → 409 `consent_outdated` (en/vi: "the text changed,
reload"). A current member joining again with a newer version gets it stored
(`class_members.consented_at`, audit `class.member.reconsent`). `TestDBClassConsentVersionOnJoin`.

**Class names** need one visible letter or digit: only U+3164 / U+115F / U+FFA0 fillers, U+2800
braille blanks or punctuation → 400 (`TestDBClassNameNeedsAVisibleCharacter`; mutation checked).

**C2 shared browser.** `app/join/[code]` deleted (P4 never reached origin/master). `/join` saves
the pending code only when there is no session user; `useLogout` clears it.

**I1 (master's IELTS results).** `lib/ielts-result.ts` maps `plan_limit` → `locked` (wins over
`unavailable` and everything else) and `usage_unavailable` → `retry`. Practice result, live
summary, band summary and mock report say "today's full AI reports are used up" (en/vi
`ielts.result.why.locked`, `q.unscored.locked`, `locked.title|cta`) with one /upgrade link;
RubricPanel in "More feedback" no longer adds a second locked card. Tests in
`scripts/ielts-result.test.mjs` use the real Go rubric JSON of a locked answer
(`scripts/fixtures/rubric-locked-*.json`, dumped from `PronunciationService.SubmitAttempt` with
`GradingLocked`).

**Live check** (real API on a fresh DB, `next dev`, browser): signed in as A, `/join/<code>` →
404, `/join#CODE` shows the class and saves nothing, a hash change saves nothing; a pending key
left by an older build is removed by Sign out; B signing in on the same tab lands on /dashboard
(not A's class). Signed out → `/join#CODE` → login → back on `/join`, join works. A page sending
the old version shows "The consent text has changed". API: stale version → 409
`consent_outdated`. A temporary page with the real `plan_limit` rubric showed "Full AI scoring is
used up for today" + "Unlock all scores with Premium", 0 extra locked cards in More feedback, no
"could not score"; the `usage_unavailable` rubric showed "try again", no /upgrade link.

**Gates (2026-12-28, after the round-2 commits).** Backend: `gofmt -l` clean, `go vet ./...`
OK, `sqlc diff` (v1.31.1) clean, `govulncheck@latest`: no vulnerabilities.
`CI_REQUIRE_DB=1 go test -race -count=1 ./...` **6 runs in a row on ONE fresh migrated DB**:
run 1–6 each rc=0, 14/14 packages ok, 0 failed, 0 skipped (33 s, 28 s, 27 s, 28 s, 27 s, 29 s).
Plus the exact CI path (throwaway postgres:16-alpine, migrations in the `postgres` database as in
ci.yml): 14/14 ok. Migrations: up → down -all (0 tables) → up, `pg_dump -s` identical (2261
lines). Frontend: `tsc --noEmit`, `npm run lint`, `npm run check-ui` OK, `npm test` 462/462,
`next build` OK (`/join`, no `/join/[code]`).

## Review round 3 fixes (integration branch `integ/sub-p124`)

Round 3 (fail-closed) FAILED on classes / integration (C1 join after `consent_outdated`, C2 speech
details header, C3 emoji class names). Payments: see the P3 notes.

| Commit | What |
|---|---|
| 419540f | Class names: emoji / symbols accepted, own errors for blank and hidden names; daily AI limit 429 names that limit; quota log line; sentence fallback |
| eea6874 | Web: Reload keeps the join code, speech details header reason, lock icon, paywall for the daily AI limit |
| (notes commit) | These notes |

**Dev databases.** 000028 gained `class_members.consented_at` in round 2 and 000027 changed again
in round 3 (both edited in place, never deployed). A dev DB that already ran them must run
`migrate down 2` and then `up`, or
joins fail on the missing `consented_at` column.

**C1 (consent_outdated lost the code).** The "consent text has changed" card now has a **Reload**
button (`reloadJoinWithCode`): it puts the code back in the fragment (`history.replaceState` to
`/join#CODE`) and reloads the page. A plain `location.replace('/join#CODE')` from `/join` would
only change the fragment (no load, the old bundle and consent text stay), so the reload is
explicit. The text says the code is kept (en/vi). Test in `scripts/classes.test.mjs`.
Browser check (real API, fresh DB, `next dev`): signed in, `/join#CODE`, the page's join body
forced to an old consent version → "The consent text has changed" + Reload; Reload → a real
page load (navigation type `reload`, a page marker and the fetch override gone), the class
preview shows again with no pending code stored, tick + Join → "You joined 🎓 Lớp fix3".

**C2 (speech details header).** Without a named grader the line under "Speech details" uses the
same reason as the summary (`graderLineKey` → `unscoredReason`): `plan_limit` → "Locked: today's
AI reports are used up", `usage_unavailable` → "Not scored: try again in a moment", declined
answers → their reason; `rubric.notGraded` ("AI could not grade this answer") only for a real
grader failure. The mock report and the live summary show a `lock` icon when the answers were
locked (plan limit or the daily AI limit), like the practice result (`noBandIcon`). Tests in
`scripts/ielts-result.test.mjs` (en/vi keys checked).

**C3 (visible class names).** A name needs one visible character: a letter or digit, or a symbol
(Unicode So/Sk: emoji, regional-indicator flags, ★, ˆ). "🎓", "🔥🔥🔥", "📚 ✨", "★★★", "💯", "🇻🇳"
are accepted; a zero-width joiner inside an emoji sequence ("🧑‍🏫") is allowed, every other
Cc/Cf character is not. Names of only blank fillers (U+3164, U+115F, U+1160, U+FFA0, U+2800,
U+17B4, U+17B5) or punctuation → 400 `class_name_blank` ("needs at least one letter, digit, symbol
or emoji that you can see", en/vi); control / format characters → 400 `class_name_hidden`;
`class_invalid` ("1 to 80 characters") is left for empty or too long names. Tests:
`TestCleanClassName`, `TestDBClassNameNeedsAVisibleCharacter` (create + rename), the control
character cases in `TestDBClassTeacherFlow`. Live: the API created "🎓 Lớp fix3".

**Smaller fixes.**
- Paywall for the daily AI limit (`AI_DAILY_LIMIT_PER_USER`): the 429 body has `cap: true` and the
  message names that limit ("You have used today's 3 AI turns (the daily AI limit of every
  account)…", en/vi); the dialog title is "Today's AI turns are used up" and the note says the
  limit is the same on every plan, never "You are on Premium" for a Free learner
  (`paywallNoteKind`, `TestQuotaMessageCap`, `scripts/billing.test.mjs`).
- The quota log line has no empty plan: `quota exceeded: ai_total 3 per day (daily AI limit)`.
- Built-in sentence fallback: when every built-in sentence was seen lately, the one seen longest
  ago comes back, never the sentence just shown
  (`TestStarterFallbackNeverRepeatsTheLastSentence`, 30 rounds).

**Gates.** Same run as the P3 notes (round 3): backend 14/14 packages ok, race ×3 on one fresh
DB, sqlc diff clean, govulncheck clean, migrations identical; frontend tsc, lint, check-ui,
`npm test` 466/466, `next build` OK.


## Review round 4 fixes (integration branch `integ/sub-p124`)

Round 4 FAILED on payments (see the P3 notes); the classes / web suggestions are done here.

| Commit | What |
|---|---|
| 77c9498 | Class names: subdivision flags, ZWNJ/ZWJ in Persian / Indic words, stray variation selector refused |
| 095bd63 | Web: teacher create/rename count code points; locked copy names the plan; new payment alert labels |
| (notes commit) | These notes |

**Class names.** TAG characters (U+E0020..U+E007F) are accepted only inside a subdivision flag: a
run right after U+1F3F4 that ends with exactly one CANCEL TAG (🏴󠁧󠁢󠁳󠁣󠁴󠁿, 🏴󠁧󠁢󠁥󠁮󠁧󠁿). ZWNJ / ZWJ are accepted between a letter
(or a mark such as a virama) and a letter of the SAME joining script (Arabic, Syriac, N'Ko,
Mongolian, Devanagari, Bengali, Gurmukhi, Gujarati, Oriya, Tamil, Telugu, Kannada, Malayalam,
Sinhala, Myanmar, Khmer, Tibetan): "می‌خواهم", "क्‍ष". Still `class_name_hidden`: a joiner at the
start or end, between Latin letters (`A\u200dB`) or between two scripts, loose TAG characters, a
variation selector (U+FE00..FE0F, U+E0100..E01EF) at the start or after a space
(`TestCleanClassNameJoinersAndTags`; `TestCleanClassName` unchanged).

**Teacher forms.** Create and rename no longer use `maxLength={80}` (UTF-16 units: 80 emoji were
cut at 40). They count like the API (`classNameLength`: spaces collapsed, code points), show
"A class name can have at most 80 characters (this one has N)." (en/vi, `aria-invalid`) and do not
submit over 80; the input keeps a loose 320-unit cap. Test in `scripts/classes.test.mjs` (80 🎓 =
160 units accepted, 81 refused, 👨‍👩‍👧 = 5).

**Locked copy.** A trial's AI limit is for the whole trial, so the locked texts name the plan, not
"today": "Locked: your plan's AI reports are used up" (`ielts.result.q.unscored.locked`), "Your
plan's full AI scoring is used up" (card title), `ielts.result.why.locked`, `rubric.reason.plan_limit`,
`rubric.locked.body`, en and vi ("Đã khoá: gói của bạn đã hết lượt chấm AI"). Test in
`scripts/billing-payos.test.mjs` (no "today" / "hôm nay" in these keys; every alert kind the DB
allows has an en and a vi label).

**Gates.** Same run as the P3 notes (round 4).


### Rounds 5-7: class names use an allow-list

A class name may hold only letters, marks (at most 6 on one character), numbers, punctuation,
symbols and the plain space. A few sequences are allowed only in context: ZWJ inside an emoji
sequence, ZWNJ/ZWJ between letters of a joining script (Persian, Indic), TAG characters only in
the RGI subdivision flags (England, Scotland, Wales), FE0E/FE0F only after a symbol, one of the
emoji with a punctuation/math/letter base (‼ ⁉ ℹ ↔ ⤴ ◻ 〰 〽 ...) or inside a keycap (1️⃣).
Everything else is refused (`class_name_hidden`): controls, format characters, unassigned and
private-use code points, noncharacters, other variation selectors (IVS included, on purpose),
U+034F, the Mongolian variation selectors, and blank fillers next to visible text. A name made
only of fillers or punctuation is `class_name_blank`.

**Accepted residual risk.** A teacher can still vary the optional ZWJ / ZWNJ / FE0E / FE0F
between characters that allow them (about 1-2 bits per such character) without changing what
learners see. This cannot fake or hide what a learner reads (no bidi overrides, no invisible
letters), class names never reach an LLM prompt or the logs, and they are shown only to the
teacher, the class members and admins. Closing it fully would need the Unicode emoji data files
(RGI ZWJ sequences, emoji-variation-sequences) and per-script joiner rules in the code; not
worth it for this field. Revisit if class names are ever sent to an LLM or shown publicly.
