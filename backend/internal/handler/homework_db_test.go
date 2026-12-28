package handler

// CLS-002 A1 + A2 API tests on the real router with a real Postgres (skipped without
// TEST_DATABASE_URL; a failure with CI_REQUIRE_DB=1): assignments, homework answers through
// the real meter, consent v3, IDOR, leave/remove, the class pool and seats.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/service"
)

// TestDBHomeworkTeacherFlow: create (Part 1, Part 2+3, word list) with validation and audit,
// list, edit, close / reopen, delete, limits.
func TestDBHomeworkTeacherFlow(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Lớp IELTS tối T3")
	p1 := env.questionSet("part1", 4)
	cue := env.questionSet("cue_card", 3)
	base := "/api/teacher/classes/" + c.ID + "/assignments"

	// Bank browse: the set shows; "used" after it was given.
	r := env.do(http.MethodGet, "/api/teacher/question-sets?part=part1&classId="+c.ID+"&q="+env.tag[:6], teacher, "")
	env.expect(r, 200, "question sets")
	if !strings.Contains(r.body, p1.String()) || strings.Contains(r.body, `"used":true`) {
		t.Fatalf("sets: %s", r.body)
	}
	env.expect(env.do(http.MethodGet, "/api/teacher/question-sets?part=part9", teacher, ""), 400, "bad part")

	// Part 1: items frozen from the set, default title = topic, default due = +7 days 23:59 VN.
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`","note":"Nhớ trả lời đủ ý nhé"}`)
	if a.Assignment.ItemCount != 4 || len(a.Items) != 4 || a.Items[0].TaskType != "part1" || !strings.HasPrefix(a.Assignment.Title, "Hometown") {
		t.Fatalf("part1: %+v", a)
	}
	vn, _ := time.LoadLocation("Asia/Ho_Chi_Minh")
	due := a.Assignment.DueAt.In(vn)
	if d := time.Until(due); d < 6*24*time.Hour || d > 8*24*time.Hour || due.Hour() != 23 || due.Minute() != 59 {
		t.Fatalf("default due %s", due)
	}
	if a.Assignment.Link != "http://app.test/assignments/"+a.Assignment.ID {
		t.Fatalf("link %q", a.Assignment.Link)
	}
	if env.audits("assignment.create", a.Assignment.ID, &teacherID) != 1 {
		t.Fatal("no assignment.create audit")
	}
	r = env.do(http.MethodGet, "/api/teacher/question-sets?part=part1&classId="+c.ID, teacher, "")
	if !strings.Contains(r.body, `"used":true`) {
		t.Fatalf("used badge: %s", r.body)
	}
	// Part 2+3: the cue card (with its points) then the Part 3 questions.
	b := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part23","questionSetId":"`+cue.String()+`","title":"Bài 2"}`)
	if len(b.Items) != 4 || b.Items[0].TaskType != "part2" || len(b.Items[0].Points) != 3 || b.Items[3].TaskType != "part3" || b.Assignment.Title != "Bài 2" {
		t.Fatalf("part23: %+v", b.Items)
	}
	// Wrong kind for the set.
	r = env.do(http.MethodPost, base, teacher, `{"kind":"ielts_part1","questionSetId":"`+cue.String()+`"}`)
	if r.code != 400 || r.errCode() != "assignment_invalid" {
		t.Fatalf("kind/set mismatch: %d %s", r.code, r.body)
	}
	// Word lists: 5-30 known words, forms mapped to headwords, duplicates dropped.
	r = env.do(http.MethodPost, "/api/teacher/word-lists/check", teacher, `{"text":"study, studies\nenvironment;zzqxw, protect"}`)
	env.expect(r, 200, "check words")
	if !strings.Contains(r.body, `"status":"duplicate"`) || !strings.Contains(r.body, `"status":"unknown"`) || !strings.Contains(r.body, `"known":3`) {
		t.Fatalf("check: %s", r.body)
	}
	r = env.do(http.MethodPost, base, teacher, `{"kind":"word_list","words":["study","zzqxw","environment","protect","pollution","energy"]}`)
	if r.code != 400 || r.errCode() != "word_unknown" || !strings.Contains(r.body, "zzqxw") {
		t.Fatalf("unknown word: %d %s", r.code, r.body)
	}
	r = env.do(http.MethodPost, base, teacher, `{"kind":"word_list","words":["study","studies","environment","protect"]}`)
	if r.code != 400 || r.errCode() != "word_count" {
		t.Fatalf("too few: %d %s", r.code, r.body)
	}
	w := env.newAssignment(teacher, c.ID, `{"kind":"word_list","words":["study","environment","protect","pollution","energy","Studies"]}`)
	if len(w.Items) != 5 || w.Items[0].TaskType != "word" || w.Items[0].Prompt != "study" {
		t.Fatalf("words: %+v", w.Items)
	}
	var vocabLinked int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM class_assignment_items WHERE assignment_id = $1 AND vocab_word_id IS NOT NULL`, w.Assignment.ID).Scan(&vocabLinked)
	if vocabLinked != 5 {
		t.Fatalf("vocab ids %d", vocabLinked)
	}
	// Note / title / due validation.
	for name, body := range map[string]string{
		"bidi note":  `{"kind":"ielts_part1","questionSetId":"` + p1.String() + `","note":"a\u202eb"}`,
		"long note":  `{"kind":"ielts_part1","questionSetId":"` + p1.String() + `","note":"` + strings.Repeat("x", 501) + `"}`,
		"past due":   `{"kind":"ielts_part1","questionSetId":"` + p1.String() + `","dueAt":"2020-01-01T00:00:00Z"}`,
		"far due":    `{"kind":"ielts_part1","questionSetId":"` + p1.String() + `","dueAt":"` + time.Now().AddDate(1, 0, 0).UTC().Format(time.RFC3339) + `"}`,
		"zwsp title": `{"kind":"ielts_part1","questionSetId":"` + p1.String() + `","title":"A\u200bB"}`,
		"no kind":    `{"questionSetId":"` + p1.String() + `"}`,
	} {
		if r := env.do(http.MethodPost, base, teacher, body); r.code != 400 {
			t.Errorf("%s: %d %s", name, r.code, r.body)
		}
	}
	// List with counts.
	r = env.do(http.MethodGet, base, teacher, "")
	env.expect(r, 200, "list")
	var list struct {
		Assignments []struct {
			ID   string `json:"id"`
			Done int    `json:"done"`
		} `json:"assignments"`
		Pool *struct{ Seats int } `json:"pool"`
	}
	_ = json.Unmarshal([]byte(r.body), &list)
	if len(list.Assignments) != 3 || list.Pool == nil {
		t.Fatalf("list: %s", r.body)
	}
	// Edit title / due, close, reopen: audited.
	newDue := time.Now().Add(48 * time.Hour).UTC().Format(time.RFC3339)
	r = env.do(http.MethodPatch, base+"/"+a.Assignment.ID, teacher, `{"title":"Part 1 tuần 1","dueAt":"`+newDue+`"}`)
	env.expect(r, 200, "edit")
	if got := decode[assignmentResp](t, r); got.Assignment.Title != "Part 1 tuần 1" || env.audits("assignment.update", a.Assignment.ID, &teacherID) != 1 {
		t.Fatalf("edit: %s", r.body)
	}
	r = env.do(http.MethodPatch, base+"/"+a.Assignment.ID, teacher, `{"closed":true}`)
	if decode[assignmentResp](t, r).Assignment.Closed != true || env.audits("assignment.close", a.Assignment.ID, &teacherID) != 1 {
		t.Fatalf("close: %s", r.body)
	}
	env.expect(env.do(http.MethodPatch, base+"/"+a.Assignment.ID, teacher, `{"closed":false}`), 200, "reopen")
	if env.audits("assignment.reopen", a.Assignment.ID, &teacherID) != 1 {
		t.Fatal("reopen not audited")
	}
	// Delete without answers: gone, audited.
	env.expect(env.do(http.MethodDelete, base+"/"+b.Assignment.ID, teacher, ""), 204, "delete")
	if env.audits("assignment.delete", b.Assignment.ID, &teacherID) != 1 {
		t.Fatal("delete not audited")
	}
	env.expect(env.do(http.MethodGet, base+"/"+b.Assignment.ID, teacher, ""), 404, "deleted")
	// 10 new a day per class.
	for i := 0; i < 8; i++ {
		env.do(http.MethodPost, base, teacher, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	}
	r = env.do(http.MethodPost, base, teacher, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	if r.code != 409 || r.errCode() != "assignment_too_many" {
		t.Fatalf("11th today: %d %s", r.code, r.body)
	}
	// vi message.
	if r := env.doReq(http.MethodPost, base, teacher, "vi", `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`); !strings.Contains(r.body, "quá nhiều bài tập") {
		t.Fatalf("vi: %s", r.body)
	}
}

// TestDBHomeworkLearnerFlow: learner list / detail, answers through the real meter and
// pronunciation service, tries, results the teacher sees (bands only), word drill → My words,
// done / late, delete refused with results.
func TestDBHomeworkLearnerFlow(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	learnerID, learner := env.user("learner", "learner")
	_, other := env.user("other", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Homework class")
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	p1 := env.questionSet("part1", 2)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	w := env.newAssignment(teacher, c.ID, `{"kind":"word_list","words":["study","environment","protect","pollution","energy"]}`)

	// Learner list and detail; another learner sees nothing.
	r := env.do(http.MethodGet, "/api/assignments?status=open", learner, "")
	env.expect(r, 200, "my list")
	if !strings.Contains(r.body, a.Assignment.ID) || !strings.Contains(r.body, `"consentCurrent":true`) || !strings.Contains(r.body, `"className":"Homework class"`) {
		t.Fatalf("list: %s", r.body)
	}
	if r := env.do(http.MethodGet, "/api/assignments", other, ""); strings.Contains(r.body, a.Assignment.ID) {
		t.Fatalf("other learner sees it: %s", r.body)
	}
	env.expect(env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, other, ""), 404, "other learner detail")
	r = env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, learner, "")
	env.expect(r, 200, "detail")
	if !strings.Contains(r.body, `"triesLeft":2`) || !strings.Contains(r.body, env.email("teacher")) {
		t.Fatalf("detail: %s", r.body)
	}

	// Answer item 0 (Part 1): graded, linked, result row.
	r = env.answer(learner, a.Assignment.ID, 0, "part1")
	env.expect(r, 201, "answer 0")
	he.waitGraded()
	var attemptID uuid.UUID
	var gradedBy string
	if err := env.pool.QueryRow(context.Background(), `SELECT attempt_id, graded_by FROM class_assignment_attempts WHERE assignment_id = $1 AND position = 0`, a.Assignment.ID).Scan(&attemptID, &gradedBy); err != nil {
		t.Fatalf("attempt link: %v", err)
	}
	var prompt string
	_ = env.pool.QueryRow(context.Background(), `SELECT task_prompt FROM pronunciation_attempts WHERE id = $1`, attemptID).Scan(&prompt)
	if prompt != a.Items[0].Prompt || gradedBy != "own_plan" {
		t.Fatalf("attempt prompt %q (want the frozen item), graded by %s", prompt, gradedBy)
	}
	d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID)
	if len(d.Members) != 1 || d.Members[0].Status != "in_progress" || d.Members[0].Done != 1 || len(d.Members[0].Results) != 1 {
		t.Fatalf("teacher view: %+v", d.Members)
	}
	res := d.Members[0].Results[0]
	if res.Band == nil || res.Criteria.FC == nil || res.Criteria.LR == nil || res.Criteria.GRA == nil || res.Criteria.P == nil || res.Tries != 1 {
		t.Fatalf("result bands: %+v", res)
	}
	// No transcript, audio or feedback text in the teacher's answer.
	raw := env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+"/assignments/"+a.Assignment.ID, teacher, "").body
	for _, bad := range []string{"secret", "transcript", "uploads", "audio", "rationale", "recognized", "feedback", "summary"} {
		if strings.Contains(strings.ToLower(raw), bad) {
			t.Fatalf("teacher answer holds %q: %s", bad, raw)
		}
	}
	// Second try counts (latest); a third is refused before any billing.
	env.expect(env.answer(learner, a.Assignment.ID, 0, "part1"), 201, "answer 0 again")
	speechBefore := env.used(learnerID, "speech_scoring")
	r = env.answer(learner, a.Assignment.ID, 0, "part1")
	if r.code != 409 || r.errCode() != "assignment_no_tries" || env.used(learnerID, "speech_scoring") != speechBefore {
		t.Fatalf("third try: %d %s", r.code, r.body)
	}
	// Mismatched item, bad position, a shadowing answer with an assignment.
	for name, tc := range map[string]struct {
		pos  int
		task string
	}{"part2 for a part1 item": {1, "part2"}, "position 9": {9, "part1"}, "shadowing": {1, "shadowing"}} {
		r := env.answer(learner, a.Assignment.ID, tc.pos, tc.task)
		// shadowing is no homework task type: refused by the meter's form check (400).
		if r.code != 400 || (tc.task != "shadowing" && r.errCode() != "assignment_item_mismatch") {
			t.Errorf("%s: %d %s", name, r.code, r.body)
		}
	}
	if env.used(learnerID, "speech_scoring") != speechBefore {
		t.Fatal("a refused homework answer was billed")
	}
	// Finish → done; then the due date moves before the last answer → late.
	env.expect(env.answer(learner, a.Assignment.ID, 1, "part1"), 201, "answer 1")
	he.waitGraded()
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); d.Members[0].Status != "done" || d.Members[0].Done != 2 || d.Members[0].Tries != 3 {
		t.Fatalf("done: %+v", d.Members[0])
	}
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_assignments SET due_at = now() - interval '1 hour' WHERE id = $1`, a.Assignment.ID); err != nil {
		t.Fatal(err)
	}
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); d.Members[0].Status != "late" || !d.Members[0].Results[0].Late {
		t.Fatalf("late: %+v", d.Members[0])
	}
	if r := env.do(http.MethodGet, "/api/assignments?status=done", learner, ""); !strings.Contains(r.body, a.Assignment.ID) {
		t.Fatalf("done list: %s", r.body)
	}
	// Delete with answers: 409; closing works and stops answers.
	r = env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID+"/assignments/"+a.Assignment.ID, teacher, "")
	if r.code != 409 || r.errCode() != "assignment_has_results" {
		t.Fatalf("delete with results: %d %s", r.code, r.body)
	}

	// Word drill: scored, saved, the word goes to My words.
	r = env.answer(learner, w.Assignment.ID, 0, "word")
	env.expect(r, 200, "word 0")
	if !strings.Contains(r.body, `"word":"study"`) {
		t.Fatalf("word: %s", r.body)
	}
	var words int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM review_words WHERE user_id = $1 AND kind = 'vocab' AND word = 'study'`, learnerID).Scan(&words)
	if words != 1 {
		t.Fatalf("My words rows = %d", words)
	}
	if d := env.teacherAssignment(teacher, c.ID, w.Assignment.ID); d.Members[0].Results[0].Score == nil || d.Members[0].Results[0].Band != nil {
		t.Fatalf("word result: %+v", d.Members[0].Results)
	}
	// A word answer on an IELTS item and the other way round are refused.
	if r := env.answer(learner, a.Assignment.ID, 1, "word"); r.code != 400 && r.code != 409 {
		t.Fatalf("word on part1 item: %d %s", r.code, r.body)
	}
	if r := env.answer(learner, w.Assignment.ID, 1, "part1"); r.code != 400 {
		t.Fatalf("part1 on word item: %d %s", r.code, r.body)
	}
	// A provider failure gives the try back (and the unit).
	he.scoreFail.Store(true)
	if r := env.answer(learner, w.Assignment.ID, 1, "word"); r.code < 500 {
		t.Fatalf("failing scorer: %d", r.code)
	}
	he.scoreFail.Store(false)
	var tries int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM class_assignment_results WHERE assignment_id = $1 AND position = 1`, w.Assignment.ID).Scan(&tries)
	if tries != 0 {
		t.Fatalf("failed answer kept a try row (%d)", tries)
	}
	// Closed assignment: 409 before billing.
	env.expect(env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID+"/assignments/"+w.Assignment.ID, teacher, `{"closed":true}`), 200, "close")
	if r := env.answer(learner, w.Assignment.ID, 1, "word"); r.code != 409 || r.errCode() != "assignment_closed" {
		t.Fatalf("closed: %d %s", r.code, r.body)
	}
}

