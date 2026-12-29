package handler

// CLS-002 round-1 review fixes: requests refused before the provider call cost nothing (pool,
// own plan, tries), a billed 422 keeps the unit and the try consistently, usage events match
// the pool counter, the class pool as the cause of a locked answer, leave / remove / retention /
// orphan sweep over every homework table, try counts across a re-join, auto-close, reopen
// rules, class delete with paid seats, assignment title errors and the seat Premium end date.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/service"
)

// rawAnswer posts a hand-made homework form: fields, an optional audio body (nil = no audio
// part) and an optional query string.
func (env *adminEnv) rawAnswer(token, path, query string, fields map[string]string, audio []byte) apiResp {
	env.t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	if audio != nil {
		fw, _ := w.CreateFormFile("audio", "a.wav")
		_, _ = fw.Write(audio)
	}
	for k, v := range fields {
		_ = w.WriteField(k, v)
	}
	_ = w.Close()
	if query != "" {
		path += "?" + query
	}
	req := httptest.NewRequest(http.MethodPost, path, &buf)
	req.Header.Set(echo.HeaderContentType, w.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	env.e.ServeHTTP(rec, req)
	return apiResp{code: rec.Code, body: rec.Body.String()}
}

// hwLedger is every counter a homework answer can move for one learner and class.
type hwLedger struct {
	poolGrading, poolSpeech     int
	ownGrading, ownSpeech       int
	results, tries, links       int
	poolEvents, speechPoolEvent int
}

func (env *adminEnv) ledger(classID string, userID uuid.UUID) hwLedger {
	env.t.Helper()
	ctx := context.Background()
	l := hwLedger{
		poolGrading: env.usedPool(classID, "class_grading"), poolSpeech: env.usedPool(classID, "class_speech"),
		ownGrading: env.used(userID, "ielts_grading"), ownSpeech: env.used(userID, "speech_scoring"),
	}
	q := func(sql string, dst *int) {
		if err := env.pool.QueryRow(ctx, sql, userID).Scan(dst); err != nil {
			env.t.Fatalf("%s: %v", sql, err)
		}
	}
	q(`SELECT count(*) FROM class_assignment_results WHERE user_id = $1`, &l.results)
	l.tries = env.triesOf(userID)
	q(`SELECT count(*) FROM class_assignment_attempts WHERE user_id = $1`, &l.links)
	q(`SELECT count(*) FROM usage_events WHERE user_id = $1 AND covered_by = 'class_pool'`, &l.poolEvents)
	q(`SELECT count(*) FROM usage_events WHERE user_id = $1 AND covered_by = 'class_pool' AND metric = 'speech_scoring'`, &l.speechPoolEvent)
	return l
}

// triesOf sums the cap counts (class_assignment_tries) of a learner over every assignment:
// the rows carry an HMAC of user + assignment, never the user id.
func (env *adminEnv) triesOf(userID uuid.UUID) int {
	env.t.Helper()
	rows, err := env.pool.Query(context.Background(), `SELECT assignment_id, user_key, tries FROM class_assignment_tries`)
	if err != nil {
		env.t.Fatal(err)
	}
	defer rows.Close()
	sum := 0
	for rows.Next() {
		var aid uuid.UUID
		var key []byte
		var n int
		if err := rows.Scan(&aid, &key, &n); err != nil {
			env.t.Fatal(err)
		}
		if bytes.Equal(key, env.tryKey(userID, aid)) {
			sum += n
		}
	}
	return sum
}

// TestDBHomeworkRefusedRequestsCostNothing: the reviewer's pool drain (15 POSTs without audio
// → +15 pool units, 0 results) and every other request refused before the provider call leave
// the pool, the own plan, the tries and the usage events unchanged; the provider is never
// called. A billed 422 (no speech) keeps the unit AND the try; usage events match the pool.
func TestDBHomeworkRefusedRequestsCostNothing(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	learnerID, learner := env.user("learner", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Drain")
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	env.expect(env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"trial"}`), 201, "trial")
	p1 := env.questionSet("part1", 3)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	w := env.newAssignment(teacher, c.ID, `{"kind":"word_list","words":["study","environment","protect","pollution","energy"]}`)
	audio := []byte("RIFF-homework-audio")
	ielts := func(extra map[string]string) map[string]string {
		f := map[string]string{"taskType": "part1", "assignmentId": a.Assignment.ID, "position": "0"}
		for k, v := range extra {
			f[k] = v
		}
		return f
	}
	before := env.ledger(c.ID, learnerID)
	calls := he.scoreCalls.Load()
	type badReq struct {
		name, path, query string
		fields            map[string]string
		audio             []byte
		status            int
	}
	bad := []badReq{
		{"word, no audio", "/api/pronunciation/word", "", map[string]string{"assignmentId": w.Assignment.ID, "position": "1", "word": "x"}, nil, 400},
		{"empty audio file", "/api/pronunciation/attempts", "", ielts(nil), []byte{}, 400},
		{"audio over 10 MB", "/api/pronunciation/attempts", "", ielts(nil), make([]byte, service.MaxAudioUploadBytes+1), 413},
		{"unknown taskType", "/api/pronunciation/attempts", "", ielts(map[string]string{"taskType": "bogus"}), audio, 400},
		{"shadowing taskType", "/api/pronunciation/attempts", "", ielts(map[string]string{"taskType": "shadowing"}), audio, 400},
		{"item type mismatch", "/api/pronunciation/attempts", "", ielts(map[string]string{"taskType": "part3"}), audio, 400},
		{"word answer on an IELTS item", "/api/pronunciation/word", "", map[string]string{"assignmentId": a.Assignment.ID, "position": "0"}, audio, 400},
		{"bad position", "/api/pronunciation/attempts", "", ielts(map[string]string{"position": "x"}), audio, 400},
		{"position out of range", "/api/pronunciation/attempts", "", ielts(map[string]string{"position": "9"}), audio, 400},
		{"assignmentId in the query string", "/api/pronunciation/attempts", "assignmentId=" + a.Assignment.ID + "&position=0", map[string]string{"taskType": "part1"}, audio, 400},
		{"position in the query string", "/api/pronunciation/attempts", "position=0", ielts(nil), audio, 400},
	}
	// The reviewer's scenario first: 15 homework answers without audio.
	for i := 0; i < 15; i++ {
		bad = append(bad, badReq{fmt.Sprintf("no audio #%d", i+1), "/api/pronunciation/attempts", "", ielts(nil), nil, 400})
	}
	for _, tc := range bad {
		if r := env.rawAnswer(learner, tc.path, tc.query, tc.fields, tc.audio); r.code != tc.status {
			t.Errorf("%s: %d %s", tc.name, r.code, r.body)
		}
	}
	he.waitGraded()
	if after := env.ledger(c.ID, learnerID); after != before {
		t.Fatalf("refused requests moved counters:\nbefore %+v\nafter  %+v", before, after)
	}
	if he.scoreCalls.Load() != calls {
		t.Fatalf("refused requests called the provider %d times", he.scoreCalls.Load()-calls)
	}

	// A homework answer ignores the form's questionSetId (the item's set is used): a bad one
	// is no refusal after billing any more.
	r := env.rawAnswer(learner, "/api/pronunciation/attempts", "", ielts(map[string]string{"questionSetId": "not-a-uuid"}), audio)
	env.expect(r, 201, "homework answer with a junk questionSetId")
	he.waitGraded()
	var setID uuid.UUID
	_ = env.pool.QueryRow(context.Background(), `SELECT p.question_set_id FROM pronunciation_attempts p JOIN class_assignment_attempts l ON l.attempt_id = p.id WHERE l.user_id = $1`, learnerID).Scan(&setID)
	if setID != p1 {
		t.Fatalf("attempt set %s, want the item's %s", setID, p1)
	}
	l1 := env.ledger(c.ID, learnerID)
	if l1.poolSpeech != before.poolSpeech+1 || l1.poolGrading != before.poolGrading+1 || l1.tries != 1 || l1.results != 1 {
		t.Fatalf("valid answer: %+v", l1)
	}

	// 422 no speech: Azure answered and billed → the speech unit AND the try are kept, a
	// usage event is recorded; no grading unit.
	he.noSpeech.Store(true)
	r = env.answer(learner, a.Assignment.ID, 1, "part1")
	if r.code != 422 {
		t.Fatalf("no speech: %d %s", r.code, r.body)
	}
	l2 := env.ledger(c.ID, learnerID)
	if l2.poolSpeech != l1.poolSpeech+1 || l2.poolGrading != l1.poolGrading || l2.tries != l1.tries+1 || l2.speechPoolEvent != l1.speechPoolEvent+1 {
		t.Fatalf("422: before %+v after %+v", l1, l2)
	}
	var tries int
	var lastAt *time.Time
	_ = env.pool.QueryRow(context.Background(), `SELECT tries, last_at FROM class_assignment_results WHERE user_id = $1 AND assignment_id = $2 AND position = 1`, learnerID, a.Assignment.ID).Scan(&tries, &lastAt)
	if tries != 1 || lastAt != nil {
		t.Fatalf("422 result row: tries %d last %v", tries, lastAt)
	}
	// The second 422 uses the last try; the third answer is refused before anything.
	env.expect(env.answer(learner, a.Assignment.ID, 1, "part1"), 422, "no speech again")
	he.noSpeech.Store(false)
	l3 := env.ledger(c.ID, learnerID)
	if r := env.answer(learner, a.Assignment.ID, 1, "part1"); r.code != 409 || r.errCode() != "assignment_no_tries" {
		t.Fatalf("after two 422: %d %s", r.code, r.body)
	}
	if l4 := env.ledger(c.ID, learnerID); l4 != l3 {
		t.Fatalf("a refused third try moved counters: %+v → %+v", l3, l4)
	}
	var det struct {
		Items []struct {
			TriesLeft int `json:"triesLeft"`
		} `json:"items"`
	}
	_ = json.Unmarshal([]byte(env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, learner, "").body), &det)
	if len(det.Items) != 3 || det.Items[1].TriesLeft != 0 || det.Items[2].TriesLeft != 2 {
		t.Fatalf("tries left after two 422: %+v", det.Items)
	}

	// Provider failure (Azure): unit and try back. LLM failure: the grading unit back and the
	// result says grading_failed (what actually paid).
	he.scoreFail.Store(true)
	if r := env.answer(learner, a.Assignment.ID, 2, "part1"); r.code < 500 {
		t.Fatalf("failing scorer: %d", r.code)
	}
	he.scoreFail.Store(false)
	if l5 := env.ledger(c.ID, learnerID); l5 != l3 {
		t.Fatalf("Azure failure moved counters: %+v → %+v", l3, l5)
	}
	he.llmFail.Store(true)
	env.expect(env.answer(learner, a.Assignment.ID, 2, "part1"), 201, "LLM fails")
	he.waitGraded()
	he.llmFail.Store(false)
	l6 := env.ledger(c.ID, learnerID)
	if l6.poolGrading != l3.poolGrading || l6.poolSpeech != l3.poolSpeech+1 {
		t.Fatalf("LLM failure: %+v → %+v", l3, l6)
	}
	var resBy, linkBy string
	_ = env.pool.QueryRow(context.Background(), `SELECT graded_by FROM class_assignment_results WHERE user_id = $1 AND assignment_id = $2 AND position = 2`, learnerID, a.Assignment.ID).Scan(&resBy)
	_ = env.pool.QueryRow(context.Background(), `SELECT l.graded_by FROM class_assignment_attempts l WHERE l.user_id = $1 AND l.assignment_id = $2 AND l.position = 2`, learnerID, a.Assignment.ID).Scan(&linkBy)
	if resBy != service.GradedByGradingFailed || linkBy != service.GradedByGradingFailed {
		t.Fatalf("LLM failure graded_by: result %q link %q", resBy, linkBy)
	}
	if r := env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, learner, ""); !strings.Contains(r.body, `"lockReason":"grading_failed"`) {
		t.Fatalf("learner lock reason: %s", r.body)
	}

	// Usage events match the pool counters exactly (speech + grading).
	var speechEv, gradingEv int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FILTER (WHERE metric = 'speech_scoring'), count(*) FILTER (WHERE metric = 'ielts_grading')
		FROM usage_events WHERE covered_by = 'class_pool' AND assignment_id IN (SELECT id FROM class_assignments WHERE class_id = $1)`, c.ID).Scan(&speechEv, &gradingEv)
	if speechEv != env.usedPool(c.ID, "class_speech") || gradingEv != env.usedPool(c.ID, "class_grading") {
		t.Fatalf("usage events speech %d grading %d vs pool speech %d grading %d", speechEv, gradingEv, env.usedPool(c.ID, "class_speech"), env.usedPool(c.ID, "class_grading"))
	}
}

// TestDBHomeworkPoolCause: the daily cap of pool speech units, and a seat holder whose class
// pool is empty while the own plan is over: locked_pool / class_pool_empty (no upsell), 429
// with reason class_pool_empty and upgrade false for speech.
func TestDBHomeworkPoolCause(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	learnerID, learner := env.user("learner", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Pool cause")
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	env.expect(env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"grant","seats":1,"months":1,"reason":"x"}`), 201, "1 seat")
	p1 := env.questionSet("part1", 4)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	ctx := context.Background()

	// Daily speech cap reached → the speech unit comes from the own plan.
	if _, err := env.pool.Exec(ctx, `INSERT INTO class_pool_daily (user_id, metric, day, used) VALUES ($1, 'class_speech', (now() AT TIME ZONE 'UTC')::date, $2)`, learnerID, service.PoolDailySpeech); err != nil {
		t.Fatal(err)
	}
	env.expect(env.answer(learner, a.Assignment.ID, 0, "part1"), 201, "over the speech cap")
	he.waitGraded()
	if env.usedPool(c.ID, "class_speech") != 0 || env.used(learnerID, "speech_scoring") != 1 || env.usedPool(c.ID, "class_grading") != 1 {
		t.Fatalf("speech cap: pool speech %d own speech %d pool grading %d", env.usedPool(c.ID, "class_speech"), env.used(learnerID, "speech_scoring"), env.usedPool(c.ID, "class_grading"))
	}
	if _, err := env.pool.Exec(ctx, `UPDATE class_pool_daily SET used = 0 WHERE user_id = $1 AND metric = 'class_speech'`, learnerID); err != nil {
		t.Fatal(err)
	}

	// Grading pool empty and the Free plan's 2 daily gradings used → locked by the class pool.
	if _, err := env.pool.Exec(ctx, `UPDATE class_pool_usage SET used = 40 WHERE class_id = $1 AND metric = 'class_grading'`, c.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `INSERT INTO usage_counters (user_id, metric, period, period_start, used) VALUES ($1, 'ielts_grading', 'day', (now() AT TIME ZONE 'UTC')::date, 2)
		ON CONFLICT (user_id, metric, period, period_start) DO UPDATE SET used = 2`, learnerID); err != nil {
		t.Fatal(err)
	}
	r := env.answer(learner, a.Assignment.ID, 1, "part1")
	env.expect(r, 201, "pool empty, plan over")
	he.waitGraded()
	if !strings.Contains(r.body, `"reason":"class_pool_empty"`) {
		t.Fatalf("locked criteria reason: %s", r.body)
	}
	var by string
	_ = env.pool.QueryRow(ctx, `SELECT graded_by FROM class_assignment_results WHERE user_id = $1 AND position = 1`, learnerID).Scan(&by)
	if by != service.GradedByLockedPool {
		t.Fatalf("graded_by %q", by)
	}
	if r := env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, learner, ""); !strings.Contains(r.body, `"lockReason":"class_pool_empty"`) || !strings.Contains(r.body, `"setTopic":"Hometown `) {
		t.Fatalf("learner item reason: %s", r.body)
	}
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); len(d.Members[0].Results) != 2 || !d.Members[0].Results[1].Locked {
		t.Fatalf("teacher locked view: %+v", d.Members[0].Results)
	}
	// Speech pool empty and the own speech limit used → 429 that names the class pool.
	if _, err := env.pool.Exec(ctx, `UPDATE class_pool_usage SET used = 150 WHERE class_id = $1 AND metric = 'class_speech'`, c.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `INSERT INTO usage_counters (user_id, metric, period, period_start, used) VALUES ($1, 'speech_scoring', 'day', (now() AT TIME ZONE 'UTC')::date, 15)
		ON CONFLICT (user_id, metric, period, period_start) DO UPDATE SET used = 15`, learnerID); err != nil {
		t.Fatal(err)
	}
	r = env.answer(learner, a.Assignment.ID, 2, "part1")
	if r.code != 429 || !strings.Contains(r.body, `"reason":"class_pool_empty"`) || !strings.Contains(r.body, `"upgrade":false`) {
		t.Fatalf("speech 429: %d %s", r.code, r.body)
	}
	var rows int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM class_assignment_results WHERE user_id = $1 AND position = 2`, learnerID).Scan(&rows)
	if rows != 0 {
		t.Fatal("a 429 kept its try")
	}
}

// TestDBHomeworkLeaveRetention: leave / remove delete the results, the attempt links and the
// usage linkage in the same transaction; try counts survive a re-join; retention and the
// orphan sweep clean every homework table; auto-close; reopen rules; class delete with paid
// seats.
func TestDBHomeworkLeaveRetention(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	l1ID, l1 := env.user("l1", "learner")
	l2ID, l2 := env.user("l2", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Retention")
	env.expect(env.join(l1, *c.JoinCode), 200, "l1 join")
	env.expect(env.join(l2, *c.JoinCode), 200, "l2 join")
	env.expect(env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"trial"}`), 201, "trial")
	p1 := env.questionSet("part1", 2)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	w := env.newAssignment(teacher, c.ID, `{"kind":"word_list","words":["study","environment","protect","pollution","energy"]}`)
	ctx := context.Background()
	answerAll := func(tok string) {
		t.Helper()
		env.expect(env.answer(tok, a.Assignment.ID, 0, "part1"), 201, "ielts 0")
		env.expect(env.answer(tok, a.Assignment.ID, 0, "part1"), 201, "ielts 0 again")
		env.expect(env.answer(tok, w.Assignment.ID, 0, "word"), 200, "word 0")
		he.waitGraded()
	}
	answerAll(l1)
	answerAll(l2)
	tables := func(uid uuid.UUID) (results, links, tries, linkedUsage int) {
		_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM class_assignment_results WHERE user_id = $1`, uid).Scan(&results)
		_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM class_assignment_attempts WHERE user_id = $1`, uid).Scan(&links)
		tries = env.triesOf(uid)
		_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM usage_events WHERE user_id = $1 AND assignment_id IS NOT NULL`, uid).Scan(&linkedUsage)
		return
	}
	if r, l, tr, u := tables(l1ID); r != 2 || l != 2 || tr != 3 || u == 0 {
		t.Fatalf("l1 before leave: results %d links %d tries %d usage %d", r, l, tr, u)
	}
	// Leave: results, links and usage linkage go; the try counts stay.
	env.expect(env.do(http.MethodPost, "/api/classes/"+c.ID+"/leave", l1, ""), 204, "l1 leaves")
	if r, l, tr, u := tables(l1ID); r != 0 || l != 0 || tr != 3 || u != 0 {
		t.Fatalf("l1 after leave: results %d links %d tries %d usage %d", r, l, tr, u)
	}
	var usageRows int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM usage_events WHERE user_id = $1`, l1ID).Scan(&usageRows)
	if usageRows == 0 {
		t.Fatal("leave deleted the cost rows (only the assignment link should go)")
	}
	// Remove: the same.
	env.expect(env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID+"/members/"+l2ID.String(), teacher, ""), 204, "remove l2")
	if r, l, tr, u := tables(l2ID); r != 0 || l != 0 || tr != 3 || u != 0 {
		t.Fatalf("l2 after remove: results %d links %d tries %d usage %d", r, l, tr, u)
	}
	// Re-join: the tries are not reset (item 0 used both tries).
	env.expect(env.join(l1, *c.JoinCode), 200, "l1 back")
	r := env.do(http.MethodGet, "/api/assignments/"+a.Assignment.ID, l1, "")
	var det struct {
		Items []struct {
			Position  int `json:"position"`
			TriesLeft int `json:"triesLeft"`
		} `json:"items"`
	}
	_ = json.Unmarshal([]byte(r.body), &det)
	if len(det.Items) != 2 || det.Items[0].TriesLeft != 0 || det.Items[1].TriesLeft != 2 {
		t.Fatalf("tries after re-join: %s", r.body)
	}
	if r := env.answer(l1, a.Assignment.ID, 0, "part1"); r.code != 409 || r.errCode() != "assignment_no_tries" {
		t.Fatalf("re-join reset the tries: %d %s", r.code, r.body)
	}
	env.expect(env.answer(l1, a.Assignment.ID, 1, "part1"), 201, "l1 item 1 after re-join")
	he.waitGraded()
	if d := env.teacherAssignment(teacher, c.ID, a.Assignment.ID); len(d.Members) != 1 || d.Members[0].Done != 1 {
		t.Fatalf("teacher view after re-join: %+v", d.Members)
	}

	// A leave served by an old pod (membership ended, results left behind): a re-join starts
	// with no leftover results.
	oldPodLeave := func() {
		t.Helper()
		if _, err := env.pool.Exec(ctx, `UPDATE class_members SET left_at = now(), left_reason = 'left' WHERE class_id = $1 AND user_id = $2 AND left_at IS NULL`, c.ID, l1ID); err != nil {
			t.Fatal(err)
		}
		if res, l, _, _ := tables(l1ID); res == 0 || l == 0 {
			t.Fatalf("setup: no leftover rows (results %d links %d)", res, l)
		}
	}
	oldPodLeave()
	env.expect(env.join(l1, *c.JoinCode), 200, "l1 re-joins after an old-pod leave")
	if res, l, _, u := tables(l1ID); res != 0 || l != 0 || u != 0 {
		t.Fatalf("re-join kept leftovers: results %d links %d usage %d", res, l, u)
	}
	// ... and the daily orphan sweep removes them when nobody re-joins.
	env.expect(env.answer(l1, a.Assignment.ID, 1, "part1"), 201, "l1 item 1, last try")
	he.waitGraded()
	oldPodLeave()
	he.hw.Cleanup(ctx)
	if res, l, _, u := tables(l1ID); res != 0 || l != 0 || u != 0 {
		t.Fatalf("orphan sweep left results %d links %d usage %d", res, l, u)
	}
	env.expect(env.join(l1, *c.JoinCode), 200, "l1 back again")

	// Auto-close: 31 days past the due date → answers refused, the learner sees it closed
	// (tries 0), the clean-up writes closed_at; reopening needs a new due date.
	if _, err := env.pool.Exec(ctx, `UPDATE class_assignments SET due_at = now() - interval '31 days' WHERE id = $1`, w.Assignment.ID); err != nil {
		t.Fatal(err)
	}
	if r := env.answer(l1, w.Assignment.ID, 2, "word"); r.code != 409 || r.errCode() != "assignment_closed" {
		t.Fatalf("auto-closed answer: %d %s", r.code, r.body)
	}
	if r := env.do(http.MethodGet, "/api/assignments/"+w.Assignment.ID, l1, ""); !strings.Contains(r.body, `"closed":true`) || strings.Contains(r.body, `"triesLeft":2`) || strings.Contains(r.body, `"triesLeft":1`) {
		t.Fatalf("auto-closed learner view: %s", r.body)
	}
	he.hw.Cleanup(ctx)
	var closedAt *time.Time
	_ = env.pool.QueryRow(ctx, `SELECT closed_at FROM class_assignments WHERE id = $1`, w.Assignment.ID).Scan(&closedAt)
	if closedAt == nil {
		t.Fatal("clean-up did not close the assignment")
	}
	wPath := "/api/teacher/classes/" + c.ID + "/assignments/" + w.Assignment.ID
	if r := env.do(http.MethodPatch, wPath, teacher, `{"closed":false}`); r.code != 409 || r.errCode() != "assignment_reopen_due" {
		t.Fatalf("reopen with an old due date: %d %s", r.code, r.body)
	}
	due := time.Now().Add(72 * time.Hour).UTC().Format(time.RFC3339)
	env.expect(env.do(http.MethodPatch, wPath, teacher, `{"closed":false,"dueAt":"`+due+`"}`), 200, "reopen with a new due date")
	// Reopen in an archived class: refused.
	env.expect(env.do(http.MethodPatch, wPath, teacher, `{"closed":true}`), 200, "close")
	env.expect(env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"archived":true}`), 200, "archive")
	if r := env.do(http.MethodPatch, wPath, teacher, `{"closed":false}`); r.code != 409 || r.errCode() != "assignment_class_archived" {
		t.Fatalf("reopen in an archived class: %d %s", r.code, r.body)
	}
	env.expect(env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"archived":false}`), 200, "unarchive")

	// Retention: closed, due 181 days ago → results, links, tries and usage linkage go.
	env.expect(env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID+"/assignments/"+a.Assignment.ID, teacher, `{"closed":true}`), 200, "close a")
	if _, err := env.pool.Exec(ctx, `UPDATE class_assignments SET due_at = now() - interval '181 days' WHERE class_id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	he.hw.Cleanup(ctx)
	for _, tbl := range []string{"class_assignment_results", "class_assignment_attempts", "class_assignment_tries"} {
		var n int
		_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM `+tbl+` WHERE assignment_id IN (SELECT id FROM class_assignments WHERE class_id = $1)`, c.ID).Scan(&n)
		if n != 0 {
			t.Errorf("retention left %d rows in %s", n, tbl)
		}
	}
	var linked int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM usage_events WHERE assignment_id IN (SELECT id FROM class_assignments WHERE class_id = $1)`, c.ID).Scan(&linked)
	if linked != 0 {
		t.Fatalf("retention left %d linked usage events", linked)
	}

	// Class delete with active paid seats: 409 with a clear message; after the cancel: 204.
	r = env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"manual_payment","seats":5,"months":1,"amountVnd":245000,"paymentRef":"FT-DEL"}`)
	env.expect(r, 201, "paid seats")
	var g struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal([]byte(r.body), &g)
	if r := env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID, teacher, ""); r.code != 409 || r.errCode() != "class_has_paid_seats" {
		t.Fatalf("delete with paid seats: %d %s", r.code, r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/admin/seats/"+g.ID+"/cancel", owner, `{"reason":"moved"}`), 200, "cancel")
	env.expect(env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID, teacher, ""), 204, "delete after cancel")
}

