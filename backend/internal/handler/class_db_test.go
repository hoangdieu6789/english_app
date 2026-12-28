package handler

// SUB-001 P4 tests against a real Postgres with all migrations (skipped without
// TEST_DATABASE_URL, a failure with CI_REQUIRE_DB=1): teachers, classes, join codes and the
// summary-only class progress, on the real router with the real permission middleware.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/service"
)

type classJSONResp struct {
	ID                string     `json:"id"`
	Name              string     `json:"name"`
	JoinCode          *string    `json:"joinCode"`
	JoinLink          *string    `json:"joinLink"`
	JoinCodeExpiresAt *time.Time `json:"joinCodeExpiresAt"`
	Archived          bool       `json:"archived"`
	MemberCount       int        `json:"memberCount"`
}

func decode[T any](t *testing.T, r apiResp) T {
	t.Helper()
	var v T
	if err := json.Unmarshal([]byte(r.body), &v); err != nil {
		t.Fatalf("decode %s: %v", r.body, err)
	}
	return v
}

// doIP is do from a given client IP (RemoteAddr: the app's RealIP ignores forwarding headers
// unless a trusted-proxy extractor is set).
func (env *adminEnv) doIP(method, path, token, body, ip string) apiResp {
	env.t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.RemoteAddr = ip + ":40000"
	rec := httptest.NewRecorder()
	env.e.ServeHTTP(rec, req)
	return apiResp{code: rec.Code, body: rec.Body.String()}
}

func (env *adminEnv) newClass(token, name string) classJSONResp {
	env.t.Helper()
	r := env.do(http.MethodPost, "/api/teacher/classes", token, `{"name":"`+name+`"}`)
	env.expect(r, http.StatusCreated, "create class "+name)
	return decode[classJSONResp](env.t, r)
}

func (env *adminEnv) join(token, code string) apiResp {
	env.t.Helper()
	return env.doIP(http.MethodPost, "/api/classes/join", token, `{"code":"`+code+`","consent":true,"consentVersion":"`+service.ClassConsentVersion+`"}`, randomIP())
}

func randomIP() string {
	b := uuid.New()
	return fmt.Sprintf("10.%d.%d.%d", b[0], b[1], b[2])
}

// classAttempt inserts a scored answer for user at t (band > 0 = an IELTS answer with a v2 band).
func (env *adminEnv) classAttempt(user uuid.UUID, at time.Time, score float32, band float32) {
	env.t.Helper()
	task, version := "shadowing", ""
	var rubricScore *float32
	if band > 0 {
		task, version, rubricScore = "part1", "2.1", &band
	}
	if _, err := env.pool.Exec(context.Background(), `
		INSERT INTO pronunciation_attempts (user_id, audio_url, reference_text, recognized_text, overall_score, fluency_score,
		  word_scores, phoneme_scores, created_at, task_type, rubric_version, rubric_score)
		VALUES ($1, '/uploads/secret-audio.wav', 'secret reference', 'secret transcript', $2, $2, '[]', '[]', $3, $4, NULLIF($5, ''), $6)`,
		user, score, at, task, version, rubricScore); err != nil {
		env.t.Fatal(err)
	}
}

