package handler

// CLS-002 round-2 review fixes: the teacher's try count starts at 0 after a re-join while the
// cap still counts every try (the cap rows name nobody and carry no time); an auto-closed
// assignment the clean-up has not closed yet is not reopened by a due-date change; usage
// events never name an assignment the learner left or that is gone; hasAnswers counts every
// member (also consent-pending ones).

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/service"
)

// TestDBHomeworkTriesAfterRejoin: reviewer case R1. 2 tries on item 0 and 1 on item 1, leave,
// re-join, answer item 1 once: the teacher sees tries 1 (not 2); the cap still refuses item 0
// and a third try on item 1; the kept cap rows hold no user id and no time.
func TestDBHomeworkTriesAfterRejoin(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	ctx := context.Background()
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	lID, l := env.user("l", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Rejoin")
	env.expect(env.join(l, *c.JoinCode), 200, "join")
	p1 := env.questionSet("part1", 3)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	aid := uuid.MustParse(a.Assignment.ID)
	for _, pos := range []int{0, 0, 1} {
		env.expect(env.answer(l, a.Assignment.ID, pos, "part1"), 201, "answer before leave")
	}
	he.waitGraded()
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); d.Members[0].Tries != 3 {
		t.Fatalf("before leave: tries %d", d.Members[0].Tries)
	}
	env.expect(env.do(http.MethodPost, "/api/classes/"+c.ID+"/leave", l, ""), 204, "leave")

	// The kept rows: no user id column, no timestamp column, nothing that equals the user id;
	// the key is the HMAC of user + assignment and the counts are still there (2 + 1).
	var cols string
	_ = env.pool.QueryRow(ctx, `SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_name = 'class_assignment_tries'`).Scan(&cols)
	if cols != "assignment_id,position,user_key,tries" {
		t.Fatalf("class_assignment_tries columns: %s", cols)
	}
	var leak int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM class_assignment_tries t WHERE t::text LIKE '%' || $1 || '%' OR position(decode(replace($1, '-', ''), 'hex') IN t.user_key) > 0`, lID.String()).Scan(&leak)
	if leak != 0 {
		t.Fatalf("%d cap rows contain the user id", leak)
	}
	rows, err := env.pool.Query(ctx, `SELECT position, user_key, tries FROM class_assignment_tries WHERE assignment_id = $1 ORDER BY position`, aid)
	if err != nil {
		t.Fatal(err)
	}
	kept := map[int]int{}
	for rows.Next() {
		var pos, n int
		var key []byte
		if err := rows.Scan(&pos, &key, &n); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(key, he.hw.TryKey(lID, aid)) {
			t.Fatalf("cap row of item %d has another key", pos)
		}
		kept[pos] = n
	}
	rows.Close()
	if len(kept) != 2 || kept[0] != 2 || kept[1] != 1 {
		t.Fatalf("kept cap rows: %v", kept)
	}
	if bytes.Equal(he.hw.TryKey(lID, aid), he.hw.TryKey(lID, uuid.New())) {
		t.Fatal("the key does not depend on the assignment")
	}

	// Re-join and one answer: the teacher sees 1 try; the cap counts both sides of the leave.
	env.expect(env.join(l, *c.JoinCode), 200, "re-join")
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); d.Members[0].Tries != 0 || len(d.Members[0].Results) != 0 {
		t.Fatalf("after re-join, before any answer: %+v", d.Members[0])
	}
	env.expect(env.answer(l, a.Assignment.ID, 1, "part1"), 201, "item 1 after re-join")
	he.waitGraded()
	d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID)
	if m := d.Members[0]; m.Tries != 1 || m.Done != 1 || len(m.Results) != 1 || m.Results[0].Position != 1 || m.Results[0].Tries != 1 {
		t.Fatalf("teacher after re-join + 1 answer: %+v (want tries 1)", m)
	}
	if r := env.answer(l, a.Assignment.ID, 0, "part1"); r.code != 409 || r.errCode() != "assignment_no_tries" {
		t.Fatalf("item 0 (2 tries before the leave): %d %s", r.code, r.body)
	}
	if r := env.answer(l, a.Assignment.ID, 1, "part1"); r.code != 409 || r.errCode() != "assignment_no_tries" {
		t.Fatalf("item 1 (1 try before + 1 after): %d %s", r.code, r.body)
	}
	if env.triesOf(lID) != 4 {
		t.Fatalf("cap total %d, want 4", env.triesOf(lID))
	}
	// The refused claims changed nothing the teacher sees.
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); d.Members[0].Tries != 1 {
		t.Fatalf("refused claims moved the teacher's count: %d", d.Members[0].Tries)
	}

	// A refunded try (Azure failed) on a fresh item: its cap row goes back to 0 and is deleted,
	// and no empty result row is left.
	he.scoreFail.Store(true)
	if r := env.answer(l, a.Assignment.ID, 2, "part1"); r.code < 500 {
		t.Fatalf("refunded answer: %d %s", r.code, r.body)
	}
	he.scoreFail.Store(false)
	var capRows, resRows int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM class_assignment_tries WHERE assignment_id = $1 AND position = 2`, aid).Scan(&capRows)
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM class_assignment_results WHERE assignment_id = $1 AND position = 2`, aid).Scan(&resRows)
	if capRows != 0 || resRows != 0 {
		t.Fatalf("refunded try left cap rows %d result rows %d", capRows, resRows)
	}
}

// TestDBHomeworkUnsweptAutoCloseUpdate: reviewer case R2. Due 31 days ago, closed_at still
// NULL (the clean-up has not run): the teacher sees it closed, a due-only PATCH keeps it
// closed (and stores closed_at), and reopening goes through the reopen checks.
func TestDBHomeworkUnsweptAutoCloseUpdate(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	ctx := context.Background()
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Unswept")
	p1 := env.questionSet("part1", 2)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	path := "/api/teacher/classes/" + c.ID + "/assignments/" + a.Assignment.ID
	unsweep := func() {
		t.Helper()
		if _, err := env.pool.Exec(ctx, `UPDATE class_assignments SET closed_at = NULL, due_at = now() - interval '31 days' WHERE id = $1`, a.Assignment.ID); err != nil {
			t.Fatal(err)
		}
	}
	audits := func(action string) (n int) {
		_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE action = $1 AND target_id = $2`, action, a.Assignment.ID).Scan(&n)
		return
	}
	due := `"` + time.Now().Add(5*24*time.Hour).UTC().Format(time.RFC3339) + `"`
	unsweep()
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); !d.Assignment.Closed {
		t.Fatal("unswept auto-closed assignment shows open")
	}
	// Due-only PATCH: stays closed, closed_at stored, no reopen audit.
	r := env.do(http.MethodPatch, path, teacher, `{"dueAt":`+due+`}`)
	env.expect(r, 200, "due-only patch")
	var got assignmentResp
	_ = json.Unmarshal([]byte(r.body), &got)
	var closedAt *time.Time
	_ = env.pool.QueryRow(ctx, `SELECT closed_at FROM class_assignments WHERE id = $1`, a.Assignment.ID).Scan(&closedAt)
	if !got.Assignment.Closed || closedAt == nil || audits(service.AuditAssignmentReopen) != 0 {
		t.Fatalf("due-only patch reopened it: closed %v closed_at %v reopen audits %d", got.Assignment.Closed, closedAt, audits(service.AuditAssignmentReopen))
	}
	// A title-only PATCH also stores the close (and changes nothing else).
	unsweep()
	env.expect(env.do(http.MethodPatch, path, teacher, `{"title":"Week 9"}`), 200, "title patch")
	_ = env.pool.QueryRow(ctx, `SELECT closed_at FROM class_assignments WHERE id = $1`, a.Assignment.ID).Scan(&closedAt)
	if closedAt == nil {
		t.Fatal("title patch on an unswept auto-closed assignment left closed_at NULL")
	}
	// Archived class: the reopen is refused (also with a new due date).
	unsweep()
	env.expect(env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"archived":true}`), 200, "archive")
	if r := env.do(http.MethodPatch, path, teacher, `{"closed":false,"dueAt":`+due+`}`); r.code != 409 || r.errCode() != "assignment_class_archived" {
		t.Fatalf("reopen in an archived class: %d %s", r.code, r.body)
	}
	env.expect(env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"archived":false}`), 200, "unarchive")
	// Open limit: AssignmentMaxOpen other open assignments → refused.
	unsweep()
	if _, err := env.pool.Exec(ctx, `INSERT INTO class_assignments (class_id, created_by, kind, title, note, due_at)
		SELECT $1, $2, 'word_list', 'filler', '', now() + interval '3 days' FROM generate_series(1, $3)`, c.ID, teacherID, service.AssignmentMaxOpen); err != nil {
		t.Fatal(err)
	}
	if r := env.do(http.MethodPatch, path, teacher, `{"closed":false,"dueAt":`+due+`}`); r.code != 409 || r.errCode() != "assignment_too_many" {
		t.Fatalf("reopen over the open limit: %d %s", r.code, r.body)
	}
	if _, err := env.pool.Exec(ctx, `DELETE FROM class_assignments WHERE class_id = $1 AND title = 'filler' AND id IN (SELECT id FROM class_assignments WHERE class_id = $1 AND title = 'filler' LIMIT 1)`, c.ID); err != nil {
		t.Fatal(err)
	}
	// AssignmentMaxOpen - 1 others: this one may reopen (it does not count itself).
	env.expect(env.do(http.MethodPatch, path, teacher, `{"closed":false,"dueAt":`+due+`}`), 200, "reopen")
	if audits(service.AuditAssignmentReopen) != 1 {
		t.Fatalf("reopen audits %d", audits(service.AuditAssignmentReopen))
	}
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); d.Assignment.Closed {
		t.Fatal("reopened assignment shows closed")
	}
}