// TestDBHomeworkTitleErrors: assignment titles have their own error codes.
func TestDBHomeworkTitleErrors(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Titles")
	p1 := env.questionSet("part1", 1)
	path := "/api/teacher/classes/" + c.ID + "/assignments"
	for title, code := range map[string]string{
		strings.Repeat("a", 81): "assignment_title_invalid",
		"Bài\u202e tập":         "assignment_title_hidden",
		"...":                   "assignment_title_blank",
	} {
		b, _ := json.Marshal(map[string]string{"kind": "ielts_part1", "questionSetId": p1.String(), "title": title})
		if r := env.do(http.MethodPost, path, teacher, string(b)); r.code != 400 || r.errCode() != code {
			t.Errorf("create %q: %d %s", title, r.code, r.body)
		}
	}
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`","title":"`+strings.Repeat("b", 80)+`"}`)
	if r := env.do(http.MethodPatch, path+"/"+a.Assignment.ID, teacher, `{"title":"   "}`); r.code != 400 || r.errCode() != "assignment_title_invalid" {
		t.Fatalf("patch blank title: %d %s", r.code, r.body)
	}
}

// TestDBHomeworkSeatPremiumEnd: 5 seats ending in 3 days + 1 seat for 12 months → Premium ends
// in 3 days (the total drops below 5 then), not in 12 months.
func TestDBHomeworkSeatPremiumEnd(t *testing.T) {
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	env.makeTeacher(owner, teacherID)
	c := env.newClass(teacher, "Premium end")
	r := env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"grant","seats":5,"months":1,"reason":"short"}`)
	env.expect(r, 201, "5 seats")
	var g struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal([]byte(r.body), &g)
	short := time.Now().Add(72 * time.Hour)
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_seat_grants SET ends_at = $2 WHERE id = $1`, g.ID, short); err != nil {
		t.Fatal(err)
	}
	env.expect(env.do(http.MethodPost, "/api/admin/classes/"+c.ID+"/seats", owner, `{"source":"grant","seats":1,"months":12,"reason":"long"}`), 201, "1 seat 12 months")
	st, _, err := he.ent.State(context.Background(), teacherID)
	if err != nil || st.Code != service.PlanPremium || st.EndsAt == nil {
		t.Fatalf("state: %+v %v", st, err)
	}
	if d := st.EndsAt.Sub(short); d < -time.Second || d > time.Second {
		t.Fatalf("Premium ends %s, want %s (when the seats drop below %d)", st.EndsAt, short, service.SeatPremiumMin)
	}
	// The entitlements answer carries the same end date.
	if r := env.do(http.MethodGet, "/api/me/entitlements", teacher, ""); !strings.Contains(r.body, short.UTC().Format("2006-01-02")) {
		t.Fatalf("entitlements: %s", r.body)
	}
}