// TestDBClassTeacherFlow: the owner marks a teacher (audited); the teacher creates, renames,
// rotates/disables the code, archives, reopens and deletes a class; every change is audited.
func TestDBClassTeacherFlow(t *testing.T) {
	env := newAdminEnv(t)
	ownerID, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	_, learner := env.user("learner", "learner")

	// A learner has no teacher API; the owner makes the account a teacher.
	env.expect(env.do(http.MethodGet, "/api/teacher/classes", teacher, ""), 403, "learner lists classes")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+teacherID.String()+"/role", owner, `{"role":"teacher"}`), 200, "owner makes a teacher")
	if env.audits("user.role.set", teacherID.String(), &ownerID) != 1 {
		t.Fatal("no audit row for role -> teacher")
	}
	// The access token keeps working (no role in the JWT); the role is read per request.
	r := env.do(http.MethodGet, "/api/teacher/classes", teacher, "")
	env.expect(r, 200, "teacher lists classes")
	if !strings.Contains(r.body, `"classes":[]`) {
		t.Fatalf("list: %s", r.body)
	}

	env.expect(env.do(http.MethodPost, "/api/teacher/classes", teacher, `{"name":"   "}`), 400, "empty name")
	env.expect(env.do(http.MethodPost, "/api/teacher/classes", teacher, `{"name":"`+strings.Repeat("x", 81)+`"}`), 400, "long name")
	// Control and format characters are refused (NUL used to give a 500; bidi overrides and
	// zero-width marks could fake the name a learner reads before joining).
	for _, bad := range []string{`A\u0000B`, `Lop \u202eA`, `Lop\u200bA`, `\u2066Lop\u2069`, `A\u0007`, `\ufeffLop`} {
		r := env.do(http.MethodPost, "/api/teacher/classes", teacher, `{"name":"`+bad+`"}`)
		if r.code != 400 || r.errCode() != "class_name_hidden" {
			t.Fatalf("name %s: %d %s", bad, r.code, r.body)
		}
	}
	c := env.newClass(teacher, "IELTS  7.0   tối thứ 3")
	if c.Name != "IELTS 7.0 tối thứ 3" || c.JoinCode == nil || c.JoinLink == nil || c.JoinCodeExpiresAt == nil {
		t.Fatalf("created: %+v", c)
	}
	if code, ok := service.NormalizeClassCode(*c.JoinCode); !ok || code != *c.JoinCode || *c.JoinLink != "http://app.test/join#"+*c.JoinCode {
		t.Fatalf("code %q link %q", *c.JoinCode, *c.JoinLink)
	}
	if d := time.Until(*c.JoinCodeExpiresAt); d < 13*24*time.Hour || d > 15*24*time.Hour {
		t.Fatalf("code expires in %s", d)
	}
	if env.audits("class.create", c.ID, &teacherID) != 1 {
		t.Fatal("no class.create audit")
	}

	r = env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"name":"Lớp A"}`)
	env.expect(r, 200, "rename")
	if decode[classJSONResp](t, r).Name != "Lớp A" || env.audits("class.update", c.ID, &teacherID) != 1 {
		t.Fatalf("rename: %s", r.body)
	}

	// New code: the old one stops at once.
	old := *c.JoinCode
	r = env.do(http.MethodPost, "/api/teacher/classes/"+c.ID+"/code", teacher, `{"days":3}`)
	env.expect(r, 200, "regenerate")
	c2 := decode[classJSONResp](t, r)
	if c2.JoinCode == nil || *c2.JoinCode == old || time.Until(*c2.JoinCodeExpiresAt) > 3*24*time.Hour {
		t.Fatalf("regenerated: %+v", c2)
	}
	env.expect(env.join(learner, old), 404, "join with the old code")
	for _, days := range []string{"91", "-1", "100000"} {
		r := env.do(http.MethodPost, "/api/teacher/classes/"+c.ID+"/code", teacher, `{"days":`+days+`}`)
		if r.code != 400 || r.errCode() != "class_code_days" {
			t.Fatalf("days %s: %d %s", days, r.code, r.body)
		}
	}
	var auditDetail string
	_ = env.pool.QueryRow(context.Background(), `SELECT detail::text FROM audit_log WHERE action = 'class.code.regenerate' AND target_id = $1`, c.ID).Scan(&auditDetail)
	if auditDetail == "" || strings.Contains(auditDetail, *c2.JoinCode) {
		t.Fatalf("regenerate audit detail %q must exist and not hold the code", auditDetail)
	}

	// Code off: nobody can join.
	r = env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID+"/code", teacher, "")
	env.expect(r, 200, "disable code")
	if decode[classJSONResp](t, r).JoinCode != nil || env.audits("class.code.disable", c.ID, &teacherID) != 1 {
		t.Fatalf("disable: %s", r.body)
	}
	env.expect(env.join(learner, *c2.JoinCode), 404, "join with a disabled code")

	// An expired code is shown as off and does not work.
	r = env.do(http.MethodPost, "/api/teacher/classes/"+c.ID+"/code", teacher, "")
	c3 := decode[classJSONResp](t, r)
	if _, err := env.pool.Exec(context.Background(), `UPDATE classes SET join_code_expires_at = now() - interval '1 second' WHERE id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	env.expect(env.join(learner, *c3.JoinCode), 404, "join with an expired code")
	if decode[classJSONResp](t, env.do(http.MethodGet, "/api/teacher/classes/"+c.ID, teacher, "")).JoinCode != nil {
		t.Fatal("expired code still shown")
	}

	// Archive turns the code off; a new code needs the class reopened.
	env.do(http.MethodPost, "/api/teacher/classes/"+c.ID+"/code", teacher, "")
	r = env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"archived":true}`)
	env.expect(r, 200, "archive")
	if a := decode[classJSONResp](t, r); !a.Archived || a.JoinCode != nil {
		t.Fatalf("archived: %+v", a)
	}
	env.expect(env.do(http.MethodPost, "/api/teacher/classes/"+c.ID+"/code", teacher, ""), 409, "code on an archived class")
	env.expect(env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"archived":false}`), 200, "reopen")
	if env.audits("class.archive", c.ID, &teacherID) != 1 || env.audits("class.unarchive", c.ID, &teacherID) != 1 {
		t.Fatal("archive/unarchive not audited")
	}

	env.expect(env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID, teacher, ""), 204, "delete")
	env.expect(env.do(http.MethodGet, "/api/teacher/classes/"+c.ID, teacher, ""), 404, "deleted class")
	if env.audits("class.delete", c.ID, &teacherID) != 1 {
		t.Fatal("no class.delete audit")
	}

	// The open-class cap.
	for i := 0; i < service.ClassMaxActivePerTeacher; i++ {
		if _, err := env.pool.Exec(context.Background(), `INSERT INTO classes (teacher_id, name) VALUES ($1, $2)`, teacherID, fmt.Sprintf("c%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	r = env.do(http.MethodPost, "/api/teacher/classes", teacher, `{"name":"one more"}`)
	env.expect(r, 409, "over the class cap")
	if r.errCode() != "class_too_many" {
		t.Fatalf("cap: %s", r.body)
	}
}

// TestDBClassIDOR: teacher B, learners, admins and demoted/disabled teachers cannot reach
// teacher A's class; a teacher sees only current members.
func TestDBClassIDOR(t *testing.T) {
	env := newAdminEnv(t)
	aID, teacherA := env.user("teacher-a", "teacher")
	bID, teacherB := env.user("teacher-b", "teacher")
	learnerID, learner := env.user("learner", "learner")
	strangerID, stranger := env.user("stranger", "learner")
	_, admin := env.user("admin", "admin")
	_, owner := env.user("owner", "owner")

	ca := env.newClass(teacherA, "A class")
	cb := env.newClass(teacherB, "B class")
	env.expect(env.join(learner, *ca.JoinCode), 200, "learner joins A")

	// Teacher B on every teacher route of A's class: 404 (same as a class that does not exist).
	base := "/api/teacher/classes/" + ca.ID
	for _, rq := range []struct{ method, path, body string }{
		{http.MethodGet, base, ""},
		{http.MethodPatch, base, `{"name":"pwned"}`},
		{http.MethodPatch, base, `{"archived":true}`},
		{http.MethodDelete, base, ""},
		{http.MethodPost, base + "/code", ""},
		{http.MethodDelete, base + "/code", ""},
		{http.MethodGet, base + "/members", ""},
		{http.MethodGet, base + "/progress", ""},
		{http.MethodDelete, base + "/members/" + learnerID.String(), ""},
	} {
		r := env.do(rq.method, rq.path, teacherB, rq.body)
		if r.code != 404 || strings.Contains(r.body, "learner@") || strings.Contains(r.body, "A class") {
			t.Errorf("teacher B %s %s: %d %s", rq.method, rq.path, r.code, r.body)
		}
	}
	// Nothing changed for A.
	got := decode[classJSONResp](t, env.do(http.MethodGet, base, teacherA, ""))
	if got.Name != "A class" || got.Archived || got.JoinCode == nil || *got.JoinCode != *ca.JoinCode || got.MemberCount != 1 {
		t.Fatalf("A's class changed: %+v", got)
	}
	// B's list holds only B's class.
	list := env.do(http.MethodGet, "/api/teacher/classes", teacherB, "")
	if strings.Contains(list.body, ca.ID) || !strings.Contains(list.body, cb.ID) {
		t.Fatalf("B's list: %s", list.body)
	}
	// Bad ids.
	env.expect(env.do(http.MethodGet, "/api/teacher/classes/not-a-uuid", teacherA, ""), 400, "bad class id")
	env.expect(env.do(http.MethodDelete, base+"/members/not-a-uuid", teacherA, ""), 400, "bad user id")

	// A learner (and an admin, who is not a teacher) gets 403 on every teacher route, even
	// for a class they are a member of; no token: 401.
	for _, tok := range []string{learner, admin} {
		for _, rq := range []struct{ method, path string }{
			{http.MethodGet, "/api/teacher/classes"}, {http.MethodPost, "/api/teacher/classes"},
			{http.MethodGet, base}, {http.MethodGet, base + "/members"}, {http.MethodGet, base + "/progress"},
			{http.MethodPost, base + "/code"}, {http.MethodDelete, base + "/members/" + learnerID.String()},
		} {
			r := env.do(rq.method, rq.path, tok, `{"name":"x"}`)
			if r.code != 403 || r.errCode() != "forbidden" {
				t.Errorf("non-teacher %s %s: %d %s", rq.method, rq.path, r.code, r.body)
			}
		}
	}
	env.expect(env.do(http.MethodGet, base+"/progress", "", ""), 401, "no token")

	// Teacher reading a non-member: not in members/progress; removing them is 404.
	prog := env.do(http.MethodGet, base+"/progress", teacherA, "")
	env.expect(prog, 200, "A progress")
	if strings.Contains(prog.body, strangerID.String()) || !strings.Contains(prog.body, learnerID.String()) {
		t.Fatalf("progress members: %s", prog.body)
	}
	r := env.do(http.MethodDelete, base+"/members/"+strangerID.String(), teacherA, "")
	if r.code != 404 || r.errCode() != "member_not_found" {
		t.Fatalf("remove a non-member: %d %s", r.code, r.body)
	}
	// Teacher B cannot see A's learner through B's own class either.
	if p := env.do(http.MethodGet, "/api/teacher/classes/"+cb.ID+"/progress", teacherB, ""); strings.Contains(p.body, learnerID.String()) {
		t.Fatalf("B sees A's learner: %s", p.body)
	}
	// A learner leaves only their own memberships: a class they are not in is 404.
	env.expect(env.do(http.MethodPost, "/api/classes/"+ca.ID+"/leave", stranger, ""), 404, "stranger leaves A")
	env.expect(env.do(http.MethodPost, "/api/classes/"+cb.ID+"/leave", learner, ""), 404, "learner leaves B (not a member)")
	// A teacher cannot join their own class.
	r = env.join(teacherA, *ca.JoinCode)
	if r.code != 409 || r.errCode() != "class_own" {
		t.Fatalf("own class: %d %s", r.code, r.body)
	}

	// Admin list: admins and the owner see every class, without codes or member data.
	al := env.do(http.MethodGet, "/api/admin/classes?q=class", admin, "")
	env.expect(al, 200, "admin class list")
	if !strings.Contains(al.body, ca.ID) || !strings.Contains(al.body, cb.ID) || strings.Contains(al.body, *ca.JoinCode) ||
		strings.Contains(al.body, "joinCode\"") || strings.Contains(al.body, learnerID.String()) {
		t.Fatalf("admin list: %s", al.body)
	}
	env.expect(env.do(http.MethodGet, "/api/admin/classes", owner, ""), 200, "owner class list")
	env.expect(env.do(http.MethodGet, "/api/admin/classes", learner, ""), 403, "learner admin class list")
	env.expect(env.do(http.MethodGet, "/api/admin/classes", teacherA, ""), 403, "teacher admin class list")

	// A teacher demoted to learner loses the teacher API at once, and their codes stop.
	if _, err := env.pool.Exec(context.Background(), `UPDATE users SET role = 'learner' WHERE id = $1`, aID); err != nil {
		t.Fatal(err)
	}
	env.expect(env.do(http.MethodGet, base+"/progress", teacherA, ""), 403, "demoted teacher progress")
	env.expect(env.join(stranger, *ca.JoinCode), 404, "join a demoted teacher's class")
	// A disabled teacher: 403 account_disabled and codes stop.
	if _, err := env.pool.Exec(context.Background(), `UPDATE users SET disabled_at = now() WHERE id = $1`, bID); err != nil {
		t.Fatal(err)
	}
	if r := env.do(http.MethodGet, "/api/teacher/classes", teacherB, ""); r.code != 403 || r.errCode() != "account_disabled" {
		t.Fatalf("disabled teacher: %d %s", r.code, r.body)
	}
	env.expect(env.join(stranger, *cb.JoinCode), 404, "join a disabled teacher's class")
}

// TestDBClassJoinLeaveAndPrivacy: preview + consent, idempotent join, summary only from the
// join on, left and removed members disappear at once, membership changes are audited.
func TestDBClassJoinLeaveAndPrivacy(t *testing.T) {
	env := newAdminEnv(t)
	teacherID, teacher := env.user("teacher", "teacher")
	learnerID, learner := env.user("learner", "learner")
	l2ID, learner2 := env.user("learner2", "learner")
	c := env.newClass(teacher, "Speaking club")
	code := *c.JoinCode

	// Practice BEFORE joining stays private.
	env.classAttempt(learnerID, time.Now().Add(-48*time.Hour), 90, 0)

	// Preview (code typed in lower case with a dash): who the teacher is and what is shared.
	pv := env.doIP(http.MethodPost, "/api/classes/preview", learner, `{"code":"`+strings.ToLower(code[:4]+"-"+code[4:])+`"}`, randomIP())
	env.expect(pv, 200, "preview")
	p := decode[classPreviewJSON](t, pv)
	if p.Name != "Speaking club" || p.TeacherEmail != env.email("teacher") || p.ConsentVersion != service.ClassConsentVersion ||
		!reflect.DeepEqual(p.Shares, classSharedFields) {
		t.Fatalf("preview: %+v", p)
	}
	// No consent → 400, nothing stored.
	r := env.doIP(http.MethodPost, "/api/classes/join", learner, `{"code":"`+code+`"}`, randomIP())
	if r.code != 400 || r.errCode() != "consent_required" {
		t.Fatalf("join without consent: %d %s", r.code, r.body)
	}
	if r := env.doLang(http.MethodPost, "/api/classes/join", "vi", `{"code":"`+code+`"}`); r.code != 401 {
		t.Fatalf("join without a token: %d", r.code)
	}
	env.expect(env.join(learner, code), 200, "join")
	env.expect(env.join(learner, code), 200, "join again (no-op)")
	if n := env.audits("class.member.join", c.ID, &learnerID); n != 1 {
		t.Fatalf("join audits %d, want 1", n)
	}
	var consent string
	var joinedAt time.Time
	if err := env.pool.QueryRow(context.Background(),
		`SELECT consent_version, joined_at FROM class_members WHERE class_id = $1 AND user_id = $2 AND left_at IS NULL`, c.ID, learnerID).Scan(&consent, &joinedAt); err != nil {
		t.Fatal(err)
	}
	if consent != service.ClassConsentVersion || time.Since(joinedAt) > time.Minute {
		t.Fatalf("membership: %q %s", consent, joinedAt)
	}
	mine := env.do(http.MethodGet, "/api/classes", learner, "")
	if !strings.Contains(mine.body, c.ID) || !strings.Contains(mine.body, env.email("teacher")) {
		t.Fatalf("my classes: %s", mine.body)
	}

	// Practice after joining (attempt times just after joined_at).
	now := joinedAt.Add(3 * time.Second)
	env.classAttempt(learnerID, now.Add(-time.Second), 80, 0)
	env.classAttempt(learnerID, now, 70, 6.5)
	prog := env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+"/progress?tz=Asia/Ho_Chi_Minh", teacher, "")
	env.expect(prog, 200, "progress")
	for _, secret := range []string{"secret", "uploads", ".wav", "reference", "transcript", "audio"} {
		if strings.Contains(strings.ToLower(prog.body), secret) {
			t.Fatalf("progress leaks %q: %s", secret, prog.body)
		}
	}
	pj := decode[classProgressJSON](t, prog)
	if len(pj.Members) != 1 {
		t.Fatalf("members: %+v", pj.Members)
	}
	m := pj.Members[0]
	if m.UserID != learnerID.String() || m.Attempts7d != 2 || m.Attempts30d != 2 ||
		m.AvgScore30d == nil || *m.AvgScore30d != 75 || m.BandEstimate30d == nil || *m.BandEstimate30d != 6.5 ||
		m.BandedAnswers30d != 1 || m.LastActiveAt == nil || m.Streak != 1 {
		t.Fatalf("summary: %+v", m)
	}
	// Streak counts days since joining only: move the join back two days and add yesterday.
	if _, err := env.pool.Exec(context.Background(),
		`UPDATE class_members SET joined_at = joined_at - interval '3 days' WHERE class_id = $1 AND user_id = $2`, c.ID, learnerID); err != nil {
		t.Fatal(err)
	}
	env.classAttempt(learnerID, now.Add(-24*time.Hour), 60, 0)
	pj = decode[classProgressJSON](t, env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+"/progress", teacher, ""))
	if m := pj.Members[0]; m.Streak != 3 || m.Attempts7d != 4 { // today, yesterday, 2 days ago (the pre-join one is now inside)
		t.Fatalf("after moving the join: %+v", m)
	}
	env.expect(env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+"/progress?tz=Mars/Base", teacher, ""), 400, "bad tz")

	// A second learner joins; the teacher removes them: gone at once, audited; the same code
	// cannot bring them back (403 class_removed, preview too), a new code can (a new
	// membership row, the old one is kept with left_at).
	env.expect(env.join(learner2, code), 200, "learner2 joins")
	env.expect(env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID+"/members/"+l2ID.String(), teacher, ""), 204, "remove learner2")
	if env.audits("class.member.remove", c.ID, &teacherID) != 1 {
		t.Fatal("remove not audited")
	}
	for _, path := range []string{"/members", "/progress"} {
		if b := env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+path, teacher, "").body; strings.Contains(b, l2ID.String()) {
			t.Fatalf("removed member still in %s: %s", path, b)
		}
	}
	env.expect(env.do(http.MethodDelete, "/api/teacher/classes/"+c.ID+"/members/"+l2ID.String(), teacher, ""), 404, "remove twice")
	for _, path := range []string{"/api/classes/preview", "/api/classes/join"} {
		r := env.doIP(http.MethodPost, path, learner2, `{"code":"`+code+`","consent":true,"consentVersion":"`+service.ClassConsentVersion+`"}`, randomIP())
		if r.code != 403 || r.errCode() != "class_removed" {
			t.Fatalf("removed learner %s with the same code: %d %s", path, r.code, r.body)
		}
	}
	r = env.do(http.MethodPost, "/api/teacher/classes/"+c.ID+"/code", teacher, "")
	env.expect(r, 200, "new code")
	code = *decode[classJSONResp](t, r).JoinCode
	env.expect(env.join(learner2, code), 200, "learner2 joins again with the new code")
	// Leaving by themselves is not a removal: the first learner could come back with any code.
	var rows int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM class_members WHERE class_id = $1 AND user_id = $2`, c.ID, l2ID).Scan(&rows)
	if rows != 2 {
		t.Fatalf("learner2 membership rows %d, want 2", rows)
	}

	// The learner leaves: the teacher loses their summary at once; audited.
	env.expect(env.do(http.MethodPost, "/api/classes/"+c.ID+"/leave", learner, ""), 204, "leave")
	if env.audits("class.member.leave", c.ID, &learnerID) != 1 {
		t.Fatal("leave not audited")
	}
	for _, path := range []string{"/members", "/progress"} {
		if b := env.do(http.MethodGet, "/api/teacher/classes/"+c.ID+path, teacher, "").body; strings.Contains(b, learnerID.String()) || strings.Contains(b, env.email("learner")+`"`) {
			t.Fatalf("left member still in %s: %s", path, b)
		}
	}
	if b := env.do(http.MethodGet, "/api/classes", learner, "").body; strings.Contains(b, c.ID) {
		t.Fatalf("left class still listed: %s", b)
	}
	env.expect(env.do(http.MethodPost, "/api/classes/"+c.ID+"/leave", learner, ""), 404, "leave twice")
	if got := decode[classJSONResp](t, env.do(http.MethodGet, "/api/teacher/classes/"+c.ID, teacher, "")); got.MemberCount != 1 {
		t.Fatalf("member count %d, want 1", got.MemberCount)
	}

	// Vietnamese error message.
	r = env.doReq(http.MethodPost, "/api/classes/join", learner, "vi", `{"code":"ZZZZZZZZ","consent":true,"consentVersion":"`+service.ClassConsentVersion+`"}`)
	if r.code != 404 || !strings.Contains(r.body, "Mã lớp không đúng") {
		t.Fatalf("vi message: %d %s", r.code, r.body)
	}
}

