# CLS-002 A1 + A2 notes: class homework and class seats

Branch `feat/cls-002-assignments` (from `plan/class-assignments` = master d6ddfbe + the plan).
Plan: `docs/tickets/CLS-002-class-assignments-plan.md`. Built with the plan's default answers
(section 8): the tutor pays through class seats; no teacher-written questions; the teacher sees
bands + 4 criteria only (no recordings, no transcripts); a learner who leaves loses their homework
results at once; no mock tests as homework; notifications = in-app card + "Copy message for Zalo";
no centres.

## What was built

### A1: assignments + consent v3
- **Migration 000029** (`class_assignments`): `class_assignments` (class, creator, kind
  `ielts_part1 | ielts_part23 | word_list`, title, note, question set, due, closed), frozen
  `class_assignment_items` (position 0-39, task type `part1|part2|part3|word`, prompt, cue points,
  vocab word), `class_assignment_results` (one row per learner × item: tries, band, 4 criteria
  bands as JSON, word score, who paid, first/last time; **no text column**),
  `class_assignment_attempts` (attempt → item link). FKs cascade from the class / assignment;
  indexes for the teacher list, learner list and vocab ids. Down migration drops all four.
- **Teacher** (`/api/teacher/...`, P4 guards, own class only, else 404):
  - `GET /question-sets?part=part1|part23&q=&classId=` (shared bank, "given before" badge),
    `POST /word-lists/check` (known / unknown / duplicate; forms map to headwords).
  - `GET|POST /classes/:id/assignments`, `GET|PATCH|DELETE /classes/:id/assignments/:aid`
    (edit title / note / due, close / reopen; delete only without answers → 409
    `assignment_has_results`). Due default: +7 days 23:59 Vietnam time; max 180 days. Note: 500
    characters, class-name allow-list per character + line breaks. Limits: 20 open and 10 new a
    day per class. Audit: `assignment.create|update|close|reopen|delete`.
  - `GET /pool`: seats and this month's pool per own class, Premium flag, price list.
- **Learner**: `GET /api/assignments`, `GET /api/assignments/:id` (current members only, else
  404), `POST /api/classes/:id/consent` (re-consent to v3; old version → 409 `consent_outdated`;
  audit `class.member.reconsent`).
- **Answers**: `POST /api/pronunciation/attempts` and `/word` take `assignmentId` + `position`.
  `middleware.MeterHomework` checks them BEFORE any unit is taken (current member, assignment
  open, class not archived, the item exists and matches the task type) and claims one of 2
  graded tries atomically (`HwClaimTry`); a failed call gives the try back. The server uses the
  frozen item prompt / set, not what the page sent. The attempt is linked to the item; the bands
  are copied into the result now and again when the background grading finishes
  (`PronunciationService.SetGradedHook`, attempt row locked so the two never miss each other).
  Word answers store the score and add the word to My words (`review_words`).
- **Consent v3** `2026-12-class-v3` (backend + `lib/classes.ts`): new shared fields
  `homeworkDone`, `homeworkBands`, `homeworkWords` (join page and consent banner list them).
  Members on v2 show as "Waiting for consent" with no results, tries, times or averages, and are
  left out of the list counts, until they agree from the dashboard / homework page banner.
  `TestClassConsentCoversEveryMemberField` now walks every GET `/api/teacher` route (including
  both assignment kinds) and fails on any member key without a consent entry.
- **Leave / remove** deletes the learner's results of that class in the same transaction (count in
  the audit detail). The learner's own attempts stay in their history.
- **Frontend**: class page tabs Learners / Homework (`?tab=assignments`), create form (type →
  topic search + preview or word list with live check → due / title / note), list with done /
  late / avg band / waiting counts, Copy message for Zalo (vi template + `/assignments/<id>`
  link), result table (status, done, band + FC/LR/GRA/P per question, word score with ✓ at 60,
  last answer, average row; cards on phones). Learner: dashboard card (up to 3 open), `/assignments`
  (To do / Done), `/assignments/[id]`, `/practice?assignment=<id>` (the IELTS screen with the set
  fixed: no tabs, other topic, done sets, live mode or follow-ups; Part 2 → Part 3 → back), word
  drill on the assignment page.

