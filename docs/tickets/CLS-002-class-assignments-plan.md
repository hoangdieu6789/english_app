# CLS-002 Class assignments: teachers choose what their class practises

Status: **plan only** (branch `plan/class-assignments`, from master `d6ddfbe`). No code. Decisions
needed: see [Open questions](#8-open-questions-for-david). Builds on SUB-001 P4 (classes, join
codes, consent v2, summary-only progress), see [SUB-001-P4-notes.md](SUB-001-P4-notes.md) and
[SUB-001-subscription-rbac-plan.md](SUB-001-subscription-rbac-plan.md) §9.

Costs are **estimates** from the SUB-001 cost model (business review §3) until `usage_events`
gives real numbers. Prices, laws and competitor facts were checked on 2026-12-28 (sources at the
end).

## Recommendation in 8 lines

1. **Who pays: the tutor.** Classes, assignments and tracking stay **free** (no AI cost). The
   paid part is **homework grading**, sold as **class seats: 49,000₫ per student per month**
   (min. 5 seats), paid by the tutor by VietQR. Seats give the class a shared pool of graded
   homework answers, so a Free learner is never blocked by "2 full reports per day".
2. **MVP = "Bài tập" (assignments)**: the teacher picks an **IELTS question set** (Part 1 topic or
   Part 2 cue card + Part 3) or a **word list**, sets a **due date**; learners see it on the
   dashboard, do it in the normal practice screen, and the teacher sees **done / late / band per
   question**.
3. Without seats, homework still works but uses the **learner's own plan** (today's paths:
   partial result + locked card over the limit). The teacher sees who is blocked.
4. **Consent v3**: teachers see homework results per answer (band + 4 criteria). **No transcripts
   and no recordings in the MVP**; those come later as a separate opt-in per learner.
5. **Founding tutors** (first 10): 30-day free trial with 10 seats, then 35,000₫/seat for 12
   months.
6. **Later**: practice-sentence topics, teacher-written question sets (forecast topics),
   reminders by e-mail, teacher comments, templates, AI examiner topic focus, leaderboard (opt-in).
7. MVP size: **~12 working days** in 3 phases (A1 assignments, A2 seats/pool, A3 word lists).
8. Gate (as SUB-001): start A1 only when **≥2 real tutors agree to a 4-week pilot** with ≥8
   students each.

---

## 1. Problem and who pays

### 1.1 The problem

Classes today (P4) only let a teacher **watch**: streak, answers 7/30 days, average score/fluency,
band estimate, last active. The teacher cannot **steer**. A tutor's real job between lessons is
"I taught topic X on Tuesday; my students must practise X before Friday, and I must know who did
it". Today the app gives each learner its own random next set (`GET /api/ielts/next`) and its own
word list by band, so the class cannot practise the same thing, and the teacher's numbers do not
match the lesson.

### 1.2 Who pays

| Segment | Size / price signal | Pays for what | Fit |
|---|---|---|---|
| **Individual IELTS tutors (gia sư)**, 5–30 students, online or at home | Charge 90k–400k₫ per hour (Vietnamese tutor), 600k–1M₫ (native) [1], ~500k₫ per 1:1 speaking session [2]; a student pays ~1–3 M₫/month for 2 lessons a week | Less checking work, proof of progress for students/parents, "AI homework" as a selling point | **Core payer** for this feature |
| Small centres (1–5 teachers, 20–100 students) | Courses 6–25 M₫ [S-55] | Same + several teachers | Later (needs organisations, VAT invoices) |
| Learners in a class | Already price-sensitive; Premium 149k/month | Their own practice beyond homework | Indirect: upsell to personal Premium |
| Parents (high-school students) | Pay the tutor, not apps | A readable progress report | Later (report export) |

**Why the tutor, not the learner:** a tutor needs **all** students to do the homework. If the
homework needs each student to buy Premium, half of the class will not, and the tutor drops the
tool. Quizlet does the same: sets a teacher adds to a class are free and unlimited for students
in Learn/Test [5]. Tutors already treat tools as a cost of teaching (Azota VIP 149k₫/month or
999k₫/year for a teacher [3]).

### 1.3 Jobs to be done

| # | When… | the tutor wants to… | so that… |
|---|---|---|---|
| J1 | I finish a lesson on a topic | give the class speaking homework on **that** topic in 1 minute | they practise between lessons, not only in class |
| J2 | before the next lesson | see who did it, who is late, and who is weak on which question | I spend the lesson on real problems, not on checking |
| J3 | I teach topic vocabulary | make students say and remember **my** word list | words from my lesson come back in their review |
| J4 | a student or parent asks "is it working?" | show completion and band trend | I keep the student (retention = my income) |
| J5 | I have 15+ students | not listen to 15 voice messages in Zalo every night | I save 1–2 hours a day |

Learner jobs: "know what I must do this week, do it fast, and get feedback right away".

### 1.4 What tutors use today and why they would switch

| Tool today | How it is used | Pain | What SpeakUp gives |
|---|---|---|---|
| **Zalo groups** (main channel) | Tutor posts the topic; students send voice messages; tutor listens and replies | Tutor must listen to every message; no score; no list of who did it; messages get lost | Instant AI band + feedback per answer; a done/late table; the tutor still shares the link in Zalo |
| Google Docs / Drive | Topic list, sample answers, vocab tables | Static; no speaking; no check | Same topics as real practice |
| Quizlet classes [4][5] | Word sets for vocabulary | No speaking score; students only tap cards | Words are **spoken and scored**, then go to Review + games |
| Azota [3] | Homework and tests (mostly written, school subjects) | No speaking/IELTS AI | Speaking-first, IELTS rubric |
| ELSA for Schools [6][7] | Teacher dashboard, assign lessons, custom word lists | Sold to schools (21+ users, sales contact, annual) | Self-serve for one tutor, VND, monthly |
| Prep for Business [8] | AI grading for centres | B2B sales, for organisations | Small tutors are not served |
| Duolingo for Schools [9] | Free class + assignments | **Closes 31 Jul 2027**, no new classes now; not IELTS | Gap in the market for "free class tool" |

