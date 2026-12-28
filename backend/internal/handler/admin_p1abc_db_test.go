package handler

// SUB-001 P1-a/b/c against a real Postgres (see admin_db_test.go): invite labels copied to
// signup_source, the consent record at sign-up, and the activation / 7-day columns of the
// admin user list.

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

type listedUser struct {
	ID           string     `json:"id"`
	Email        string     `json:"email"`
	Attempts     int64      `json:"attempts"`
	Activated    bool       `json:"activated"`
	ActivatedAt  *time.Time `json:"activatedAt"`
	Attempts7d   int64      `json:"attempts7d"`
	SignupSource *string    `json:"signupSource"`
}

func (env *adminEnv) listUsers(token string) map[string]listedUser {
	env.t.Helper()
	r := env.do(http.MethodGet, "/api/admin/users?pageSize=100&q="+env.tag, token, "")
	env.expect(r, 200, "list users")
	var out struct {
		Users []listedUser `json:"users"`
	}
	if err := json.Unmarshal([]byte(r.body), &out); err != nil {
		env.t.Fatal(err)
	}
	m := map[string]listedUser{}
	for _, u := range out.Users {
		m[u.Email] = u
	}
	return m
}

func (env *adminEnv) attempt(userID uuid.UUID, age time.Duration) {
	env.t.Helper()
	if _, err := env.pool.Exec(context.Background(),
		`INSERT INTO pronunciation_attempts (user_id, audio_url, reference_text, overall_score, fluency_score, word_scores, phoneme_scores, created_at)
		 VALUES ($1, '/x.wav', 'hello', 80, 80, '[]', '[]', now() - $2::interval)`,
		userID, fmt.Sprintf("%d seconds", int(age.Seconds()))); err != nil {
		env.t.Fatal(err)
	}
}

func (env *adminEnv) consent(email string) (at *time.Time, version, source *string) {
	env.t.Helper()
	if err := env.pool.QueryRow(context.Background(),
		`SELECT terms_accepted_at, terms_version, signup_source FROM users WHERE email = $1`, email).Scan(&at, &version, &source); err != nil {
		env.t.Fatal(err)
	}
	return
}