### A2: seats + pool
- **Migration 000030** (`class_seats_pool`): `class_seat_grants` (class `ON DELETE SET NULL` so
  money history stays, teacher, seats 1-200, source `trial|founding|manual_payment|grant`,
  months, period, amount, bank reference, reason, cancel), one-trial-per-teacher unique index,
  `class_pool_usage` (class × metric × UTC month), `class_pool_daily` (learner × UTC day),
  `usage_events.assignment_id` (+ index) for cost per assignment.
- **Grants** `POST /api/admin/classes/:id/seats` (route `admin.users.grant`): trial (10 seats, 30
  days, once per teacher) and free grants (reason required) by owner or admin; paid grants need
  `admin.billing.write` (owner), a bank reference and exactly the price: 49,000 ₫/seat/month
  (min 5 seats), 129,000 ₫/seat for 3 months, founding 35,000 ₫/seat/month for 1-12 months (first
  10 teachers, within 12 months of their first founding grant). `POST /api/admin/seats/:id/cancel`
  (owner, reason). `GET /api/admin/seats` (grants + pools + prices). Audit `seats.grant|cancel`.
- **Pool-first charging**: each active seat adds 40 `class_grading` + 150 `class_speech` per UTC
  month. Seats go to current members in join order. A homework answer of a seated learner takes
  the speech unit and the grading unit from the pool first (atomic `UPDATE ... WHERE used < max`),
  then the learner's own plan (`speech_scoring` / `ielts_grading`), then the answer is locked as
  today (`plan_limit`: pronunciation score only). Caps: 2 graded tries per item, 20 pool-graded
  answers per learner per UTC day (then own plan). The `AI_DAILY_LIMIT_PER_USER` kill switch counts
  pool units too (over it: 429 with `cap`, or the grading is locked). Provider failure (Azure or
  LLM) gives the pool unit back. Usage events record `covered_by = class_pool` + `assignment_id`.
- **Teacher Premium**: a teacher with ≥ 5 active seats gets a Premium block in
  `EntitlementService.State` for the seat period (no grace).
- **Frontend**: teacher "Class seats" card on `/teacher` (seats, pool meters, Premium chip, prices,
  how to buy), pool line on the Homework tab; Admin → Seats tab (grant form with price check,
  pools table, grants list with cancel).

## Decisions and deviations from the plan
- No column on `pronunciation_attempts` (the live release reads it with `SELECT *`; a new column
  would break the rolling deploy). Attempts link through `class_assignment_attempts` instead of
  the plan's "attempt column".
- `PATCH` takes `closed` (plan: `archived`); no `maxTries` per assignment (fixed at 2).
- Items cannot be edited after creation (frozen; close and give a new one).
- The pool has two daily caps per learner: 20 graded answers and 80 pronunciation scores
  (round 1: speech units were only bounded by the tries).
- The teacher cannot answer their own class's homework (not a member: 404).
- Results of closed assignments are deleted 180 days after the due date (with their attempt
  links, try counts and usage linkage); assignments still open 30 days after the due date are
  closed; pool counters after 13 months / the usage retention (daily clean-up job).
- "Seats until" on the teacher card shows the earliest end among active grants (when the seat
  count next drops). Seat Premium ends when the active seat total first drops below 5.
- Buying seats is the manual VietQR flow only (the teacher transfers, the owner adds the grant);
  no payOS checkout for seats.

## Tests (evidence)
- DB tests (real Postgres, `internal/handler/homework_*_db_test.go`):
  `TestDBHomeworkTeacherFlow` (create 3 kinds, validation, audit, edit/close/reopen/delete,
  daily limit, vi message), `TestDBHomeworkLearnerFlow` (frozen prompt used, 2 tries then 409
  before billing, mismatch / bad position, done → late, no transcript/audio/feedback in the
  teacher answer, word → My words, Azure failure gives the try back, closed → 409),
  `TestDBHomeworkConsentV3` (v2 hidden + not counted, re-consent rules + audit),
  `TestDBHomeworkIDOR` (teacher B on all 9 routes → 404, learner/admin 403, outsider 404, removed
  and left learner → results deleted + 404, archived → 409, deleted class → 404),
  `TestDBHomeworkPoolFirst` (9 full reports for a seated Free learner from the pool with own
  counters untouched, unseated learner locked after 2, LLM and Azure failure refunds, daily cap
  → own plan, empty pool → own plan, ended seats → locked), `TestDBHomeworkKillSwitch`,
  `TestDBHomeworkSeats` (prices, minimum, founding, trial once, who may grant/cancel, Premium on
  and off, demoted teacher), `TestDBHomeworkPoolAtomic` (12 parallel claims → 2; 50 parallel
  pool reservations with 10 left → 10; daily cap; release never below 0; disabled account),
  `TestClassConsentCoversEveryMemberField` (v3 walk).