**Switch reasons (in order):** (1) saves the tutor's evening (J5), (2) shows the tutor's value to
students/parents (J4), (3) low risk: free to try, students join with a code, the Zalo group
stays. **Switch blockers:** students must make accounts (mitigated: `/join#CODE` link survives
sign-in), cost per student, "the AI score is not the real IELTS score" (keep "band ước tính (AI)").

---

## 2. Scope options

### 2.1 Options

| Option | What | Value | Cost to build | Verdict |
|---|---|---|---|---|
| A. **Assignments (IELTS sets + word lists) with due date + results** | Teacher assigns a bank item; learner does it in the existing flows | High (J1, J2, J3, J5) | M (~12 days incl. seats) | **MVP** |
| B. Class word lists in Review/games only (no due date) | Teacher adds words to all members' My words | Medium (J3) | S | Part of A (word-list assignment adds words to My words) |
| C. Topic focus for the AI examiner / live practice | Live mode asks questions on the teacher's topic | Medium | M (prompt + session) | Later |
| D. Practice-sentence topic | Shadowing sentences about a topic (e.g. "environment") | Medium | M (generator change, 1 LLM call per assignment) | Phase B |
| E. Teacher-written question sets | Tutor types forecast Part 1 / Part 2 topics | **High in VN** (forecast topics change every quarter) | M (owner_id on sets, validation, LLM safety) | Phase B, first after MVP |
| F. Teacher comments / feedback | Text comment per submission | Medium | S–M | Phase C |
| G. Hear recordings / read transcripts | Teacher listens to homework answers | High for some tutors | M + new consent + retention | Phase C, opt-in per learner |
| H. Reusable templates / copy to another class | Save a "week plan" | Medium (tutors with many classes) | S | Phase C |
| I. Class leaderboard | Rank by streak / done | Low–medium; privacy cost | S + opt-in | Phase C, opt-in |
| J. Mock test as homework | Full 3-part test | High value, **7–12k₫ AI cost each** | S | Later, uses 10 pool units |

### 2.2 Recommended MVP (Phase A)

1. **Assignment kinds:** `ielts_part1` (one Part 1 topic, 4–5 questions), `ielts_part23` (one cue
   card: Part 2 talk + its Part 3 questions), `word_list` (5–30 words).
2. **Source:** the shared question bank (`ielts_question_sets`, today 24 Part 1 topics + 20 cue
   cards in the seed, plus generated sets) and the app word list (3,766 NGSL/NAWL headwords,
   `internal/vocab`). **David seeds the current forecast quarter** into the shared bank (seed JSON
   change, no teacher UI) so tutors find the topics they teach.
3. **Due date** (default: 7 days, 23:59 Vietnam time), optional note (≤500 chars), late answers
   allowed and marked "late".
4. **Learner:** a dashboard card "Bài tập" + `/assignments` list + assignment page → opens the
   **existing** practice screen with the set fixed (IELTS) or a word drill (words); results are
   the normal ones (band, feedback).
5. **Teacher:** class page tab "Bài tập": list with done x/y and average band; detail table per
   learner × question (band, late, tries); "copy message for Zalo" with the link.
6. **Seats / pool** (A2): homework grading charged to the teacher's class pool when seats exist;
   else to the learner's own plan.
7. **Consent v3**: adds homework results; members who have not re-consented show "waiting for
   consent" to the teacher.

**Not in the MVP:** custom questions, sentence topics, comments, recordings/transcripts,
templates, leaderboard, mock tests, notifications by e-mail/Zalo, CSV export, organisations,
payOS for seats (manual VietQR + admin grant only).

---

## 3. User stories and screens

### 3.1 User stories