// TestDBClassJoinBruteForce: 50 parallel wrong codes from 50 IPs for one learner → exactly
// ClassJoinAttempts get a 404, the rest 429; the right code is refused too until the window
// passes; right codes give their attempt back; the per-IP limit stops many accounts on one IP.
func TestDBClassJoinBruteForce(t *testing.T) {
	env := newAdminEnv(t)
	_, teacher := env.user("teacher", "teacher")
	learnerID, learner := env.user("learner", "learner")
	c := env.newClass(teacher, "Brute")
	code := *c.JoinCode

	// Right codes do not use up the limit.
	for i := 0; i < service.ClassJoinAttempts+5; i++ {
		env.expect(env.doIP(http.MethodPost, "/api/classes/preview", learner, `{"code":"`+code+`"}`, randomIP()), 200, "right preview")
	}

	var wg sync.WaitGroup
	codes := make([]int, 50)
	for i := range codes {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			guess := fmt.Sprintf("ZZZZZ%03d", i)
			guess = strings.NewReplacer("0", "A", "1", "B").Replace(guess)
			path := "/api/classes/join"
			if i%2 == 0 {
				path = "/api/classes/preview"
			}
			r := env.doIP(http.MethodPost, path, learner, `{"code":"`+guess+`","consent":true,"consentVersion":"`+service.ClassConsentVersion+`"}`, randomIP())
			codes[i] = r.code
			if r.code == 429 && r.errCode() != "class_join_limited" {
				t.Errorf("429 without class_join_limited: %s", r.body)
			}
		}(i)
	}
	wg.Wait()
	count := map[int]int{}
	for _, c := range codes {
		count[c]++
	}
	if count[404] != service.ClassJoinAttempts || count[429] != 50-service.ClassJoinAttempts {
		t.Fatalf("statuses %v, want %d×404 and %d×429", count, service.ClassJoinAttempts, 50-service.ClassJoinAttempts)
	}
	// Locked: even the right code waits for the window.
	env.expect(env.join(learner, code), 429, "right code while locked")
	// The window passes (15 minutes): the right code works again.
	if _, err := env.pool.Exec(context.Background(),
		`UPDATE class_join_attempts SET window_start = now() - interval '16 minutes' WHERE user_id = $1`, learnerID); err != nil {
		t.Fatal(err)
	}
	env.expect(env.join(learner, code), 200, "right code after the window")
	var attempts int
	_ = env.pool.QueryRow(context.Background(), `SELECT attempts FROM class_join_attempts WHERE user_id = $1`, learnerID).Scan(&attempts)
	if attempts != 0 {
		t.Fatalf("attempts after a right code: %d, want 0", attempts)
	}

	// Per-IP limit: many accounts from one IP stop after ClassJoinsPerMinute requests (the
	// bucket refills 1 every 2 s, so allow one refill during the loop).
	ip := randomIP()
	toks := make([]string, ClassJoinsPerMinute+5)
	for i := range toks {
		_, toks[i] = env.user(fmt.Sprintf("ip%d", i), "learner")
	}
	limited := 0
	for _, tok := range toks {
		if env.doIP(http.MethodPost, "/api/classes/preview", tok, `{"code":"`+code+`"}`, ip).code == 429 {
			limited++
		}
	}
	if limited < 4 || limited > 5 {
		t.Fatalf("per-IP limit: %d refused, want 4-5", limited)
	}
}

