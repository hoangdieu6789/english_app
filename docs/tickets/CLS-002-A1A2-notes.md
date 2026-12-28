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
- The pool's daily cap counts graded answers only; speech units are bounded by 2 tries per item.
- The teacher cannot answer their own class's homework (not a member: 404).
- Results of closed assignments are deleted 180 days after the due date; pool counters after 13
  months / the usage retention (daily clean-up job).
- "Seats until" on the teacher card shows the earliest end among active grants (when the seat
  count next drops).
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

## Deploy notes
- Two new migrations (000029, 000030), additive only; back up the live DB first (skill rule).
- No new env vars. The API needs `FRONTEND_ORIGIN` (already set) for the Zalo link.
- Consent becomes v3 on deploy: current members keep their class; teachers see "Waiting for
  consent" until each learner agrees on the dashboard banner.
- Rolling deploy safe: old pods never read the new tables; `pronunciation_attempts` unchanged;
  `usage_events` gains a nullable column (old pods insert without it).