| ID | As a… | I want to… | Acceptance (short) |
|---|---|---|---|
| T1 | teacher | create an assignment from a Part 1 topic / cue card / word list with a due date | 3 steps max; preview shows what learners see; audit `assignment.create` |
| T2 | teacher | find topics fast | search by topic text; filter Part 1 / Part 2–3; "already given to this class" badge |
| T3 | teacher | share it in my Zalo group | "Copy message" gives vi text + `FRONTEND_ORIGIN/assignments/<id>` link |
| T4 | teacher | see who did it | table: status (not started / in progress / done / late, like Google Classroom's "missing / done late" [12]), done x/n, avg band, last answer time |
| T5 | teacher | see weak questions | per-question average band; per-learner band per question (consented members only) |
| T6 | teacher | change the due date, or close/delete | delete only with 0 submissions, else archive; audit |
| T7 | teacher | know if grading is limited | banner: seats used / pool left; "N students are on Free and have no seat" |
| L1 | learner | see my homework on the dashboard | card with up to 3 open items, due time, progress; hidden when none |
| L2 | learner | do the homework in the normal screen | fixed set; no "next topic" button; result as usual; progress saved per question |
| L3 | learner | redo a weak answer | max 2 graded tries per question (the latest counts) |
| L4 | learner | know what my teacher sees | assignment page says "Your teacher sees: done/not done, time, AI band per answer" |
| L5 | learner | practise words from class | word list → say each word (scored) → words added to My words (Review + games) |
| L6 | learner | leave the class | assignments disappear; teacher loses access to all my data at once (P4 rule) |

### 3.2 Teacher screens

**Class page → tab "Bài tập / Assignments"** (`/teacher/classes/[id]?tab=assignments`)

```
[ + Giao bài tập ]                          Lượt chấm của lớp: 212 / 450 (tháng 1)
┌──────────────────────────────────────────────────────────────────────┐
│ Part 2–3 · Describe a place you visited   Hạn: T6 10/1 23:59         │
│ Đã xong 7/12 · Trễ 1 · Band TB 5.5        [Xem] [Copy tin nhắn Zalo] │
├──────────────────────────────────────────────────────────────────────┤
│ Từ vựng · Environment (15 từ)             Hạn: CN 12/1               │
│ Đã xong 3/12                              [Xem] [Copy tin nhắn Zalo] │
└──────────────────────────────────────────────────────────────────────┘
```

**Create (one page, 3 steps):**
1. Type: `IELTS Part 1` · `IELTS Part 2 + 3` · `Từ vựng (word list)`.
2. Content: IELTS → search box + list of sets (topic, number of questions, "đã giao" badge),
   preview of questions; Words → textarea (one word per line or comma), live check: ✓ known,
   ✗ "not in the app word list yet", duplicates removed, 5–30 words.
3. Due date (date + time, default +7 days 23:59), note, title (auto: topic name). Preview card →
   **Giao bài**. Success: "Đã giao cho 12 học viên" + **Copy tin nhắn Zalo**.

**Assignment detail:** header (title, due, note, edit due date, close). Table (phone: cards):

| Học viên | Trạng thái | Xong | Q1 | Q2 | Q3 | Q4 | Lần cuối |
|---|---|---|---|---|---|---|---|
| lan@… | Xong | 4/4 | 6.0 | 5.5 | 6.0 | 5.0 | T5 21:40 |
| minh@… | Trễ | 4/4 | 5.0 | 5.0 | 4.5 | 5.5 | T7 08:10 |
| hoa@… | Chờ đồng ý | – | – | – | – | – | – |
| an@… | Chưa làm | 0/4 | – | – | – | – | – |

Bottom row: average per question. Word lists: columns = words, cell = score 0–100 (Azure
accuracy), ✓ when ≥ 60.

**Empty states (teacher)**

| Where | vi | en |
|---|---|---|
| No assignments | Chưa có bài tập. Giao bài đầu tiên để cả lớp luyện cùng một chủ đề. | No assignments yet. Give the first one so the whole class practises the same topic. |
| No members | Lớp chưa có học viên. Gửi mã lớp trước, rồi giao bài. | Nobody has joined yet. Share the class code first, then give homework. |
| Search found nothing | Không tìm thấy chủ đề. Thử từ khác, hoặc chọn từ danh sách. | No topic found. Try another word or pick from the list. |
| Pool used up | Lớp đã dùng hết lượt chấm tháng này. Bài làm vẫn được chấm phát âm; điểm đầy đủ dùng lượt của học viên. | Your class has used this month's grading. Answers still get a pronunciation score; full scores use each learner's own plan. |

### 3.3 Learner screens

**Dashboard card** (top of `/dashboard`, only when open homework exists):

```
Bài tập từ lớp "IELTS 6.5 tối T3-T5"
• Part 2–3 · Describe a place you visited   2/5 câu · còn 2 ngày   [Làm tiếp]
• Từ vựng · Environment                     0/15 từ · hạn CN       [Bắt đầu]
                                                       Xem tất cả →
```

**`/assignments`**: tabs "Cần làm" / "Đã xong"; each row: class, title, due, progress.
**`/assignments/[id]`**: class + teacher e-mail, due, teacher note, list of questions/words with
✓ and band, button **Bắt đầu / Làm tiếp** → `/practice?assignment=<id>` (IELTS, set fixed, the
Part tab and set picker hidden) or the word drill (reuses the Review word card + `POST
/api/pronunciation/word`). Line: "Giáo viên của bạn thấy: đã làm hay chưa, thời gian nộp, band
AI của từng câu." After the last item: "Xong! Giáo viên đã thấy kết quả của bạn." + link to the
next open assignment.

**Empty states (learner)**

| Where | vi | en |
|---|---|---|
| No class | Bạn chưa ở lớp nào. Có mã lớp? Nhập ở Cài đặt → Lớp học. | You are not in a class. Have a class code? Enter it in Settings → Classes. |
| Class, no homework | Chưa có bài tập. Trong lúc chờ, luyện một chủ đề Part 1 nhé. | No homework yet. While you wait, try a Part 1 topic. |
| All done | Bạn đã làm xong hết bài tập. Giỏi lắm! 🎉 | You have done all your homework. Well done! 🎉 |
| Assignment gone | Bài tập này không còn (bạn đã rời lớp hoặc giáo viên đã xoá). | This assignment is not available (you left the class or the teacher removed it). |
| Needs consent v3 | Giáo viên giờ có thể giao bài. Để giáo viên thấy kết quả bài tập, hãy đồng ý danh sách mới. | Your teacher can now give homework. To let your teacher see your homework results, please agree to the new list. |

### 3.4 Copy samples

| Key | vi | en |
|---|---|---|
| `assign.cta` | Giao bài tập | Give homework |
| `assign.kind.part1` | IELTS Part 1 | IELTS Part 1 |
| `assign.kind.part23` | IELTS Part 2 + 3 | IELTS Part 2 + 3 |
| `assign.kind.words` | Từ vựng | Word list |
| `assign.due` | Hạn nộp: {date} | Due: {date} |
| `assign.late` | Nộp trễ | Late |
| `assign.status.todo` | Chưa làm | Not started |
| `assign.status.doing` | Đang làm {done}/{total} | In progress {done}/{total} |
| `assign.status.done` | Đã xong | Done |
| `assign.status.consent` | Chờ học viên đồng ý | Waiting for consent |
| `assign.zalo` | 📚 Bài tập Speaking: {title}. Hạn: {date}. Làm tại: {link} | 📚 Speaking homework: {title}. Due: {date}. Do it here: {link} |
| `assign.pool` | Lượt chấm của lớp: {used}/{limit} | Class grading: {used}/{limit} |
| `assign.noSeat` | {n} học viên chưa có chỗ trong gói lớp: điểm đầy đủ dùng lượt riêng của họ. | {n} learners have no class seat: full scores use their own plan. |
| `assign.tries` | Bạn còn {n} lần chấm lại câu này. | You can redo this answer {n} more time(s). |
| `assign.wordsAdded` | Đã thêm {n} từ vào Từ của tôi. | {n} words added to My words. |

---

## 4. Data model and API sketch

### 4.1 What we reuse

| Need | Existing piece |
|---|---|
| Questions | `ielts_question_sets` (`kind` part1 / cue_card, `questions` JSONB, `prompt`, `points`); `GET /api/ielts/sets?part=` lists them |
| Answer scoring + rubric | `POST /api/pronunciation/attempts` (already takes `type`, `prompt`, `questionSetId`); attempts keep `question_set_id`, `task_type`, `task_prompt` |
| Partial result over the limit | `GradingLocked` → `plan_limit` reason, locked card (SUB-001 P2, round 2/4 copy) |
| Word scoring | `POST /api/pronunciation/word` (`ScoreWord`), metered `speech_scoring` |
| Word meanings / My words / games | `vocab_words` + `vocab_translations` (shared), `review_words.vocab_word_id`, games deck `mine` (`GameDeckMine`) |
| Metering | `usage_counters` + atomic `ReserveUsage` / release; `usage_events` for cost |
| Grants with payment ref | admin grant (`amountVnd`, `paymentRef`), audit log |
| Ownership | P4 pattern: every teacher query takes class id **and** `teacher_id = actor`; members with `left_at IS NULL`; 404 for other teachers' classes |
| Consent | `class_members.consent_version`, `consented_at`, `consent_outdated` 409, `TestClassConsentCoversEveryMemberField` |

### 4.2 New tables (migration 000029_class_assignments, sketch)

```sql
CREATE TABLE class_assignments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id      UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  created_by    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('ielts_part1','ielts_part23','word_list')),
  title         TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),  -- same name rules as classes
  note          TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  question_set_id UUID NULL REFERENCES ielts_question_sets(id) ON DELETE RESTRICT,
  due_at        TIMESTAMPTZ NULL,
  max_tries     INT NOT NULL DEFAULT 2 CHECK (max_tries BETWEEN 1 AND 5),
  archived_at   TIMESTAMPTZ NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((kind = 'word_list') = (question_set_id IS NULL))
);
CREATE INDEX idx_assignments_class ON class_assignments(class_id, created_at DESC);

-- Frozen copy of what was assigned: later changes to the bank never change homework.
CREATE TABLE class_assignment_items (
  assignment_id UUID NOT NULL REFERENCES class_assignments(id) ON DELETE CASCADE,
  position      INT  NOT NULL CHECK (position BETWEEN 0 AND 39),
  task_type     TEXT NOT NULL CHECK (task_type IN ('part1','part2','part3','word')),
  prompt        TEXT NOT NULL,                 -- question / cue card task / word
  vocab_word_id UUID NULL REFERENCES vocab_words(id),
  PRIMARY KEY (assignment_id, position)
);

-- One row per learner per item: the latest graded try.
CREATE TABLE class_assignment_results (
  assignment_id UUID NOT NULL REFERENCES class_assignments(id) ON DELETE CASCADE,
  position      INT  NOT NULL,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempt_id    UUID NULL REFERENCES pronunciation_attempts(id) ON DELETE SET NULL,
  tries         INT  NOT NULL DEFAULT 1,
  band          NUMERIC(2,1) NULL,             -- AI overall band estimate (IELTS items)
  criteria      JSONB NULL,                    -- {fc, lr, gra, p} bands only; no text
  score         REAL NULL,                     -- word accuracy 0–100 (word items)
  graded_by     TEXT NOT NULL CHECK (graded_by IN ('class_pool','own_plan','locked')),
  first_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (assignment_id, position, user_id),
  FOREIGN KEY (assignment_id, position) REFERENCES class_assignment_items ON DELETE CASCADE
);
CREATE INDEX idx_assignment_results_user ON class_assignment_results(user_id);

ALTER TABLE pronunciation_attempts
  ADD COLUMN assignment_id UUID NULL REFERENCES class_assignments(id) ON DELETE SET NULL;

-- A2: class seats bought by a teacher (prepaid blocks, like subscriptions).
CREATE TABLE class_seat_blocks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seats       INT  NOT NULL CHECK (seats BETWEEN 1 AND 200),
  source      TEXT NOT NULL CHECK (source IN ('trial','founding','manual_payment','grant')),
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at),
  amount_vnd  BIGINT NULL,
  payment_ref TEXT NULL,
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  canceled_at TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Pool counters reuse usage_counters: user_id = teacher, metric 'class_grading' / 'class_speech',
-- period = month. Limit = active seats × per-seat units (plan_limits rows for plan 'tutor_seat').
```

Why results in their own table and not a query over attempts: the teacher view must show only
**bands** (no text, no audio) and must stay fast with one row per learner × item; it also keeps the
consent test simple (every field is listed).

### 4.3 Routes (all JSON; teacher routes follow P4 guards)

| Route | Guard | Notes |
|---|---|---|
| `GET /api/teacher/question-sets?part=&q=` | auth + `classes.manage` | bank browse (no learner progress); `usedInClass` needs `classId` |
| `POST /api/teacher/word-lists/check` `{words[]}` | auth + `classes.manage` | known / unknown / duplicate; max 30 |
| `GET /api/teacher/classes/:id/assignments` | auth + `classes.manage`, own class | list + done counts |
| `POST /api/teacher/classes/:id/assignments` | same | `{kind, questionSetId?, words?, title?, note?, dueAt?, maxTries?}`; freezes items; audit |
| `GET /api/teacher/classes/:id/assignments/:aid` | auth + `class.progress.read`, own class | items + per-member results; **members without consent v3: status `consent` only** |
| `PATCH /api/teacher/classes/:id/assignments/:aid` | `classes.manage`, own class | `{title?, note?, dueAt?, archived?}` |
| `DELETE /api/teacher/classes/:id/assignments/:aid` | same | 409 `assignment_has_results` if any result; archive instead |
| `GET /api/teacher/pool` | `classes.manage` | seats, ends, used / limit this month, learners without a seat |
| `GET /api/assignments?status=open\|done` | auth | across my current classes (`left_at IS NULL`) |
| `GET /api/assignments/:id` | auth, current member of the class | items + my results; 404 otherwise |
| `POST /api/pronunciation/attempts` | existing + form fields `assignmentId`, `position` | server checks: member, not archived, item matches `type`/prompt/set, tries left; writes result row |
| `POST /api/pronunciation/word` | existing + `assignmentId`, `position` | same checks; adds the word to My words |
| `POST /api/admin/teachers/:id/seats` | `admin.billing.write` (owner) | `{seats, months, source, amountVnd?, paymentRef?}`; audit `seats.grant` |
| `GET /api/admin/classes` | existing | + assignment count, seats |

Limits: 20 open assignments per class, 10 new per class per day, 30 words, 40 items, title 80,
note 500. Error codes (vi/en): `assignment_not_found`, `assignment_closed`, `assignment_item_mismatch`,
`assignment_no_tries`, `assignment_too_many`, `assignment_has_results`, `word_unknown`.

### 4.4 Metering rule (A2)

For an answer with a valid `assignmentId`:

1. `class_grading` (LLM criteria) and `class_speech` (Azure) are reserved from the **teacher's
   pool** if the learner holds a seat (seats are taken by members in join order up to the number
   of active seats; the teacher can move seats later) and the pool has units.
2. Else the **learner's own** `ielts_grading` / `speech_scoring`, as today.
3. Else `GradingLocked` (pronunciation band only + locked card), as today; `graded_by='locked'`.
4. Release on failure (same as `quota.go`). `usage_events` records the provider units with
   `props.assignment_id` so cost per seat is measurable.
5. Safety: per learner max 20 pool-graded answers per day across classes; global spend guard and
   the `ai_total` kill switch still apply.

The route meter today is static (`meter=speech_scoring+mock` in `routes.golden`). The sketch: the
`Meter` middleware gets a "bill to" resolver that reads `assignmentId` from the multipart form
before the handler; the golden file shows `meter=speech_scoring|class_speech`. Test: a Free learner
with a seat can submit 9 homework answers in one day and gets 9 full reports; without a seat,
answers 3–9 are locked.

### 4.5 Permissions (RBAC)

No new role. Existing `classes.manage` (create/edit assignments) and `class.progress.read`
(results). New later: `class.answers.read` (Phase C, transcripts/audio, only with the learner's
opt-in). Admins: list only (no learner data), as P4. Audit actions: `assignment.create`,
`assignment.update`, `assignment.archive`, `assignment.delete`, `seats.grant`, `seats.cancel`.
IDOR tests copy `TestDBClassIDOR`: teacher B on every assignment route of A's class → 404; a
non-member learner → 404 on `/api/assignments/:id` and on submit with that `assignmentId`.

### 4.6 What is NOT built (even in later phases unless decided)

- No teacher-uploaded audio or files; no free-text questions in the MVP.
- No grading by the teacher (scores are AI only); no grade book export.
- No push / Zalo OA / SMS notifications (Zalo OA needs a verified business).
- No organisations, centre billing, VAT invoices, payOS for seats (manual VietQR + admin grant).
- No change to personal practice data visibility: practice outside assignments stays summary-only.

---

## 5. Business model fit

### 5.1 The conflict

Free learners get **2 full AI reports per day** and **15 speech scores per day**. One Part 2+3
assignment has ~5 answers; one Part 1 set has 4. A Free learner doing homework would get full
grading on 2 answers and a locked card on the rest. The tutor sees half-empty results and blames
the tool. So homework grading needs a payer.

### 5.2 Cost per assignment (SUB-001 cost model: ~550₫ tuned / ~900₫ as built per graded 30 s answer; ~70₫ per word/drill attempt)

| Assignment | Answers | AI cost tuned | AI cost as built |
|---|---|---|---|
| Part 1 topic (4 × ~30 s) | 4 | ~2,200₫ | ~3,600₫ |
| Part 2 talk (~2 min) + 4 Part 3 | 5 | ~3,950₫ (P2 ~1,750) | ~5,700₫ |
| Word list, 15 words, ~1.5 tries | ~22 | ~1,000₫ | ~1,000₫ |
| Mock test (not in MVP) | ~11 | ~7,000₫ | ~12,000₫ |

**Standard homework week** = 1 Part 1 + 1 Part 2/3 + 1 word list, with 25% redo on IELTS answers:

| Per student per month (4.3 weeks) | Tuned | As built |
|---|---|---|
| 100% done | ~37,000₫ | ~54,000₫ |
| Typical (65% done) | ~24,000₫ | ~35,000₫ |

### 5.3 Options

| Option | How | For | Against | Verdict |
|---|---|---|---|---|
| A. Learner's own plan | Homework uses each learner's limits | Zero cost for us | Free learners blocked → tutor churns; Premium learners lose own quota | Only as the fallback |
| B. Exempt up to N answers/week for every class member, free | e.g. 10 graded/week free if in a class | Simple, viral | Unbounded cost (anyone can be in a class); no revenue | Pilot only (trial) |
| C. Teacher credit packs | Buy 500 graded answers | Exact cost cover | Credit anxiety, hard to price for a tutor, "running out" mid-week | No |
| **D. Class seats paid by the tutor, pooled** | X₫ per student per month; seats give a shared monthly pool | Tutors think "per student"; predictable; one payer, one transfer; pool smooths active vs lazy students | Tutor must pay before value is clear → fix with a trial | **Recommended** |
| E. Students buy Premium with a tutor code | Discounted Premium for class members | Highest ARPU | Tutor cannot make all students pay; friction | Optional add-on later (tutor code: +7 days) |

### 5.4 Recommendation: class seats

| Item | Price / rule |
|---|---|
| Classes, join codes, assignments, results table | **Free** for teachers the owner marks |
| **Class seat** (homework grading for 1 student) | **49,000₫ / student / month**, min. 5 seats (245,000₫) |
| 3 months prepaid | **129,000₫ / seat** (≈ 43,000₫/month, save 12%) |
| Pool per seat per month | **40 `class_grading`** (full AI report of a homework answer) + **150 `class_speech`** (pronunciation scores, words) — pooled across the class (40 covers the standard homework week at ~85% done, redo included) |
| Teacher's own account | Premium included while ≥5 seats are active |
| **Tutor trial** | 30 days, 10 seats, once per teacher (`source='trial'`) |
| **Founding tutor** (first 10 tutors who pay within 30 days of the trial) | **35,000₫ / seat / month** for 12 months (same pool) |
| Payment | Manual VietQR (memo `SPK…`) + owner `seats.grant` with `amountVnd`/`paymentRef`; payOS later |
| Seat ends | Assignments keep working on learners' own plans (option A fallback); nothing is deleted |

**Why 49k:** a tutor charges a student ~1–3 M₫ per month [1]; 49k is 2–5% of that and less than
one-third of a personal Premium month (149k), and it covers the AI cost (table below). Azota (the
tool Vietnamese teachers know) charges a teacher 149k₫/month [3]; a tutor with 5 seats pays 245k,
with 12 seats 588k — a "phí học liệu" the tutor can pass on to students.

**Unit economics per seat per month** (payOS/VietQR fees ≈ 0):

| Case | AI cost | Margin at 49k | Margin at 35k (founding) |
|---|---|---|---|
| Typical (65% done), tuned | ~24k₫ | **~51%** | ~31% |
| Typical, as built | ~35k₫ | ~29% | ~0% |
| Pool fully used (40 grading + 150 speech), tuned | ~26k + ~10k = ~36k₫ | ~27% | ~−3% |
| Pool fully used, as built | ~36k + ~10k = ~46k₫ | ~6% | −31% |

So: the **SUB-001 cost work (prompt caching, low thinking, capped output) is a hard prerequisite**
for selling seats, the same gate as for Premium. Founding seats lose a little only in the worst
case and only for 12 months × ≤10 tutors (worst case ≈ 10 × 15 seats × 11k₫ ≈ 1.6 M₫/month).

**Sizing:** 10 tutors × 12 seats × 49k ≈ **5.9 M₫/month**, ~50% gross margin, versus the SUB-001
target of 20 paying learners × 149k ≈ 3.0 M₫. Plus class members are warm leads for personal
Premium (they already practise in the app).

**Trial cost:** 30 days × 10 seats × ~24k typical ≈ 240k₫ per tutor trial (max ~360k₫). 5 pilot
tutors ≈ 1.2–1.8 M₫ total. Acceptable as customer acquisition.

---

## 6. Privacy and consent

### 6.1 New data the teacher would see

| Data | MVP | Later | Consent |
|---|---|---|---|
| Assignment status per learner (not started / in progress / done / late), time of last answer, tries | ✓ | | v3 |
| AI band estimate per homework answer + 4 criteria bands (FC, LR, GRA, P) | ✓ | | v3 |
| Word score (0–100) per homework word | ✓ | | v3 |
| Transcript (recognised text) of homework answers | ✗ | Phase C | separate opt-in per learner per class, default **off** |
| Audio recording of homework answers | ✗ | Phase C | separate opt-in, default **off**; 90-day audio retention |
| Anything from practice **outside** homework (per answer) | ✗ never | ✗ | — (summary only, as v2) |
| Classmates' data (leaderboard) | ✗ | Phase C | opt-in, nickname, off by default |

### 6.2 Consent v3

Version `2027-01-class-v3` (backend `service.ClassConsentVersion` = frontend
`lib/classes.ts`; `TestClassConsentCoversEveryMemberField` must walk the new assignment routes and
fail on any unlisted field). Wording (join page and re-consent banner):

> **vi:** Khi vào lớp, giáo viên **{email}** sẽ thấy: email của bạn, ngày vào lớp, số câu đã luyện
> (7/30 ngày), điểm phát âm và độ trôi chảy trung bình, band ước tính (AI), chuỗi ngày, lần luyện
> gần nhất; **và với bài tập của lớp:** bạn đã làm hay chưa, thời gian nộp, số lần làm, band ước
> tính (AI) và điểm từng tiêu chí của từng câu, điểm phát âm từng từ. Giáo viên **không** nghe
> được bản ghi âm và **không** đọc được nội dung câu trả lời của bạn. Bạn có thể rời lớp bất cứ
> lúc nào; khi rời lớp, giáo viên không còn thấy gì nữa.
>
> **en:** When you join, your teacher **{email}** will see: your e-mail, join date, answers
> practised (7/30 days), average pronunciation and fluency score, AI band estimate, streak, last
> active; **and for class homework:** whether you did it, when, how many tries, the AI band
> estimate and the band for each criterion of each answer, and the pronunciation score of each
> word. Your teacher **cannot** hear your recordings or read what you said. You can leave the
> class at any time; then your teacher sees nothing.

Existing members (v2): they keep the class and can do homework; the teacher sees only
"waiting for consent" for them until they agree (banner on the dashboard card and the assignment
page). Joining with an old version stays 409 `consent_outdated`.

### 6.3 Retention

- Result rows live while the learner is a current member. On leave/remove: hidden from the teacher
  at once (P4 rule) and **deleted at once** (default; see question 9). The learner's own attempts
  stay in their history.
- Archived assignments: results kept 180 days after the due date, then deleted (job).
- Attempts and audio follow the existing rules (`AUDIO_RETENTION_DAYS=90`); account deletion
  cascades (FKs above are `ON DELETE CASCADE`).

### 6.4 Vietnam law notes (not legal advice; ask the lawyer from SUB-001 Q3)

- **Decree 13/2023 is replaced**: since 1 Jan 2026 the rules are the **Personal Data Protection
  Law 91/2025/QH15** and **Decree 356/2025/NĐ-CP** [10][11] (SUB-001 §7).
- **Consent must be specific** (purpose, data, recipient) and can be withdrawn (Law 91 Art. 9)
  [10]: the v3 text names the teacher and every field; "Leave class" is the withdrawal.
- **Teacher = third-party recipient.** SpeakUp stays the controller. Teacher terms (one checkbox
  when the owner marks a teacher or on first class creation): use the data only to teach this
  class; do not copy or share it; no export in the MVP.
- **Children** (Art. 24) [10]: the legal representative exercises the child's rights; tutors often
  teach high-school students. Keep the sign-up clause "16+ or parent agrees"; add to the join page
  for v3: "Nếu bạn dưới 16 tuổi, cha mẹ bạn cần đồng ý." Ask the lawyer if a parent must confirm.
- **Voice / biometric** (Art. 31) [10]: biometric data = features "used to identify" a person. We
  score speech, we do not identify people, so scores are likely not biometric; **recordings shared
  with a teacher are a higher risk** → this is why recordings are Phase C, opt-in, and need a
  lawyer's answer first.
- Fines up to 3 billion VND (SUB-001 [29]). Cross-border: teacher data stays in our DB; AI
  processors are the same as today (already in the privacy policy).

---

## 7. Risks, metrics, delivery

### 7.1 Risks

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| **Cost blow-up** (big pools, retries, fake classes) | M / H | Pool hard cap per seat; max 2 tries; per-learner 20 pool answers/day; teachers only by owner; trial once; spend guard; `usage_events` per assignment; cost work before paid seats |
| **Cheating with memorised answers** ("bài mẫu", common in IELTS prep) | H / M | AI band is an estimate; later: similarity check vs our `sample_answers` and classmates' transcripts → "sounds memorised" hint; Part 3 follow-up question from the live examiner; teacher hears audio only with opt-in (Phase C) |
| **Teacher spam / overload** (10 assignments a day) | L / M | 10 new per class per day, 20 open; in-app only; learners can leave |
| Tutors do not pay after the trial | M / H | Trial shows the "hours saved" number ("12 students × 4 answers graded = 48 answers you did not listen to"); founding price; fallback keeps classes alive |
| Bank too small / no forecast topics | H / M | David seeds the forecast quarter; Phase B teacher-written sets first |
| Word not in the app list (topic words) | M / L | Clear "not supported yet"; Phase B LLM enrichment of new words (`vocab_words`, shared) |
| Privacy mistake (new field leaks text) | L / H | Consent test walks all teacher routes; results table has no text column; DTO key pinning test like `TestDTOClassProgressHasNoPrivateFields` |
| Teacher sees a learner who did not re-consent | L / H | Server-side filter by `consent_version >= v3`; test |
| Scope creep (centres, comments, LMS) | H / M | Phases; gate per phase on pilot metrics |
| Prompt injection via questions | L (bank only) / M | MVP uses bank sets only; Phase B teacher text gets length limits and is passed as data, not instructions |

### 7.2 Metrics

| Metric | Definition | Pilot target (4 weeks) |
|---|---|---|
| Tutor activation | tutor with ≥5 joined members **and** ≥1 assignment with ≥50% of members done within 14 days | ≥ 2 of the pilot tutors |
| Weekly active tutors | ≥1 new assignment in the week | ≥ 70% of activated tutors |
| Assignments per active tutor per week | count | ≥ 2 |
| **Completion rate** | items done by the due date ÷ items assigned (consented members) | ≥ 60% (on time), ≥ 75% (incl. late) |
| Class learner retention | D30 of class members vs non-class learners | +15 points |
| Trial → paid seats | tutors who buy seats within 14 days of trial end | ≥ 30% |
| Seats per paying tutor | average | ≥ 8 |
| Class member → personal Premium | within 60 days | ≥ 10% |
| AI cost per seat | from `usage_events` with `assignment_id` | ≤ 30k₫ typical |
| Pool exhaustion | classes hitting 100% of pool before month end | < 20% |

New `app_events`: `assignment_created`, `assignment_opened`, `assignment_item_done`,
`assignment_zalo_copied`, `pool_exhausted`, `seat_banner_clicked`. Admin Overview: tutors, seats,
seat revenue, completion rate.

### 7.3 Phased delivery

| Phase | Scope | Days | Acceptance criteria |
|---|---|---|---|
| **A0** (no code) | Talk to 3–5 tutors (show mock screens); confirm price; seed current forecast Part 1/2 topics; teacher terms text | 3–5 (calendar) | ≥2 tutors commit to a 4-week pilot with ≥8 students each |
| **A1** Assignments (IELTS) + consent v3 | Migration 000029 (assignments, items, results, attempt column); teacher CRUD + question-set browse; learner list/detail, dashboard card, `/practice?assignment=` (fixed set); submit path writes results; teacher detail table; Zalo copy; consent v3 + re-consent; audit; i18n | 5–6 | Teacher creates a Part 1 and a Part 2+3 assignment in ≤3 steps; learner sees it on the dashboard, finishes it in the practice screen, sees "done"; teacher sees status + band per question; v2 members show "waiting for consent"; IDOR suite (B → 404 on all routes; non-member submit → 404); consent test covers every new field; no text/audio in any teacher response; `make`-equivalent gates (gofmt, vet, sqlc diff, race tests, tsc, lint, check-ui, npm test, next build) |
| **A2** Seats + pool | `class_seat_blocks`; `tutor_seat` limits; `Meter` bill-to resolver; seat allocation; `GET /api/teacher/pool` + banner; admin `seats.grant` (manual VietQR ref); trial + founding sources; `usage_events.props.assignment_id` | 3–4 | Free learner with a seat: 9 homework answers in one day → 9 full reports, own `ielts_grading` unchanged; without a seat → answers 3+ locked; pool counter atomic (50 parallel answers, pool 10 → exactly 10 pool-graded); pool empty → falls back to own plan; seat block ends → fallback; grant audited with amount/ref |
| **A3** Word lists | `word-lists/check`; `word_list` kind; word drill page (reuse Review card); results by word; add to My words (vocab card) | 2–3 | Teacher pastes 15 words, unknown words flagged; learner says each word, scores saved; words appear in Review and the games "My words" deck; teacher table shows scores per word |
| **B** (after pilot data) | Teacher-written question sets (private, `owner_id`); practice-sentence topic (1 LLM call at creation, editable list); e-mail reminder 24 h before due; LLM enrichment of new words | 6–8 | Each item gated on pilot feedback |
| **C** (later) | Opt-in transcripts/recordings (`class.answers.read`, lawyer check first); teacher comments; templates / copy to class; leaderboard opt-in; examiner topic focus; mock test as homework; payOS for seats | 10+ | Separate plan |

**MVP total: ~11–13 working days** (A1 + A2 + A3) plus A0 calendar time. A1 without A2 gives Free
learners locked answers after 2 per day, so **ship A1 + A2 together** to pilot tutors; A3 can
follow a week later.

---

## 8. Open questions for David

| # | Question | Default answer (used if no reply) |
|---|---|---|
| 1 | Who pays for homework grading? | **The tutor, with class seats** (49,000₫/student/month, min 5; 129,000₫ per 3 months). Fallback: learner's own plan. |
| 2 | Are classes + assignments free without seats? | **Yes.** Only grading uses seats; no seats → learner's own limits. |
| 3 | Tutor trial and founding offer? | **30-day trial, 10 seats, once per teacher. First 10 paying tutors: 35,000₫/seat for 12 months.** |
| 4 | Pool size per seat? | **40 full homework reports + 150 pronunciation scores per month**, pooled in the class. |
| 5 | Does the teacher get personal Premium? | **Yes, while ≥5 seats are active.** |
| 6 | Can a teacher see per-answer band and criteria? | **Yes, with consent v3.** No transcripts, no recordings in the MVP. |
| 7 | Transcripts / recordings for teachers ever? | **Phase C, opt-in per learner per class, after a lawyer's answer on voice data.** |
| 8 | Teacher-written questions in the MVP? | **No.** David seeds the forecast quarter into the shared bank; teacher-written sets are the first Phase B item. |
| 9 | Keep a learner's homework results after they leave? | **Delete at once on leave/remove** (teacher already loses access at once). |
| 10 | Redo rule? | **2 graded tries per question; the latest counts**; the teacher sees the number of tries. |
| 11 | Late work? | **Allowed, marked "late"**; the assignment closes only when the teacher archives it. |
| 12 | Mock test as homework? | **Not in the MVP** (7–12k₫ each); later at 10 pool units per test. |
| 13 | Notifications? | **In-app card + "copy message for Zalo"**; e-mail reminder in Phase B; no Zalo OA. |
| 14 | Who can become a teacher? | **Still only users the owner marks** (P4). Self-serve tutor sign-up after the pilot. |
| 15 | Start gate? | **≥2 tutors commit to a 4-week pilot with ≥8 students each**; paid seats only after the SUB-001 cost work and charging gate are done. |
| 16 | Centres (several teachers, one bill)? | **Not now** (needs organisations, VAT invoices; SUB-001 says no until HKD/company). |

## Sources

Read 2026-12-28. Prices and laws change; check again before launch. [S-n] = source n in
SUB-001-subscription-rbac-plan.md.

- [1] https://getin.work/vi/blog/hoc-phi-gia-su-ielts — IELTS tutor fees in VN 2026: 90k–400k₫/h (Vietnamese), 600k–1M₫/h (native)
- [2] https://bandboosterielts.com/gia-su-ielts-online-1-kem-1.html — 1:1 online IELTS speaking tutor, 500,000₫ per session
- [3] https://azota.vn/bao-gia/ — Azota (VN teacher homework platform): free tier; VIP cá nhân 149,000₫/month or 999,000₫/year
- [4] https://aiteacherhacks.com/quizlet-review-teachers/ — Quizlet Plus for teachers $35.99/year
- [5] https://top-of-class.com/blog/is-quizlet-free — Quizlet: class sets free and unlimited for students from the class page
- [6] https://elsaspeak.com/en/english-for-schools/plans — ELSA for Schools: Team plan 2–50, School plan 51+ (per user, annual)
- [7] https://vn.elsaspeak.com/b2b/school-en/ — ELSA schools: teachers create custom word lists, track students
- [8] https://business.prepedu.com/vi/ — Prep for Business: AI grading for organisations
- [9] https://duoguides.com/why-is-duolingo-for-schools-shutting-down/ — Duolingo for Schools: no new classrooms, closes 31 Jul 2027
- [10] https://static3.luatvietnam.vn/uploaded/vietlawfile/2025/7/91_2025_qh15_incom_110725173542.pdf — Law 91/2025/QH15 (Art. 9 consent, Art. 24 children, Art. 31 biometric)
- [11] https://chinhphu.vn/?docid=216387&pageid=27160 — Decree 356/2025/NĐ-CP (replaces Decree 13/2023), effective 1 Jan 2026
- [12] https://support.google.com/edu/classroom/answer/6020284?hl=en — Google Classroom: due soon / missing / done late (pattern for status chips)