- Unit tests `internal/service/homework_service_test.go` (word check, note rules, status, default
  due, seat price, cue card prompt = the page's text, only the 4 bands kept from criteria JSON).
- Frontend node tests `scripts/homework.test.mjs` (limits match Go, due dates, word split, Zalo
  text, practice links, item picking, sorting, seat prices, no private fields in teacher types,
  vi/en keys) and `scripts/classes.test.mjs` (v3).
- Browser check (scratch scripts `cls_qa_*`): QA copy of the API with a fake Azure scorer and fake
  LLM on a fresh DB; teacher created a Part 2+3 assignment in the UI → learner opened it from the
  dashboard card, answered with a fake microphone in the fixed practice screen → teacher table
  showed bands + criteria and "Waiting for consent" for the v2 member; word list created with
  the live check and done in the drill; owner granted trial + paid seats; a pool-paid answer showed
  as 1/600 on the teacher pages.

## Round-1 review fixes (2026-12-28)
Migrations 000029 and 000030 were edited in place (never deployed): new table
`class_assignment_tries`, more `graded_by` values, `class_pool_daily.metric`.

| Finding | Fix | Evidence (before → after) |
| --- | --- | --- |
| B1 pool drain: the unit was taken before the request was checked; a 400/422 kept it | `MeterHomework` checks the form first (assignmentId/position from the form only, audio present and ≤ 10 MB, homework taskType), then claims and bills; the unit and the try go back on every outcome except a billed provider call (`MarkProviderCall`); a 422 (no speech) keeps both; homework answers ignore the form's `questionSetId`; daily cap on pool speech units | live: 15 no-audio answers `class_speech 0→15` → `0→0`; bad questionSetId 400 + unit lost → 201 (item's set); query-string assignmentId 201 → 400. `TestDBHomeworkRefusedRequestsCostNothing` (26 refused requests: pool, own plan, tries, links, usage events unchanged, provider never called; 422 keeps unit + try; usage events = pool counters) |
| B2 leave/remove kept `class_assignment_attempts` (and usage linkage) | leave / remove / re-join / retention delete the links and unlink `usage_events.assignment_id` in the same transaction; daily orphan sweep (old-pod leave); a re-join starts clean | live: after leave `attempts 1→1, usage_linked 3→3` → `0, 0`. `TestDBHomeworkLeaveRetention` (every homework table after leave, remove, old-pod leave + re-join, orphan sweep, retention) |
| B3 seat Premium end = longest grant | walk active grants by end date; Premium ends when the total drops below 5 | live: 5 seats/3 days + 1 seat/12 months: `endsAt 2027-12-28, banner none` → `endsAt 2026-12-31, banner ends_soon 3 days`. `TestDBHomeworkSeatPremiumEnd`, `TestSeatPremiumRun` |
| Tries reset by leave + re-join | try counts in `class_assignment_tries` (kept on leave, deleted by retention / assignment delete; anonymous since round 2) | `TestDBHomeworkLeaveRetention` (re-join → item still 0 tries, 409) |
| Late answers pool-billed forever; never-closed results never deleted | auto-close 30 days after the due date (claims refused at once, `closed_at` by the clean-up); reopening needs a new due date | `TestDBHomeworkLeaveRetention` |
| What paid when the LLM failed | `graded_by = grading_failed` (result and link); `locked_pool` / `locked_daily` when the class pool was the cause | `TestDBHomeworkRefusedRequestsCostNothing`, `TestDBHomeworkPoolCause` |
| Reopen in an archived class; delete a class with paid seats | 409 `assignment_class_archived`; 409 `class_has_paid_seats` | `TestDBHomeworkLeaveRetention` |
| Plan/consent text | /progress share line says homework answers count; learner hint lists tries + 4 criteria | i18n en/vi |
| F1 score column squeezed the text to 14px at 360 | shrinkable column, stacked under the text ≤ 480px | browser 360: text column 266px, score below; no overflow |
| F2 "Answer again" after the last try | tries per question in the practice; no "Answer again" at 0; on `assignment_no_tries` the last result stays + Next; errors `role=alert` | browser: last try recorded → no "Answer again"; done learner → "No graded tries left" + Next |
| F3 empty class pool shown as "your plan is used up" + upsell | API reason `class_pool_empty` / `class_pool_daily` (rubric, 429 body with `upgrade:false`, learner `lockReason`); own copy, no upsell/paywall | browser: result "Your class's AI grading is used up…", no /upgrade link; item line names the class pool |
| F4 tries line on a closed assignment | hidden; API `triesLeft` 0 when closed | browser: closed assignment, no tries line |
| F5 "teacher can see" before consent | consent-aware Done text next to the banner (page + word drill) | browser en/vi |
| F6 class-name errors for titles | `assignment_title_*` codes; counter + `aria-invalid`, submit blocked over 80 | DB + unit tests; browser vi |
| F7 signed-out Zalo link lost | `/login?next=` (same-origin path only, `lib/next-path.ts` + tests), also on register; non-member line + /join | browser: link → login?next → back after login and after register; `//evil` next → dashboard |
| F8 focus lost on view changes | focus to detail title, back to the row, first field, back to "Give homework" | browser: activeElement after each change |
| F9 admin Seats overflow at 360; UUID pasting | scroll box, wrapping cells, class picker + Copy ID | browser 360/1280: no overflow |