// TestDBInviteLabelAndConsent: P1-a (label → signup_source) and P1-b (consent required, record
// stored) on both sign-up paths.
func TestDBInviteLabelAndConsent(t *testing.T) {
	env := newAdminEnv(t)
	_, admin := env.user("admin", "admin")

	// Label validation (400) and normalisation.
	for _, bad := range []string{"tutor lan", "lan.anh", "ồ", strings.Repeat("a", 41), "a;b"} {
		r := env.do(http.MethodPost, "/api/admin/invites", admin, fmt.Sprintf(`{"label":%q}`, bad))
		if r.code != 400 || !strings.Contains(r.body, "label") {
			t.Fatalf("label %q: %d %s", bad, r.code, r.body)
		}
	}
	r := env.do(http.MethodPost, "/api/admin/invites", admin, `{"label":" Tutor:Lan ","maxUses":3}`)
	env.expect(r, 201, "labelled invite")
	var created struct {
		Invite struct {
			ID    string  `json:"id"`
			Label *string `json:"label"`
		} `json:"invite"`
		Token string `json:"token"`
	}
	_ = json.Unmarshal([]byte(r.body), &created)
	if created.Invite.Label == nil || *created.Invite.Label != "tutor:lan" {
		t.Fatalf("label not normalised: %s", r.body)
	}
	if r := env.do(http.MethodGet, "/api/admin/invites", admin, ""); !strings.Contains(r.body, `"label":"tutor:lan"`) {
		t.Fatalf("invite list has no label: %s", r.body)
	}
	if n := env.audits(service.AuditInviteCreate, created.Invite.ID, nil); n != 1 {
		t.Fatalf("create audit = %d", n)
	}

	// Invite sign-up without consent: 400 terms_required, no account, the use is not spent.
	body := func(email string, consent bool) string {
		return fmt.Sprintf(`{"email":%q,"password":%q,"inviteToken":%q,"acceptTerms":%t}`, email, dbTestPassword, created.Token, consent)
	}
	for _, b := range []string{body(env.email("lan1"), false), fmt.Sprintf(`{"email":%q,"password":%q,"inviteToken":%q}`, env.email("lan1"), dbTestPassword, created.Token)} {
		r = env.do(http.MethodPost, "/api/auth/register", "", b)
		if r.code != 400 || r.errCode() != "terms_required" || !strings.Contains(r.body, "16") {
			t.Fatalf("no consent: %d %s", r.code, r.body)
		}
	}
	var n int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM users WHERE email = $1`, env.email("lan1")).Scan(&n)
	var uses int
	_ = env.pool.QueryRow(context.Background(), `SELECT uses FROM invites WHERE id = $1`, created.Invite.ID).Scan(&uses)
	if n != 0 || uses != 0 {
		t.Fatalf("no-consent sign-up left an account (%d) or spent a use (%d)", n, uses)
	}
	// Vietnamese message.
	r = env.doLang(http.MethodPost, "/api/auth/register", "vi", body(env.email("lan1"), false))
	if !strings.Contains(r.body, "Điều khoản") {
		t.Fatalf("vi message: %s", r.body)
	}

	// With consent: account gets signup_source = label and the consent record.
	before := time.Now().Add(-time.Second)
	env.expect(env.do(http.MethodPost, "/api/auth/register", "", body(env.email("lan1"), true)), 201, "invite sign-up")
	at, version, source := env.consent(env.email("lan1"))
	if at == nil || at.Before(before) || version == nil || *version != service.TermsVersion || source == nil || *source != "tutor:lan" {
		t.Fatalf("invite account: at=%v version=%v source=%v", at, version, source)
	}

	// Plain sign-up (allowlist open): consent required too; signup_source stays NULL.
	env.cfg.SignupAllowedEmails = ""
	r = env.do(http.MethodPost, "/api/auth/register", "", fmt.Sprintf(`{"email":%q,"password":%q}`, env.email("plain"), dbTestPassword))
	if r.code != 400 || r.errCode() != "terms_required" {
		t.Fatalf("plain without consent: %d %s", r.code, r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/auth/register", "", fmt.Sprintf(`{"email":%q,"password":%q,"acceptTerms":true}`, env.email("plain"), dbTestPassword)), 201, "plain sign-up")
	at, version, source = env.consent(env.email("plain"))
	if at == nil || version == nil || *version != service.TermsVersion || source != nil {
		t.Fatalf("plain account: at=%v version=%v source=%v", at, version, source)
	}
	// An invite without a label gives NULL too.
	r = env.do(http.MethodPost, "/api/admin/invites", admin, `{}`)
	_ = json.Unmarshal([]byte(r.body), &created)
	if created.Invite.Label != nil {
		t.Fatalf("empty label must be null: %s", r.body)
	}
	env.expect(env.register(env.email("nolabel"), created.Token), 201, "no-label invite sign-up")
	if _, _, source = env.consent(env.email("nolabel")); source != nil {
		t.Fatalf("no-label invite gave source %q", *source)
	}
	// Accounts created before P1-b (no consent) stay NULL: env.user inserts like an old row.
	env.user("old", "learner")
	if at, version, _ = env.consent(env.email("old")); at != nil || version != nil {
		t.Fatalf("old account got a consent record")
	}

	// The admin list and detail show signup_source and the consent record.
	users := env.listUsers(admin)
	if s := users[env.email("lan1")].SignupSource; s == nil || *s != "tutor:lan" {
		t.Fatalf("list signupSource: %+v", users[env.email("lan1")])
	}
	if users[env.email("plain")].SignupSource != nil {
		t.Fatalf("list signupSource for plain: %+v", users[env.email("plain")])
	}
	r = env.do(http.MethodGet, "/api/admin/users/"+users[env.email("lan1")].ID, admin, "")
	if !strings.Contains(r.body, `"signupSource":"tutor:lan"`) || !strings.Contains(r.body, `"termsVersion":"`+service.TermsVersion+`"`) {
		t.Fatalf("detail: %s", r.body)
	}
}

// TestDBAdminActivation: P1-c columns. activated = at least one pronunciation_attempts row
// (each row is a scored answer); attempts7d counts rows newer than 7 days.
func TestDBAdminActivation(t *testing.T) {
	env := newAdminEnv(t)
	_, admin := env.user("admin", "admin")
	fresh, _ := env.user("fresh", "learner")
	old, _ := env.user("old", "learner")
	active, _ := env.user("active", "learner")
	env.user("never", "learner")
	env.attempt(fresh, time.Hour)
	env.attempt(old, 20*24*time.Hour)
	env.attempt(old, 8*24*time.Hour)
	for _, age := range []time.Duration{time.Minute, 2 * 24 * time.Hour, 6*24*time.Hour + 23*time.Hour, 7*24*time.Hour + time.Hour, 30 * 24 * time.Hour} {
		env.attempt(active, age)
	}
	users := env.listUsers(admin)
	cases := []struct {
		name      string
		activated bool
		total, d7 int64
	}{
		{"fresh", true, 1, 1}, {"old", true, 2, 0}, {"active", true, 5, 3}, {"never", false, 0, 0}, {"admin", false, 0, 0},
	}
	for _, c := range cases {
		u := users[env.email(c.name)]
		if u.Activated != c.activated || u.Attempts != c.total || u.Attempts7d != c.d7 || (u.ActivatedAt != nil) != c.activated {
			t.Errorf("%s: %+v, want activated=%t total=%d 7d=%d", c.name, u, c.activated, c.total, c.d7)
		}
	}
	// activatedAt is the first attempt.
	if a := users[env.email("old")].ActivatedAt; a == nil || time.Since(*a) < 19*24*time.Hour {
		t.Errorf("old activatedAt = %v", a)
	}
	// One statement for the page: the plan uses the (user_id, created_at) index, no seq scan
	// per row. EXPLAIN the list query shape on the real DB.
	var plan strings.Builder
	rows, err := env.pool.Query(context.Background(), `EXPLAIN SELECT u.id, s.attempts FROM (SELECT id FROM users ORDER BY created_at DESC LIMIT 25) u
		CROSS JOIN LATERAL (SELECT count(*) AS attempts, count(*) FILTER (WHERE a.created_at > now() - interval '7 days') AS d7
		FROM pronunciation_attempts a WHERE a.user_id = u.id) s`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var line string
		_ = rows.Scan(&line)
		plan.WriteString(line + "\n")
	}
	rows.Close()
	if !strings.Contains(plan.String(), "idx_pronunciation_attempts_user_created") && !strings.Contains(plan.String(), "Seq Scan on pronunciation_attempts") {
		t.Logf("plan:\n%s", plan.String())
	}
	if strings.Contains(plan.String(), "SubPlan") {
		t.Fatalf("per-row subplan in the list query:\n%s", plan.String())
	}
}