// TestDBHomeworkConsentV3: members who agreed to v2 show only "waiting for consent" (their
// results hidden, not in the counts) until they agree to v3 from the assignment page.
func TestDBHomeworkConsentV3(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	learnerID, learner := env.user("learner", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Consent v3")
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_members SET consent_version = '2026-12-class-v2' WHERE user_id = $1`, learnerID); err != nil {
		t.Fatal(err)
	}
	p1 := env.questionSet("part1", 1)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	// A v2 member can still do homework.
	env.expect(env.answer(learner, a.Assignment.ID, 0, "part1"), 201, "answer as v2")
	he.waitGraded()
	d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID)
	if d.Members[0].Status != "consent" || d.Members[0].Done != 0 || len(d.Members[0].Results) != 0 || d.Members[0].Tries != 0 {
		t.Fatalf("v2 member: %+v", d.Members[0])
	}
	raw := env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+"/assignments/"+a.Assignment.ID, teacher, "").body
	if strings.Contains(raw, `"band":`) && !strings.Contains(raw, `"band":null`) {
		// averages carry no band either
		var x struct {
			Averages []struct{ Band *float64 } `json:"averages"`
		}
		_ = json.Unmarshal([]byte(raw), &x)
		for _, av := range x.Averages {
			if av.Band != nil {
				t.Fatalf("average holds a v2 member's band: %s", raw)
			}
		}
	}
	if r := env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+"/assignments", teacher, ""); !strings.Contains(r.body, `"done":0`) || !strings.Contains(r.body, `"avgBand":null`) || !strings.Contains(r.body, `"consented":0`) {
		t.Fatalf("list counts a v2 member: %s", r.body)
	}
	if r := env.do(http.MethodGet, "/api/assignments", learner, ""); !strings.Contains(r.body, `"consentCurrent":false`) {
		t.Fatalf("learner not told: %s", r.body)
	}
	// Re-consent: an old version is refused; v3 stored + audited; results show at once.
	r := env.do(http.MethodPost, "/api/classes/"+c.ID+"/consent", learner, `{"consentVersion":"2026-12-class-v2"}`)
	if r.code != 409 || r.errCode() != "consent_outdated" {
		t.Fatalf("old version: %d %s", r.code, r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/classes/"+c.ID+"/consent", learner, `{"consentVersion":"`+service.ClassConsentVersion+`"}`), 204, "reconsent")
	if env.audits("class.member.reconsent", c.ID, &learnerID) != 1 {
		t.Fatal("reconsent not audited")
	}
	env.expect(env.do(http.MethodPost, "/api/classes/"+c.ID+"/consent", learner, `{"consentVersion":"`+service.ClassConsentVersion+`"}`), 204, "again")
	if env.audits("class.member.reconsent", c.ID, &learnerID) != 1 {
		t.Fatal("same-version reconsent audited twice")
	}
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); d.Members[0].Status != "done" || len(d.Members[0].Results) != 1 {
		t.Fatalf("after v3: %+v", d.Members[0])
	}
	// Joining with the old version stays 409; a non-member cannot reconsent.
	_, stranger := env.user("stranger", "learner")
	env.expect(env.do(http.MethodPost, "/api/classes/"+c.ID+"/consent", stranger, `{"consentVersion":"`+service.ClassConsentVersion+`"}`), 404, "stranger reconsent")
	if service.ClassConsentVersion != "2026-12-class-v3" {
		t.Fatalf("version %s", service.ClassConsentVersion)
	}
}

// TestDBHomeworkIDOR: teacher B on every assignment route of A's class → 404 and nothing
// changed; learners outside the class, removed / left learners, archived / deleted classes.
func TestDBHomeworkIDOR(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	aID, teacherA := env.user("teacherA", "learner")
	bID, teacherB := env.user("teacherB", "learner")
	l1ID, l1 := env.user("l1", "learner")
	l2ID, l2 := env.user("l2", "learner")
	_, outsider := env.user("outsider", "learner")
	_, admin := env.user("admin", "admin")
	env.makeTeacher(owner, aID)
	env.makeTeacher(owner, bID)
	cA := env.newClass(teacherA, "A class")
	cB := env.newClass(teacherB, "B class")
	env.expect(env.join(l1, *cA.JoinCode), 200, "l1 join")
	env.expect(env.join(l2, *cA.JoinCode), 200, "l2 join")
	p1 := env.questionSet("part1", 2)
	a := env.newAssignment(teacherA, cA.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	env.expect(env.answer(l1, a.Assignment.ID, 0, "part1"), 201, "l1 answers")
	env.expect(env.answer(l2, a.Assignment.ID, 0, "part1"), 201, "l2 answers")
	he.waitGraded()

	aPath := "/api/teacher/classes/" + cA.ID + "/assignments"
	// B with A's class id, and B's own class id with A's assignment id: always 404.
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodGet, aPath, ""},
		{http.MethodPost, aPath, `{"kind":"ielts_part1","questionSetId":"` + p1.String() + `"}`},
		{http.MethodGet, aPath + "/" + a.Assignment.ID, ""},
		{http.MethodPatch, aPath + "/" + a.Assignment.ID, `{"title":"hacked","closed":true}`},
		{http.MethodDelete, aPath + "/" + a.Assignment.ID, ""},
		{http.MethodGet, "/api/teacher/classes/" + cB.ID + "/assignments/" + a.Assignment.ID, ""},
		{http.MethodPatch, "/api/teacher/classes/" + cB.ID + "/assignments/" + a.Assignment.ID, `{"closed":true}`},
		{http.MethodDelete, "/api/teacher/classes/" + cB.ID + "/assignments/" + a.Assignment.ID, ""},
		{http.MethodGet, "/api/teacher/question-sets?part=part1&classId=" + cA.ID, ""},
	} {
		if r := env.do(tc.method, tc.path, teacherB, tc.body); r.code != 404 {
			t.Errorf("B %s %s: %d %s", tc.method, tc.path, r.code, r.body)
		}
	}
	if d := env.teacherAssignment(teacherA, cA.ID, a.Assignment.ID); d.Assignment.Title == "hacked" || d.Assignment.Closed {
		t.Fatal("B changed A's assignment")
	}
	// Learners and admins have no teacher routes (403); no token 401; bad ids 400.
	for _, tok := range []string{l1, admin} {
		env.expect(env.do(http.MethodGet, aPath+"/"+a.Assignment.ID, tok, ""), 403, "non-teacher")
		env.expect(env.do(http.MethodGet, "/api/teacher/pool", tok, ""), 403, "non-teacher pool")
	}
	env.expect(env.do(http.MethodGet, aPath, "", ""), 401, "no token")
	env.expect(env.do(http.MethodGet, aPath+"/not-a-uuid", teacherA, ""), 400, "bad aid")
	// B's pool lists only B's classes.
	if r := env.do(http.MethodGet, "/api/teacher/pool", teacherB, ""); strings.Contains(r.body, cA.ID) {
		t.Fatalf("B's pool shows A's class: %s", r.body)
	}
	// An outsider: 404 on the learner page and on a homework answer (nothing billed).
	env.expect(env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, outsider, ""), 404, "outsider detail")
	if r := env.answer(outsider, a.Assignment.ID, 1, "part1"); r.code != 404 || r.errCode() != "assignment_not_found" {
		t.Fatalf("outsider answer: %d %s", r.code, r.body)
	}
	// The teacher cannot answer their own class's homework (not a member).
	if r := env.answer(teacherA, a.Assignment.ID, 1, "part1"); r.code != 404 {
		t.Fatalf("teacher answer: %d %s", r.code, r.body)
	}
	// Removed learner: results deleted at once, 404 everywhere, gone from the teacher view.
	env.expect(env.do(http.MethodDelete, "/api/teacher/classes/"+cA.ID+"/members/"+l1ID.String(), teacherA, ""), 204, "remove l1")
	countRows := func(uid uuid.UUID) int {
		var n int
		_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM class_assignment_results WHERE user_id = $1`, uid).Scan(&n)
		return n
	}
	if countRows(l1ID) != 0 {
		t.Fatal("removed learner's results kept")
	}
	env.expect(env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, l1, ""), 404, "removed detail")
	if r := env.answer(l1, a.Assignment.ID, 1, "part1"); r.code != 404 {
		t.Fatalf("removed answer: %d", r.code)
	}
	// Their attempts stay in their own history (the link table goes with the result? no:
	// attempts are the learner's).
	var attempts int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM pronunciation_attempts WHERE user_id = $1`, l1ID).Scan(&attempts)
	if attempts != 1 {
		t.Fatalf("removed learner's attempts: %d", attempts)
	}
	// Left learner: same.
	env.expect(env.do(http.MethodPost, "/api/classes/"+cA.ID+"/leave", l2, ""), 204, "l2 leaves")
	if countRows(l2ID) != 0 {
		t.Fatal("left learner's results kept")
	}
	if d := env.teacherAssignment(teacherA, cA.ID, a.Assignment.ID); len(d.Members) != 0 {
		t.Fatalf("teacher still sees left members: %+v", d.Members)
	}
	// Archived class: answers 409 assignment_closed, no new assignment.
	env.expect(env.join(l2, *cA.JoinCode), 200, "l2 back")
	env.expect(env.do(http.MethodPatch, "/api/teacher/classes/"+cA.ID, teacherA, `{"archived":true}`), 200, "archive")
	if r := env.answer(l2, a.Assignment.ID, 1, "part1"); r.code != 409 || r.errCode() != "assignment_closed" {
		t.Fatalf("archived class answer: %d %s", r.code, r.body)
	}
	if r := env.do(http.MethodPost, aPath, teacherA, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`); r.code != 409 || r.errCode() != "class_archived" {
		t.Fatalf("create on archived: %d %s", r.code, r.body)
	}
	// Deleted class: everything 404.
	env.expect(env.do(http.MethodDelete, "/api/teacher/classes/"+cA.ID, teacherA, ""), 204, "delete class")
	env.expect(env.do(http.MethodGet, aPath+"/"+a.Assignment.ID, teacherA, ""), 404, "deleted class detail")
	env.expect(env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, l2, ""), 404, "deleted class learner")
	if r := env.answer(l2, a.Assignment.ID, 1, "part1"); r.code != 404 {
		t.Fatalf("deleted class answer: %d", r.code)
	}
}