// TestDTOClassProgressHasNoPrivateFields pins the keys of the class progress answer: only
// aggregates, no audio, transcript, text or per-attempt field (also checked against the
// domain type, so a new field there must be reviewed here).
func TestDTOClassProgressHasNoPrivateFields(t *testing.T) {
	now := time.Now()
	body, err := json.Marshal(toClassProgressJSON(
		&domain.Class{ID: uuid.New(), Name: "c", MemberCount: 1},
		[]domain.ClassMemberSummary{{UserID: uuid.New(), Email: "a@b.c", JoinedAt: now, Streak: 2, Attempts7d: 3, Attempts30d: 4,
			AttemptsTotal: 5, Score30d: 77.4, Fluency30d: 70, Band30d: 6.3, Banded30d: 1, LastActiveAt: &now}}, now))
	if err != nil {
		t.Fatal(err)
	}
	var v map[string]any
	_ = json.Unmarshal(body, &v)
	keys := map[string]bool{}
	var walk func(prefix string, x any)
	walk = func(prefix string, x any) {
		switch x := x.(type) {
		case map[string]any:
			for k, val := range x {
				keys[prefix+k] = true
				walk(prefix+k+".", val)
			}
		case []any:
			for _, e := range x {
				walk(prefix+"[].", e)
			}
		}
	}
	walk("", v)
	var got []string
	for k := range keys {
		got = append(got, k)
	}
	sort.Strings(got)
	want := []string{
		"class", "class.archived", "class.id", "class.memberCount", "class.name", "generatedAt", "members",
		"members.[].attempts30d", "members.[].attempts7d", "members.[].avgFluency30d",
		"members.[].avgScore30d", "members.[].bandEstimate30d", "members.[].bandedAnswers30d", "members.[].email",
		"members.[].joinedAt", "members.[].lastActiveAt", "members.[].streak", "members.[].userId",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("progress keys changed:\n got %v\nwant %v", got, want)
	}
	for _, k := range got {
		lk := strings.ToLower(k)
		for _, bad := range []string{"audio", "url", "transcript", "text", "recogn", "reference", "word", "phoneme", "attempts.[]"} {
			if strings.Contains(lk, bad) {
				t.Errorf("private-looking key %q", k)
			}
		}
	}
	if !strings.Contains(string(body), `"avgScore30d":77`) || !strings.Contains(string(body), `"bandEstimate30d":6.5`) {
		t.Fatalf("rounding: %s", body)
	}
	// The domain summary has only aggregate fields.
	typ := reflect.TypeOf(domain.ClassMemberSummary{})
	var fields []string
	for i := 0; i < typ.NumField(); i++ {
		fields = append(fields, typ.Field(i).Name)
	}
	wantFields := "UserID Email JoinedAt Streak Attempts7d Attempts30d AttemptsTotal Score30d Fluency30d Band30d Banded30d LastActiveAt"
	if strings.Join(fields, " ") != wantFields {
		t.Fatalf("domain.ClassMemberSummary fields changed: %v", fields)
	}
	// Empty windows are null, not 0.
	body, _ = json.Marshal(toClassProgressJSON(&domain.Class{ID: uuid.New()}, []domain.ClassMemberSummary{{UserID: uuid.New()}}, now))
	for _, k := range []string{`"avgScore30d":null`, `"avgFluency30d":null`, `"bandEstimate30d":null`, `"lastActiveAt":null`} {
		if !strings.Contains(string(body), k) {
			t.Fatalf("empty summary %s: %s", k, body)
		}
	}
}