Cheap suggestions done: Zalo punctuation, "Sao chép tin nhắn Zalo", word list folded under the
drill, set preview under the chosen set, Delete hidden once answered (confirm closes on error),
criteria pairs kept together, dashboard links name the assignment and the card stays when the
summary fails, past-due hint, practice header shows the set topic (`setTopic`), CORS allows PATCH.

Open points: the fake QA scorer stores `phoneme_scores = null`, which makes `/progress/summary`
500 on QA data (`jsonb_array_elements` of a scalar; real Azure answers are arrays; not CLS-002
code). (The Delete point is fixed in round 2: R4.)

## Round-2 review fixes (2026-12-28)
Migration 000029 was edited in place again (never deployed): `class_assignment_tries` is keyed by
`user_key` (32-byte HMAC) instead of `user_id`, and has no `updated_at`. Commits: 7f75bc6 (backend),
84dba01 (frontend). Live before/after: a QA API built from 7d01421 and one from the fix, each on
its own fresh DB, same script (`clsfix2_scn.py`).

| Finding | Fix | Evidence (before → after) |
| --- | --- | --- |
| R1 pre-leave tries came back into the teacher's view after a re-join; kept rows named the learner with a time | `class_assignment_tries` is only the cap: never copied into results; keyed by HMAC-SHA256(key derived from `JWT_ACCESS_SECRET`, user id + assignment id), no user id, no timestamp, no FK to users; a row back at 0 (refused / refunded try) is deleted in the same transaction. `class_assignment_results.tries` is its own counter (Claim +1, ReleaseTry −1), deleted with the row on leave, so it starts at 0 after a re-join | live: 2 tries on item 0 + 1 on item 1, leave, re-join, 1 answer on item 1: teacher `tries 2 [(1, 2)]` → `tries 1 [(1, 1)]`; kept rows `user_id, updated_at (0=2 at 16:14:57; 1=1 at 16:14:57)` → columns `assignment_id, position, user_key, tries`, no row contains the user id; the cap still refuses item 0 and a 3rd try on item 1 (409 `assignment_no_tries`) in both. `TestDBHomeworkTriesAfterRejoin` (teacher sees 1, cap total 4, no id/time columns, key depends on the assignment, a refunded try leaves no cap or result row), `TestDBHomeworkPoolAtomic` (released claims leave no cap row) |
| R2 a due-only PATCH reopened an auto-closed, not yet swept assignment without the reopen checks | `Update` treats `autoClosed(due) && closed_at IS NULL` as closed and stores `closed_at` on any PATCH; a reopen goes through the reopen branch (archived class 409, `AssignmentMaxOpen` not counting itself, `assignment.reopen` audit) | live: due-only PATCH `closed:false` → `closed:true`; archived class + reopen `200` → `409 assignment_class_archived`; reopen audits `0 → 0` → `0 → 1`. `TestDBHomeworkUnsweptAutoCloseUpdate` (due-only, title-only, archived, open limit, audit); mutation (check disabled) makes it fail |
| Usage event linked after a mid-answer leave; dangling links after an old-pod class delete | `InsertHomeworkUsageEvent` names the assignment only while it exists and the learner is a current member (covers RecordAttempt not-found and the background grading event); daily sweep `HwUnlinkGoneUsage` for assignment ids that no longer exist | `TestDBHomeworkUsageLinks` (events after leave unlinked, cost rows kept, swept dangling id) |
| R3 focus fell to `<body>` after a delete (and after a refused delete) | `AssignmentView.onDeleted` → list + focus "Give homework" (list heading in an archived class); a refused delete hides Delete and focuses the alert (and refetches the detail) | browser 1280 + 360: after delete `BODY` → `BUTTON Give homework`; refused (learner answered while the confirm was open) → `P role=alert` focused, Delete gone |
| R4 Delete shown when only consent-pending learners answered | teacher detail DTO `hasAnswers` (`HwCountResults` over every member); Delete hidden on it. Decision: a yes/no only (no count, no names) — it says no more than the 409 the teacher would get anyway, so it is fine under consent v3; copy stays "Learners have answered, so this homework can only be closed." | live: `hasAnswers: None` → `true` (members `consent, not_started`; DELETE 409). browser 1280/360: buttons without Delete. `TestDBHomeworkHasAnswers` |
| Word list showed the done text twice | only the page's done card | browser 1280/360: 1 status message |
| Server title errors not tied to the input | `aria-invalid` + `aria-describedby="hw-title-count hw-create-error"` on `assignment_title_*`; cleared on edit | browser 360: `a\u200bb` → invalid=true, described by the counter + alert |
| `next=` accepted any same-origin path | `safeNextPath` keeps only `keepAsNext()` paths (assignment pages) | `scripts/next-path.test.mjs`; browser: `next=/admin` and `/practice?…` → /dashboard, assignment → back |
| Seats picker button 1px too short at 360 | `.hw-pick .ds-btn { height: auto }` | browser 360: two-line button 48px, scrollHeight 46 = clientHeight 46 |
| Focus after "Answer again"; refused try alert off screen | Record button focused (homework and normal mode, click and Enter); a refused try scrolls to and focuses the alert (after the kept result's arrival scroll), or the "no tries" line when no result is kept | browser 1280 + 360: `BUTTON Record your answer`; refusal → `DIV role=alert` focused, top 462/900 (1280), 392/780 (360) |

Gates: gofmt, vet, `go test -race` ×2 with `CI_REQUIRE_DB=1` on one fresh DB, `sqlc diff`,
govulncheck; migrate up / down 2 / up gives an identical schema dump; frontend tsc, lint,
check-ui, `npm test` (487/487), `next build`.

Open points: rotating `JWT_ACCESS_SECRET` changes the try-cap key, so learners get fresh tries on
open assignments (acceptable; noted for ops). Cap rows of a deleted account stay (anonymous counts,
no FK) until the assignment is deleted or retention removes them. `HwCountOpen` still counts other
auto-closed-but-unswept assignments as open (the daily clean-up closes them; at most one day).

## Deploy notes
- Two new migrations (000029, 000030), additive only; back up the live DB first (skill rule).
- No new env vars. The API needs `FRONTEND_ORIGIN` (already set) for the Zalo link. The try-cap
  key is derived from `JWT_ACCESS_SECRET`: rotating it resets the caps of open assignments.
- Consent becomes v3 on deploy: current members keep their class; teachers see "Waiting for
  consent" until each learner agrees on the dashboard banner.
- Rolling deploy safe: old pods never read the new tables; `pronunciation_attempts` unchanged;
  `usage_events` gains a nullable column (old pods insert without it).