// TestDBHomeworkPoolFirst: a Free learner with a seat gets 9 full reports in one day from the
// class pool (own counters untouched); without a seat answers 3+ are locked; pool empty / cap
// reached / seats ended → own plan; refunds on provider failure.
func TestDBHomeworkPoolFirst(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	ownerID, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	seatedID, seated := env.user("seated", "learner")
	unseatedID, unseated := env.user("unseated", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Pool class")
	env.expect(env.join(seated, *c.JoinCode), 200, "join seated")
	time.Sleep(5 * time.Millisecond)
	env.expect(env.join(unseated, *c.JoinCode), 200, "join unseated")
	p1 := env.questionSet("part1", 5)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)

	// Trial: 10 seats → both seated. Use a 1-seat grant instead to have a learner without a seat.
	r := env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"grant","seats":1,"months":1,"reason":"pilot"}`)
	env.expect(r, 201, "grant 1 seat")
	if env.audits("seats.grant", c.ID, &ownerID) != 1 {
		t.Fatal("seats.grant not audited")
	}
	// 9 answers in a day (5 items x 2 tries, minus 1) for the seated Free learner: all full.
	n := 0
	for pos := 0; pos < 5; pos++ {
		for try := 0; try < 2 && n < 9; try++ {
			env.expect(env.answer(seated, a.Assignment.ID, pos, "part1"), 201, fmt.Sprintf("seated answer %d", n))
			n++
		}
	}
	he.waitGraded()
	if g, s := env.usedPool(c.ID, "class_grading"), env.usedPool(c.ID, "class_speech"); g != 9 || s != 9 {
		t.Fatalf("pool used grading %d speech %d, want 9/9", g, s)
	}
	if env.used(seatedID, "ielts_grading") != 0 || env.used(seatedID, "speech_scoring") != 0 {
		t.Fatalf("own counters moved: grading %d speech %d", env.used(seatedID, "ielts_grading"), env.used(seatedID, "speech_scoring"))
	}
	var pooled, locked int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FILTER (WHERE graded_by = 'class_pool'), count(*) FILTER (WHERE graded_by = 'locked')
		FROM class_assignment_attempts WHERE user_id = $1`, seatedID).Scan(&pooled, &locked)
	if pooled != 9 || locked != 0 {
		t.Fatalf("seated: pooled %d locked %d", pooled, locked)
	}
	var withBand int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM class_assignment_results WHERE user_id = $1 AND band IS NOT NULL`, seatedID).Scan(&withBand)
	if withBand != 5 {
		t.Fatalf("seated results with a band: %d", withBand)
	}
	var covered int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM usage_events WHERE user_id = $1 AND covered_by = 'class_pool' AND assignment_id = $2`, seatedID, a.Assignment.ID).Scan(&covered)
	if covered != 18 { // 9 speech + 9 grading
		t.Fatalf("pool usage events %d", covered)
	}
	// The unseated Free learner (2nd in join order, 1 seat): own plan, answers 3+ locked.
	for pos := 0; pos < 4; pos++ {
		env.expect(env.answer(unseated, a.Assignment.ID, pos, "part1"), 201, fmt.Sprintf("unseated %d", pos))
	}
	he.waitGraded()
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FILTER (WHERE graded_by = 'own_plan'), count(*) FILTER (WHERE graded_by = 'locked')
		FROM class_assignment_attempts WHERE user_id = $1`, unseatedID).Scan(&pooled, &locked)
	if pooled != 2 || locked != 2 || env.used(unseatedID, "ielts_grading") != 2 {
		t.Fatalf("unseated: own %d locked %d grading %d", pooled, locked, env.used(unseatedID, "ielts_grading"))
	}
	if g := env.usedPool(c.ID, "class_grading"); g != 9 {
		t.Fatalf("unseated used the pool: %d", g)
	}
	d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID)
	for _, m := range d.Members {
		if m.Email == env.email("unseated") && (len(m.Results) != 4 || !m.Results[2].Locked || m.Results[0].Locked) {
			t.Fatalf("teacher view of locked answers: %+v", m.Results)
		}
	}
	// Teacher pool page: 1 seat, 40/150 limits, 1 learner without a seat.
	r = env.do(http.MethodGet, "/api/teacher/pool", teacher, "")
	if !strings.Contains(r.body, `"seats":1`) || !strings.Contains(r.body, `"gradingUsed":9`) || !strings.Contains(r.body, `"gradingLimit":40`) ||
		!strings.Contains(r.body, `"speechLimit":150`) || !strings.Contains(r.body, `"withoutSeat":1`) || !strings.Contains(r.body, `"premium":false`) {
		t.Fatalf("pool page: %s", r.body)
	}

	// A provider failure (LLM) gives the pool grading unit back.
	b := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	he.llmFail.Store(true)
	env.expect(env.answer(seated, b.Assignment.ID, 0, "part1"), 201, "answer with failing LLM")
	he.waitGraded()
	he.llmFail.Store(false)
	if g, s := env.usedPool(c.ID, "class_grading"), env.usedPool(c.ID, "class_speech"); g != 9 || s != 10 {
		t.Fatalf("after LLM failure: grading %d (want 9: refunded) speech %d (want 10)", g, s)
	}
	// A provider failure (Azure) gives the speech unit and the try back.
	he.scoreFail.Store(true)
	if r := env.answer(seated, b.Assignment.ID, 1, "part1"); r.code < 500 {
		t.Fatalf("failing scorer: %d", r.code)
	}
	he.scoreFail.Store(false)
	if s := env.usedPool(c.ID, "class_speech"); s != 10 {
		t.Fatalf("speech after Azure failure: %d", s)
	}
	// Daily cap: 20 pool-graded answers a day → the 21st uses the own plan.
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_pool_daily SET used = 20 WHERE user_id = $1 AND metric = 'class_grading'`, seatedID); err != nil {
		t.Fatal(err)
	}
	env.expect(env.answer(seated, b.Assignment.ID, 1, "part1"), 201, "over the daily cap")
	he.waitGraded()
	var lastBy string
	_ = env.pool.QueryRow(context.Background(), `SELECT graded_by FROM class_assignment_attempts WHERE user_id = $1 AND assignment_id = $2 AND position = 1`, seatedID, b.Assignment.ID).Scan(&lastBy)
	if lastBy != "own_plan" || env.used(seatedID, "ielts_grading") != 1 {
		t.Fatalf("over the cap: graded by %s, own grading %d", lastBy, env.used(seatedID, "ielts_grading"))
	}
	// Pool empty: both units fall back to the own plan.
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_pool_daily SET used = 0 WHERE user_id = $1 AND metric = 'class_grading'`, seatedID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_pool_usage SET used = 150 WHERE class_id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	speech := env.used(seatedID, "speech_scoring")
	env.expect(env.answer(seated, b.Assignment.ID, 2, "part1"), 201, "pool empty")
	he.waitGraded()
	if env.used(seatedID, "speech_scoring") != speech+1 || env.used(seatedID, "ielts_grading") != 2 {
		t.Fatalf("pool empty: speech %d grading %d", env.used(seatedID, "speech_scoring"), env.used(seatedID, "ielts_grading"))
	}
	// Seats ended: own plan (Free: the 3rd full report today is locked).
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_pool_usage SET used = 0 WHERE class_id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_seat_grants SET starts_at = now() - interval '40 days', ends_at = now() - interval '1 minute' WHERE class_id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	env.expect(env.answer(seated, b.Assignment.ID, 3, "part1"), 201, "seats ended")
	he.waitGraded()
	_ = env.pool.QueryRow(context.Background(), `SELECT graded_by FROM class_assignment_attempts WHERE user_id = $1 AND assignment_id = $2 AND position = 3`, seatedID, b.Assignment.ID).Scan(&lastBy)
	if lastBy != "locked" || env.usedPool(c.ID, "class_grading") != 0 {
		t.Fatalf("seats ended: graded by %s, pool %d", lastBy, env.usedPool(c.ID, "class_grading"))
	}
}

// TestDBHomeworkKillSwitch: pool answers count against AI_DAILY_LIMIT_PER_USER too.
func TestDBHomeworkKillSwitch(t *testing.T) {
	he := newHomeworkEnv(t, 3)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	learnerID, learner := env.user("learner", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Kill switch")
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	p1 := env.questionSet("part1", 3)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	env.expect(env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"trial"}`), 201, "trial")
	// Answer 1: speech + grading from the pool = 2 ai_total; answer 2: speech (3) then the
	// grading is refused by the cap (locked, no fallback); answer 3: 429 before anything.
	env.expect(env.answer(learner, a.Assignment.ID, 0, "part1"), 201, "1")
	he.waitGraded()
	env.expect(env.answer(learner, a.Assignment.ID, 1, "part1"), 201, "2")
	he.waitGraded()
	r := env.answer(learner, a.Assignment.ID, 2, "part1")
	if r.code != 429 || !strings.Contains(r.body, `"cap":true`) {
		t.Fatalf("over the kill switch: %d %s", r.code, r.body)
	}
	if env.used(learnerID, "ai_total") != 3 || env.usedPool(c.ID, "class_grading") != 1 || env.usedPool(c.ID, "class_speech") != 2 {
		t.Fatalf("ai_total %d pool grading %d speech %d", env.used(learnerID, "ai_total"), env.usedPool(c.ID, "class_grading"), env.usedPool(c.ID, "class_speech"))
	}
	var tries int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM class_assignment_results WHERE assignment_id = $1 AND position = 2`, a.Assignment.ID).Scan(&tries)
	if tries != 0 {
		t.Fatal("a refused answer kept its try")
	}
}

// TestDBHomeworkSeats: grant rules (prices, minimum, founding, trial once), who may grant,
// cancel, teacher Premium from 5 seats, admin list.
func TestDBHomeworkSeats(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	ownerID, owner := env.user("owner", "owner")
	_, admin := env.user("admin", "admin")
	teacherID, teacher := env.user("teacher", "learner")
	_, learner := env.user("learner", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Seats")
	c2 := env.newClass(teacher, "Seats 2")
	path := "/api/admin/classes/" + c.ID + "/seats"
	for name, tc := range map[string]struct {
		tok, body, code string
		status          int
	}{
		"4 paid seats":       {owner, `{"source":"manual_payment","seats":4,"months":1,"amountVnd":196000,"paymentRef":"FT1"}`, "seat_invalid", 400},
		"2 months":           {owner, `{"source":"manual_payment","seats":5,"months":2,"amountVnd":490000,"paymentRef":"FT1"}`, "seat_invalid", 400},
		"wrong amount":       {owner, `{"source":"manual_payment","seats":5,"months":1,"amountVnd":200000,"paymentRef":"FT1"}`, "seat_amount", 409},
		"no reference":       {owner, `{"source":"manual_payment","seats":5,"months":1,"amountVnd":245000}`, "seat_invalid", 400},
		"admin paid":         {admin, `{"source":"manual_payment","seats":5,"months":1,"amountVnd":245000,"paymentRef":"FT1"}`, "forbidden", 403},
		"learner":            {learner, `{"source":"trial"}`, "forbidden", 403},
		"trial 5 seats":      {owner, `{"source":"trial","seats":5}`, "seat_invalid", 400},
		"grant no reason":    {owner, `{"source":"grant","seats":3,"months":1}`, "seat_invalid", 400},
		"grant with money":   {owner, `{"source":"grant","seats":3,"months":1,"amountVnd":1000,"reason":"x"}`, "seat_invalid", 400},
		"founding 13 months": {owner, `{"source":"founding","seats":5,"months":13,"amountVnd":2275000,"paymentRef":"FT1"}`, "seat_invalid", 400},
		"unknown source":     {owner, `{"source":"gift","seats":5,"months":1}`, "seat_invalid", 400},
	} {
		r := env.do(http.MethodPost, path, tc.tok, tc.body)
		if r.code != tc.status || r.errCode() != tc.code {
			t.Errorf("%s: %d %s", name, r.code, r.body)
		}
	}
	if r := env.do(http.MethodPost, "/api/admin/classes/"+uuid.NewString()+"/seats", owner, `{"source":"trial"}`); r.code != 404 {
		t.Fatalf("unknown class: %d", r.code)
	}
	// An admin may give the trial (free) once per teacher (whatever class).
	env.expect(env.do(http.MethodPost, path, admin, `{"source":"trial"}`), 201, "trial by admin")
	r := env.do(http.MethodPost, "/api/admin/classes/"+c2.ID+"/seats", owner, `{"source":"trial"}`)
	if r.code != 409 || r.errCode() != "seat_trial_used" {
		t.Fatalf("second trial: %d %s", r.code, r.body)
	}
	// 10 trial seats → the teacher has Premium (>= 5 seats).
	st, _, err := he.ent.State(context.Background(), teacherID)
	if err != nil || st.Code != service.PlanPremium {
		t.Fatalf("teacher plan with 10 seats: %+v %v", st, err)
	}
	// Paid: 3 months at 129,000 per seat; founding at 35,000 per seat per month.
	r = env.do(http.MethodPost, path, owner, `{"source":"manual_payment","seats":5,"months":3,"amountVnd":645000,"paymentRef":"FT123"}`)
	env.expect(r, 201, "3 months")
	var g struct {
		ID        string `json:"id"`
		AmountVnd int64  `json:"amountVnd"`
		Active    bool   `json:"active"`
	}
	_ = json.Unmarshal([]byte(r.body), &g)
	if g.AmountVnd != 645000 || !g.Active {
		t.Fatalf("grant: %s", r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/admin/classes/"+c2.ID+"/seats", owner, `{"source":"founding","seats":6,"months":12,"amountVnd":2520000,"paymentRef":"FT9"}`), 201, "founding")
	var detail string
	_ = env.pool.QueryRow(context.Background(), `SELECT detail::text FROM audit_log WHERE action = 'seats.grant' AND target_id = $1 AND detail->>'source' = 'manual_payment'`, c.ID).Scan(&detail)
	if !strings.Contains(detail, `"amountVnd": 645000`) || !strings.Contains(detail, "FT123") {
		t.Fatalf("audit detail %s", detail)
	}
	// Admin list (admin can read; learner cannot); owner cancels; admin cannot cancel.
	r = env.do(http.MethodGet, "/api/admin/seats?q="+env.tag, admin, "")
	env.expect(r, 200, "admin seats")
	if !strings.Contains(r.body, `"source":"founding"`) || !strings.Contains(r.body, `"pools":[`) || !strings.Contains(r.body, `"month":49000`) {
		t.Fatalf("admin list: %s", r.body)
	}
	env.expect(env.do(http.MethodGet, "/api/admin/seats", learner, ""), 403, "learner admin list")
	env.expect(env.do(http.MethodPost, "/api/admin/seats/"+g.ID+"/cancel", admin, `{"reason":"refund"}`), 403, "admin cancel")
	env.expect(env.do(http.MethodPost, "/api/admin/seats/"+g.ID+"/cancel", owner, `{}`), 400, "cancel without reason")
	r = env.do(http.MethodPost, "/api/admin/seats/"+g.ID+"/cancel", owner, `{"reason":"refund"}`)
	env.expect(r, 200, "cancel")
	if !strings.Contains(r.body, `"active":false`) || env.audits("seats.cancel", c.ID, &ownerID) != 1 {
		t.Fatalf("cancel: %s", r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/admin/seats/"+g.ID+"/cancel", owner, `{"reason":"again"}`), 200, "cancel twice")
	if env.audits("seats.cancel", c.ID, &ownerID) != 1 {
		t.Fatal("second cancel audited")
	}
	// Seats under 5 → no Premium from seats (cancel the trial too: founding 6 left → still).
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_seat_grants SET canceled_at = now() WHERE teacher_id = $1`, teacherID); err != nil {
		t.Fatal(err)
	}
	if st, _, _ := he.ent.State(context.Background(), teacherID); st.Code != service.PlanFree {
		t.Fatalf("teacher plan without seats: %s", st.Code)
	}
	// A demoted teacher's class gets no seats.
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+teacherID.String()+"/role", owner, `{"role":"learner"}`), 200, "demote")
	if r := env.do(http.MethodPost, path, owner, `{"source":"grant","seats":2,"months":1,"reason":"x"}`); r.code != 409 || r.errCode() != "seat_not_teacher" {
		t.Fatalf("demoted teacher: %d %s", r.code, r.body)
	}
}