// TestClassConsentCoversEveryMemberField: everything the teacher API returns about a member
// is named in the consent list the learner agrees to (review: the e-mail and the join date
// were missing; then attemptsSinceJoined). Not a fixed list of DTO types: the test calls EVERY
// GET route under /api/teacher of the real router (taken from the router itself) for a class
// with a member who practised, walks every JSON object in the answers, and every object that
// describes a person (has "userId" or "email") must have only keys mapped to a consent entry.
// A new route or field that returns member data fails here until it is mapped (and the
// consent version is bumped).
func TestClassConsentCoversEveryMemberField(t *testing.T) {
	consentOf := map[string]string{
		"userId": "", // opaque id, not shown
		"email":  "email", "joinedAt": "joined", "streak": "streak",
		"attempts7d": "attempts", "attempts30d": "attempts",
		"avgScore30d": "scores", "avgFluency30d": "scores",
		"bandEstimate30d": "bandEstimate", "bandedAnswers30d": "bandEstimate",
		"lastActiveAt": "lastActive",
		// CLS-002 consent v3: class homework (GET .../assignments/:aid members and results).
		"status": "homeworkDone", "done": "homeworkDone", "tries": "homeworkDone", "lastAt": "homeworkDone",
		"late": "homeworkDone", "position": "",
		"results": "homeworkBands", "band": "homeworkBands", "criteria": "homeworkBands",
		"fc": "homeworkBands", "lr": "homeworkBands", "gra": "homeworkBands", "p": "homeworkBands", "locked": "homeworkBands",
		"score": "homeworkWords",
	}
	shared := map[string]bool{}
	for _, f := range classSharedFields {
		shared[f] = true
	}
	he := newHomeworkEnv(t, 0)
	env := he.adminEnv
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	learnerID, learner := env.user("learner", "learner")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+teacherID.String()+"/role", owner, `{"role":"teacher"}`), 200, "make teacher")
	c := env.newClass(teacher, "Consent walk")
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	var joinedAt time.Time
	_ = env.pool.QueryRow(context.Background(), `SELECT joined_at FROM class_members WHERE user_id = $1`, learnerID).Scan(&joinedAt)
	env.classAttempt(learnerID, joinedAt.Add(time.Second), 80, 6.5)
	// Homework with an IELTS answer and a word answer of the member.
	p1 := env.questionSet("part1", 1)
	a := env.newAssignment(teacher, c.ID, `{"kind":"ielts_part1","questionSetId":"`+p1.String()+`"}`)
	env.expect(env.answer(learner, a.Assignment.ID, 0, "part1"), 201, "homework answer")
	w := env.newAssignment(teacher, c.ID, `{"kind":"word_list","words":["study","environment","protect","pollution","energy"]}`)
	env.expect(env.answer(learner, w.Assignment.ID, 0, "word"), 200, "homework word")
	he.waitGraded()

	routes := 0
	seen := map[string]bool{} // every member key seen
	for _, rt := range env.e.Routes() {
		if rt.Method != http.MethodGet || !strings.HasPrefix(rt.Path, "/api/teacher") {
			continue
		}
		paths := []string{strings.NewReplacer(":id", c.ID, ":userId", learnerID.String(), ":aid", a.Assignment.ID).Replace(rt.Path)}
		if strings.Contains(rt.Path, ":aid") {
			paths = append(paths, strings.NewReplacer(":id", c.ID, ":aid", w.Assignment.ID).Replace(rt.Path))
		}
		if rt.Path == "/api/teacher/question-sets" {
			paths = []string{rt.Path + "?part=part1&classId=" + c.ID}
		}
		for _, path := range paths {
			r := env.do(http.MethodGet, path, teacher, "")
			env.expect(r, http.StatusOK, rt.Path)
			routes++
			var v any
			if err := json.Unmarshal([]byte(r.body), &v); err != nil {
				t.Fatalf("%s: %v", rt.Path, err)
			}
			// Every key of an object that describes a person (has "userId" or "email"), and of
			// every object nested in it, must map to a consent entry.
			var walk func(where string, x any, member bool)
			walk = func(where string, x any, member bool) {
				switch x := x.(type) {
				case map[string]any:
					_, hasID := x["userId"]
					_, hasEmail := x["email"]
					member = member || hasID || hasEmail
					for k, val := range x {
						if member {
							seen[k] = true
							cons, ok := consentOf[k]
							switch {
							case !ok:
								t.Errorf("%s: member key %s.%s is not mapped to a consent entry", rt.Path, where, k)
							case cons != "" && !shared[cons]:
								t.Errorf("%s: %s needs %q in classSharedFields", rt.Path, k, cons)
							}
						}
						walk(where+"."+k, val, member)
					}
				case []any:
					for _, e := range x {
						walk(where+"[]", e, member)
					}
				}
			}
			walk("", v, false)
		}
	}
	if routes < 7 {
		t.Fatalf("only %d GET /api/teacher answers walked", routes)
	}
	// The member data really was in the answers (the walk is not vacuous).
	for _, k := range []string{"email", "joinedAt", "streak", "attempts7d", "avgScore30d", "bandEstimate30d", "lastActiveAt",
		"status", "results", "band", "criteria", "fc", "p", "score", "tries", "lastAt"} {
		if !seen[k] {
			t.Errorf("member key %q never seen in the teacher answers", k)
		}
	}
	if service.ClassConsentVersion != "2026-12-class-v3" {
		t.Errorf("consent version %q", service.ClassConsentVersion)
	}
}