// TestDBHomeworkUsageLinks: a usage event of a learner who left mid-answer (or of a deleted
// assignment) names no assignment; the daily sweep unlinks events of assignments that are gone.
func TestDBHomeworkUsageLinks(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	ctx := context.Background()
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	lID, l := env.user("l", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Usage")
	env.expect(env.join(l, *c.JoinCode), 200, "join")
	p1 := env.questionSet("part1", 2)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	aid := uuid.MustParse(a.Assignment.ID)
	tk, err := he.hw.Claim(ctx, lID, aid, 0, "part1")
	if err != nil {
		t.Fatal(err)
	}
	linked := func() (n int) {
		_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM usage_events WHERE user_id = $1 AND assignment_id IS NOT NULL`, lID).Scan(&n)
		return
	}
	he.hw.RecordUsage(ctx, tk, service.MetricSpeech, service.UsageUnits{}, "")
	if linked() != 1 {
		t.Fatalf("member's usage event not linked: %d", linked())
	}
	// The learner leaves mid-answer: the provider's event lands after the leave.
	env.expect(env.do(http.MethodPost, "/api/classes/"+c.ID+"/leave", l, ""), 204, "leave")
	he.hw.RecordUsage(ctx, tk, service.MetricSpeech, service.UsageUnits{}, "")
	he.hw.RecordUsage(ctx, tk, service.MetricGrading, service.UsageUnits{}, service.GradedByPool)
	var all int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM usage_events WHERE user_id = $1`, lID).Scan(&all)
	if linked() != 0 || all != 3 {
		t.Fatalf("after leave: linked %d rows %d (want 0 linked, 3 cost rows)", linked(), all)
	}
	// RecordAttempt for the left learner reports not found (the handler answers 404).
	if err := he.hw.RecordWord(ctx, tk, 80, service.GradedByOwn); err != service.ErrAssignmentNotFound {
		t.Fatalf("record after leave: %v", err)
	}
	// An event naming an assignment that no longer exists (old-pod class delete): swept.
	gone := uuid.New()
	if _, err := env.pool.Exec(ctx, `INSERT INTO usage_events (user_id, metric, provider, unit, units, assignment_id) VALUES ($1, 'speech_scoring', 'azure_speech', 'seconds', 3, $2)`, lID, gone); err != nil {
		t.Fatal(err)
	}
	he.hw.Cleanup(ctx)
	var n int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM usage_events WHERE assignment_id = $1`, gone).Scan(&n)
	if n != 0 {
		t.Fatal("the sweep kept a link to a deleted assignment")
	}
}

// TestDBHomeworkHasAnswers: reviewer case R4. Only a learner on the older consent text
// answered: the teacher sees no result (status consent) but hasAnswers is true, matching the
// 409 of DELETE; a fresh assignment has hasAnswers false and can be deleted.
func TestDBHomeworkHasAnswers(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	ctx := context.Background()
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	lID, l := env.user("l", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Answered")
	env.expect(env.join(l, *c.JoinCode), 200, "join")
	p1 := env.questionSet("part1", 2)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); d.HasAnswers {
		t.Fatal("fresh assignment has answers")
	}
	env.expect(env.answer(l, a.Assignment.ID, 0, "part1"), 201, "answer")
	he.waitGraded()
	if _, err := env.pool.Exec(ctx, `UPDATE class_members SET consent_version = '2026-11-class-v2' WHERE user_id = $1`, lID); err != nil {
		t.Fatal(err)
	}
	r := env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+"/assignments/"+a.Assignment.ID, teacher, "")
	var d assignmentResp
	_ = json.Unmarshal([]byte(r.body), &d)
	if !d.HasAnswers || len(d.Members) != 1 || d.Members[0].Status != "consent" || d.Members[0].Done != 0 {
		t.Fatalf("consent-pending answer: %s", r.body)
	}
	if !strings.Contains(r.body, `"hasAnswers":true`) || strings.Contains(r.body, `"results":[{`) {
		t.Fatalf("detail shows more than a yes/no: %s", r.body)
	}
	if r := env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID+"/assignments/"+a.Assignment.ID, teacher, ""); r.code != 409 || r.errCode() != "assignment_has_results" {
		t.Fatalf("delete: %d %s", r.code, r.body)
	}
	b := env.newAssignment(teacher, c.ID, `{"kind":"word_list","words":["study","environment","protect","pollution","energy"]}`)
	if d := env.teacherAssignment(teacher, c.ID, b.Assignment.ID); d.HasAnswers {
		t.Fatal("fresh word list has answers")
	}
	env.expect(env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID+"/assignments/"+b.Assignment.ID, teacher, ""), 204, "delete fresh")
}