// Joining needs the consent text version the server has; an older page gets 409
// consent_outdated. Joining again with the current version updates a member's stored version
// (audited as class.member.reconsent).
func TestDBClassConsentVersionOnJoin(t *testing.T) {
	env := newAdminEnv(t)
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	learnerID, learner := env.user("learner", "learner")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+teacherID.String()+"/role", owner, `{"role":"teacher"}`), 200, "make teacher")
	c := env.newClass(teacher, "Versions")
	for name, body := range map[string]string{
		"old version": `{"code":"` + *c.JoinCode + `","consent":true,"consentVersion":"2026-12-class-v2"}`,
		"no version":  `{"code":"` + *c.JoinCode + `","consent":true}`,
	} {
		r := env.doIP(http.MethodPost, "/api/classes/join", learner, body, randomIP())
		if r.code != http.StatusConflict || r.errCode() != "consent_outdated" {
			t.Fatalf("%s: %d %s", name, r.code, r.body)
		}
	}
	env.expect(env.join(learner, *c.JoinCode), 200, "join")
	var version string
	_ = env.pool.QueryRow(context.Background(), `SELECT consent_version FROM class_members WHERE user_id = $1 AND left_at IS NULL`, learnerID).Scan(&version)
	if version != service.ClassConsentVersion {
		t.Fatalf("stored version %q", version)
	}
	// A member who agreed to an older text joins again with the current one: stored, audited.
	if _, err := env.pool.Exec(context.Background(), `UPDATE class_members SET consent_version = '2026-12-class-v2' WHERE user_id = $1`, learnerID); err != nil {
		t.Fatal(err)
	}
	env.expect(env.join(learner, *c.JoinCode), 200, "join again")
	_ = env.pool.QueryRow(context.Background(), `SELECT consent_version FROM class_members WHERE user_id = $1 AND left_at IS NULL`, learnerID).Scan(&version)
	if version != service.ClassConsentVersion || env.audits("class.member.reconsent", c.ID, &learnerID) != 1 {
		t.Fatalf("re-join: version %q, reconsent audits %d", version, env.audits("class.member.reconsent", c.ID, &learnerID))
	}
	// Same version again: nothing changes, no new audit row.
	env.expect(env.join(learner, *c.JoinCode), 200, "join a third time")
	if env.audits("class.member.reconsent", c.ID, &learnerID) != 1 || env.audits("class.member.join", c.ID, &learnerID) != 1 {
		t.Fatal("a same-version re-join was audited")
	}
}

// Class names need a visible character: a letter, digit, symbol or emoji ("🎓", "★★★" are
// names); names of only Hangul fillers, Khmer inherent vowels, braille blanks or punctuation
// look empty and are refused with their own error (class_name_blank), not "1 to 80
// characters".
func TestDBClassNameNeedsAVisibleCharacter(t *testing.T) {
	env := newAdminEnv(t)
	_, owner := env.user("owner", "owner")
	teacherID, teacher := env.user("teacher", "learner")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+teacherID.String()+"/role", owner, `{"role":"teacher"}`), 200, "make teacher")
	for _, name := range []string{"\u3164", "\u115f\u115f", "\u1160", "\u2800 \u2800", "\u3164\u2800\uffa0", "\u17b4\u17b5", "...", "- -"} {
		r := env.do(http.MethodPost, "/api/teacher/classes", teacher, `{"name":"`+name+`"}`)
		if r.code != http.StatusBadRequest || r.errCode() != "class_name_blank" || strings.Contains(r.body, "80") {
			t.Errorf("name %q: %d %s", name, r.code, r.body)
		}
	}
	for _, name := range []string{"Lớp 10A", "9", "日本語", "🎓", "🔥🔥🔥", "📚 ✨", "★★★", "💯", "🇻🇳", "^_^"} {
		r := env.do(http.MethodPost, "/api/teacher/classes", teacher, `{"name":"`+name+`"}`)
		if r.code != http.StatusCreated {
			t.Errorf("name %q: %d %s", name, r.code, r.body)
		}
	}
	// A blank filler next to visible text only hides something (round-6 allow-list).
	if r := env.do(http.MethodPost, "/api/teacher/classes", teacher, `{"name":"\u3164 IELTS 7"}`); r.code != http.StatusBadRequest || r.errCode() != "class_name_hidden" {
		t.Errorf("filler + text: %d %s", r.code, r.body)
	}
	c := env.newClass(teacher, "Rename me")
	if r := env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"name":"\u3164"}`); r.code != http.StatusBadRequest || r.errCode() != "class_name_blank" {
		t.Errorf("rename to a filler: %d %s", r.code, r.body)
	}
	if r := env.do(http.MethodPatch, "/api/teacher/classes/"+c.ID, teacher, `{"name":"🎓"}`); r.code != http.StatusOK || !strings.Contains(r.body, "🎓") {
		t.Errorf("rename to an emoji: %d %s", r.code, r.body)
	}
}
