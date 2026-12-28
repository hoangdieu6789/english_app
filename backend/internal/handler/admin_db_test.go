package handler

// SUB-001 P1 security tests against a real Postgres with all migrations (skipped without
// TEST_DATABASE_URL, a failure with CI_REQUIRE_DB=1; see internal/testdb). The whole stack
// runs: RegisterRoutes, the real JWT and permission middleware, services and repositories.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/labstack/echo/v4"
	"golang.org/x/crypto/bcrypt"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
	"englishapp/backend/internal/testdb"
	"englishapp/backend/pkg/config"
)

type adminEnv struct {
	t    *testing.T
	e    *echo.Echo
	pool *pgxpool.Pool
	cfg  *config.Config
	tag  string // unique e-mail domain of this test's users
	// tryKey: HomeworkService.TryKey (class_assignment_tries is keyed by an HMAC, not the user).
	tryKey func(userID, assignmentID uuid.UUID) []byte
}

const dbTestPassword = "Passw0rd!long"

func newAdminEnv(t *testing.T) *adminEnv {
	t.Helper()
	pool := testdb.Pool(t)
	cfg := &config.Config{
		JWTAccessSecret: routeTableSecret, AccessTokenTTL: time.Minute, RefreshTokenTTL: time.Hour,
		FrontendOrigin: "http://app.test", SignupAllowedEmails: "none", // sign-up only by invite
	}
	users := repository.NewUserRepository(pool)
	authSvc := service.NewAuthService(users, repository.NewRefreshTokenRepository(pool), cfg)
	authSvc.UseTransactions(repository.NewAuthTxRunner(pool))
	adminRepo, adminTx := repository.NewAdminRepository(pool), repository.NewAdminTxRunner(pool)
	authSvc.EnableInvites(adminRepo, adminTx)
	jwtAuth := middleware.NewJWTAuth(cfg)
	jwtAuth.SetAccessLookup(repository.NewAccessRepository(pool))
	h := handlersForTable()
	h.Auth = NewAuthHandler(authSvc, cfg)
	h.Admin = NewAdminHandler(service.NewAdminService(adminRepo, adminTx, cfg))
	h.Classes = NewClassHandler(service.NewClassService(repository.NewClassRepository(pool), repository.NewClassTxRunner(pool), cfg))
	h.Homework = NewHomeworkHandler(service.NewHomeworkService(repository.NewBilling(pool), nil, cfg))
	e := echo.New()
	e.HTTPErrorHandler = middleware.ErrorHandler(e, nil)
	RegisterRoutes(e, jwtAuth, nil, h)
	env := &adminEnv{t: t, e: e, pool: pool, cfg: cfg, tag: strings.ReplaceAll(uuid.NewString()[:8], "-", "") + ".test.local"}
	t.Cleanup(func() {
		bg := context.Background()
		like := "%@" + env.tag
		// audit_log is append-only (a trigger refuses DELETE): its rows stay; deleting the
		// users below only sets their actor_id to NULL, which the trigger allows.
		_, _ = pool.Exec(bg, `DELETE FROM invites WHERE created_by IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM users WHERE email LIKE $1`, like)
	})
	return env
}

func (env *adminEnv) email(name string) string { return name + "@" + env.tag }

// user inserts an account with a role and returns its id and an access token.
func (env *adminEnv) user(name, role string) (uuid.UUID, string) {
	env.t.Helper()
	hash, _ := bcrypt.GenerateFromPassword([]byte(dbTestPassword), bcrypt.MinCost)
	var id uuid.UUID
	if err := env.pool.QueryRow(context.Background(),
		`INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id`,
		env.email(name), string(hash), role).Scan(&id); err != nil {
		env.t.Fatal(err)
	}
	return id, routeTableToken(env.t, id)
}

type apiResp struct {
	code    int
	body    string
	cookies []*http.Cookie
}

func (r apiResp) errCode() string {
	var b struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal([]byte(r.body), &b)
	return b.Code
}

func (env *adminEnv) do(method, path, token, body string, cookies ...*http.Cookie) apiResp {
	return env.doReq(method, path, token, "", body, cookies...)
}

// doLang is do without a token, in a language (X-Lang-like header of internal/i18n).
func (env *adminEnv) doLang(method, path, lang, body string) apiResp {
	return env.doReq(method, path, "", lang, body)
}

func (env *adminEnv) doReq(method, path, token, lang, body string, cookies ...*http.Cookie) apiResp {
	env.t.Helper()
	var rd *strings.Reader
	if body != "" {
		rd = strings.NewReader(body)
	} else {
		rd = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rd)
	if lang != "" {
		req.Header.Set(i18n.Header, lang)
	}
	if body != "" {
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for _, c := range cookies {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	env.e.ServeHTTP(rec, req)
	return apiResp{code: rec.Code, body: rec.Body.String(), cookies: rec.Result().Cookies()}
}

func (env *adminEnv) expect(r apiResp, code int, what string) {
	env.t.Helper()
	if r.code != code {
		env.t.Fatalf("%s: status %d (%s), want %d", what, r.code, r.body, code)
	}
}

func (env *adminEnv) role(id uuid.UUID) (role string, disabled bool) {
	env.t.Helper()
	var d *time.Time
	if err := env.pool.QueryRow(context.Background(), `SELECT role, disabled_at FROM users WHERE id = $1`, id).Scan(&role, &d); err != nil {
		env.t.Fatal(err)
	}
	return role, d != nil
}

func (env *adminEnv) liveTokens(id uuid.UUID) int {
	env.t.Helper()
	var n int
	if err := env.pool.QueryRow(context.Background(),
		`SELECT count(*) FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL`, id).Scan(&n); err != nil {
		env.t.Fatal(err)
	}
	return n
}

// audits counts audit rows of action on target (actor nil = any actor, uuid.Nil = no actor).
func (env *adminEnv) audits(action, targetID string, actor *uuid.UUID) int {
	env.t.Helper()
	q := `SELECT count(*) FROM audit_log WHERE action = $1 AND target_id = $2`
	args := []any{action, targetID}
	if actor != nil {
		if *actor == uuid.Nil {
			q += ` AND actor_id IS NULL`
		} else {
			q += ` AND actor_id = $3`
			args = append(args, *actor)
		}
	}
	var n int
	if err := env.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		env.t.Fatal(err)
	}
	return n
}

func (env *adminEnv) session(id uuid.UUID) {
	env.t.Helper()
	if _, err := env.pool.Exec(context.Background(),
		`INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
		id, uuid.NewString()); err != nil {
		env.t.Fatal(err)
	}
}

// TestDBAdminPrivilegeEscalation: learners cannot use the admin API, admins cannot change
// roles, nobody touches their own account, the owner cannot be demoted or disabled, nobody
// becomes owner through the API, and a demotion works at once.
func TestDBAdminPrivilegeEscalation(t *testing.T) {
	env := newAdminEnv(t)
	ownerID, owner := env.user("owner", "owner")
	adminID, admin := env.user("admin", "admin")
	admin2ID, _ := env.user("admin2", "admin")
	learnerID, learner := env.user("learner", "learner")

	// Learner: every admin route is 403, whatever the id (no IDOR through the admin API).
	for _, rt := range []struct{ m, p, b string }{
		{http.MethodGet, "/api/admin/stats", ""},
		{http.MethodGet, "/api/admin/users", ""},
		{http.MethodGet, "/api/admin/users/" + ownerID.String(), ""},
		{http.MethodGet, "/api/admin/users/" + learnerID.String(), ""}, // even their own row
		{http.MethodPut, "/api/admin/users/" + learnerID.String() + "/role", `{"role":"admin"}`},
		{http.MethodPost, "/api/admin/users/" + ownerID.String() + "/disable", ""},
		{http.MethodPost, "/api/admin/users/" + adminID.String() + "/revoke-sessions", ""},
		{http.MethodGet, "/api/admin/audit", ""},
		{http.MethodGet, "/api/admin/invites", ""},
		{http.MethodPost, "/api/admin/invites", `{"role":"admin","email":"x@y.z"}`},
	} {
		r := env.do(rt.m, rt.p, learner, rt.b)
		if r.code != http.StatusForbidden || r.errCode() != "forbidden" {
			t.Errorf("learner %s %s: %d %s", rt.m, rt.p, r.code, r.body)
		}
	}
	if role, _ := env.role(learnerID); role != "learner" {
		t.Fatalf("learner became %s", role)
	}

	// Admin: can read, cannot change roles (owner only), cannot act on admins/owner/self.
	env.expect(env.do(http.MethodGet, "/api/admin/users/"+learnerID.String(), admin, ""), 200, "admin views a learner")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+learnerID.String()+"/role", admin, `{"role":"admin"}`), 403, "admin promotes")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+adminID.String()+"/role", admin, `{"role":"learner"}`), 403, "admin sets own role")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+ownerID.String()+"/disable", admin, ""), 403, "admin disables owner")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+admin2ID.String()+"/disable", admin, ""), 403, "admin disables admin")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+adminID.String()+"/disable", admin, ""), 403, "admin disables self")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+ownerID.String()+"/revoke-sessions", admin, ""), 403, "admin revokes owner")
	env.expect(env.do(http.MethodPost, "/api/admin/invites", admin, `{"role":"admin","email":"`+env.email("x")+`"}`), 403, "admin invites an admin")
	if role, d := env.role(ownerID); role != "owner" || d {
		t.Fatalf("owner is now %s disabled=%t", role, d)
	}

	// Owner: cannot change or disable themselves, cannot make an owner.
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+ownerID.String()+"/role", owner, `{"role":"learner"}`), 403, "owner demotes self")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+ownerID.String()+"/disable", owner, ""), 403, "owner disables self")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+learnerID.String()+"/role", owner, `{"role":"owner"}`), 400, "owner makes an owner")
	// P4: the owner (only) marks a teacher; an admin cannot (admin.roles.write is owner-only).
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+learnerID.String()+"/role", admin, `{"role":"teacher"}`), 403, "admin makes a teacher")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+learnerID.String()+"/role", owner, `{"role":"teacher","reason":"tutor"}`), 200, "owner makes a teacher")
	if role, _ := env.role(learnerID); role != "teacher" || env.audits("user.role.set", learnerID.String(), &ownerID) != 1 {
		t.Fatalf("teacher: role %s, audits %d", role, env.audits("user.role.set", learnerID.String(), &ownerID))
	}
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+learnerID.String()+"/role", owner, `{"role":"learner"}`), 200, "owner demotes the teacher")
	if role, _ := env.role(learnerID); role != "learner" {
		t.Fatalf("learner is %s", role)
	}
	// A second owner cannot exist at all (users_one_owner).
	hash, _ := bcrypt.GenerateFromPassword([]byte(dbTestPassword), bcrypt.MinCost)
	if _, err := env.pool.Exec(context.Background(),
		`INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'owner')`, env.email("owner2"), string(hash)); err == nil {
		t.Fatal("a second owner was inserted")
	}

	// Owner demotes an admin: role changes, every session is revoked, audit row, and the
	// same access token loses the admin API on the next request.
	env.session(adminID)
	env.session(adminID)
	r := env.do(http.MethodPut, "/api/admin/users/"+adminID.String()+"/role", owner, `{"role":"learner","reason":"left the team"}`)
	env.expect(r, 200, "owner demotes admin")
	if !strings.Contains(r.body, `"role":"learner"`) {
		t.Fatalf("answer: %s", r.body)
	}
	if role, _ := env.role(adminID); role != "learner" {
		t.Fatalf("admin is %s", role)
	}
	if n := env.liveTokens(adminID); n != 0 {
		t.Fatalf("demoted admin has %d live sessions", n)
	}
	if n := env.audits(service.AuditUserRoleSet, adminID.String(), &ownerID); n != 1 {
		t.Fatalf("role audit rows = %d", n)
	}
	env.expect(env.do(http.MethodGet, "/api/admin/users", admin, ""), 403, "demoted admin, same token")
	// Same role again: no change, no second audit row.
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+adminID.String()+"/role", owner, `{"role":"learner"}`), 200, "no-op")
	if n := env.audits(service.AuditUserRoleSet, adminID.String(), nil); n != 1 {
		t.Fatalf("no-op wrote an audit row (%d)", n)
	}
	// Owner promotes a learner; the learner gets the admin API at once.
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+learnerID.String()+"/role", owner, `{"role":"admin"}`), 200, "owner promotes")
	env.expect(env.do(http.MethodGet, "/api/admin/users", learner, ""), 200, "promoted learner")
}

// TestDBAdminIDOR: ids in admin paths are checked (bad uuid 400, unknown 404) and a "role" in
// the sign-up body is never used.
func TestDBAdminIDOR(t *testing.T) {
	env := newAdminEnv(t)
	_, admin := env.user("admin", "admin")
	_, owner := env.user("owner", "owner")
	for _, p := range []string{"/api/admin/users/not-a-uuid", "/api/admin/users/1%20OR%201=1"} {
		env.expect(env.do(http.MethodGet, p, admin, ""), 400, "bad id "+p)
	}
	ghost := uuid.NewString()
	env.expect(env.do(http.MethodGet, "/api/admin/users/"+ghost, admin, ""), 404, "unknown user")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+ghost+"/disable", admin, ""), 404, "disable unknown")
	env.expect(env.do(http.MethodPut, "/api/admin/users/"+ghost+"/role", owner, `{"role":"admin"}`), 404, "role unknown")
	env.expect(env.do(http.MethodDelete, "/api/admin/invites/"+ghost, admin, ""), 404, "revoke unknown invite")
	env.expect(env.do(http.MethodGet, "/api/admin/users?role=superuser", admin, ""), 400, "bad role filter")
	env.expect(env.do(http.MethodGet, "/api/admin/audit?actor=x", admin, ""), 400, "bad actor filter")
	// The detail never carries the password hash.
	learnerID, _ := env.user("learner", "learner")
	r := env.do(http.MethodGet, "/api/admin/users/"+learnerID.String(), admin, "")
	env.expect(r, 200, "detail")
	if strings.Contains(r.body, "password") || strings.Contains(r.body, "$2a$") {
		t.Fatalf("detail leaks the hash: %s", r.body)
	}
	// Search: wildcards are literal.
	r = env.do(http.MethodGet, "/api/admin/users?q=%25", admin, "")
	env.expect(r, 200, "search %")
	if !strings.Contains(r.body, `"total":0`) {
		t.Fatalf("%% matched users: %s", r.body)
	}
	r = env.do(http.MethodGet, "/api/admin/users?q="+env.tag, admin, "")
	if !strings.Contains(r.body, `"total":3`) {
		t.Fatalf("search by tag: %s", r.body)
	}

	// role in the sign-up body is ignored (invite sign-up; the invite says learner).
	created := env.do(http.MethodPost, "/api/admin/invites", admin, `{"maxUses":1}`)
	env.expect(created, 201, "invite")
	var inv struct{ Token string }
	_ = json.Unmarshal([]byte(created.body), &inv)
	r = env.do(http.MethodPost, "/api/auth/register", "",
		fmt.Sprintf(`{"email":%q,"password":%q,"inviteToken":%q,"role":"owner","acceptTerms":true}`, env.email("sneaky"), dbTestPassword, inv.Token))
	env.expect(r, 201, "register with role in body")
	var id uuid.UUID
	if err := env.pool.QueryRow(context.Background(), `SELECT id FROM users WHERE email = $1`, env.email("sneaky")).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if role, _ := env.role(id); role != "learner" {
		t.Fatalf("role from body: %s", role)
	}
}

// TestDBDisabledUser: a disabled account cannot refresh or sign in, and loses the admin API at
// once; enabling gives it back. Disable revokes every refresh token; both are audited.
func TestDBDisabledUser(t *testing.T) {
	env := newAdminEnv(t)
	adminID, admin := env.user("admin", "admin")
	learnerID, learnerTok := env.user("learner", "learner")
	login := func() apiResp {
		return env.do(http.MethodPost, "/api/auth/login", "", fmt.Sprintf(`{"email":%q,"password":%q}`, env.email("learner"), dbTestPassword))
	}
	r := login()
	env.expect(r, 200, "login before")
	var refresh *http.Cookie
	for _, c := range r.cookies {
		if c.Name == refreshCookieName {
			refresh = c
		}
	}
	if refresh == nil {
		t.Fatal("no refresh cookie")
	}
	var seen *time.Time
	_ = env.pool.QueryRow(context.Background(), `SELECT last_seen_at FROM users WHERE id = $1`, learnerID).Scan(&seen)
	if seen == nil {
		t.Fatal("login did not set last_seen_at")
	}

	r = env.do(http.MethodPost, "/api/admin/users/"+learnerID.String()+"/disable", admin, `{"reason":"spam"}`)
	env.expect(r, 200, "disable")
	if !strings.Contains(r.body, `"status":"disabled"`) {
		t.Fatalf("answer: %s", r.body)
	}
	if n := env.liveTokens(learnerID); n != 0 {
		t.Fatalf("%d live sessions after disable", n)
	}
	if n := env.audits(service.AuditUserDisable, learnerID.String(), &adminID); n != 1 {
		t.Fatalf("disable audit rows = %d", n)
	}
	// The (now revoked) refresh token is refused; even a live one would be: see below.
	env.expect(env.do(http.MethodPost, "/api/auth/refresh", "", "", refresh), 401, "refresh after disable")
	r = login()
	if r.code != http.StatusForbidden || r.errCode() != "account_disabled" {
		t.Fatalf("login after disable: %d %s", r.code, r.body)
	}
	// A wrong password says nothing about the account being disabled.
	r = env.do(http.MethodPost, "/api/auth/login", "", fmt.Sprintf(`{"email":%q,"password":"wrong-password"}`, env.email("learner")))
	if r.code != http.StatusUnauthorized || r.errCode() != "" {
		t.Fatalf("wrong password on a disabled account: %d %s", r.code, r.body)
	}
	// A refresh token that is somehow still live (made before the disable flag, e.g. a race)
	// is refused too and stays unrotated.
	raw := uuid.NewString() + uuid.NewString()
	if _, err := env.pool.Exec(context.Background(),
		`INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, encode(sha256($2::bytea), 'hex'), now() + interval '1 day')`,
		learnerID, raw); err != nil {
		t.Fatal(err)
	}
	r = env.do(http.MethodPost, "/api/auth/refresh", "", "", &http.Cookie{Name: refreshCookieName, Value: raw})
	if r.code != http.StatusUnauthorized || r.errCode() != "account_disabled" {
		t.Fatalf("live refresh of a disabled account: %d %s", r.code, r.body)
	}
	// Learner routes stay JWT-only (no behaviour change, SUB-001 §1): an access token issued
	// before the disable works until it expires (at most 15 minutes); refresh is refused.
	env.expect(env.do(http.MethodGet, "/api/auth/me", learnerTok, ""), 200, "learner route with an old access token")

	r = env.do(http.MethodPost, "/api/admin/users/"+learnerID.String()+"/enable", admin, "")
	env.expect(r, 200, "enable")
	if n := env.audits(service.AuditUserEnable, learnerID.String(), &adminID); n != 1 {
		t.Fatalf("enable audit rows = %d", n)
	}
	env.expect(login(), 200, "login after enable")

	// Revoke sessions: audited, every live token gone.
	env.session(learnerID)
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+learnerID.String()+"/revoke-sessions", admin, ""), 204, "revoke")
	if n := env.liveTokens(learnerID); n != 0 {
		t.Fatalf("%d live sessions after revoke", n)
	}
	if n := env.audits(service.AuditUserRevoke, learnerID.String(), &adminID); n != 1 {
		t.Fatalf("revoke audit rows = %d", n)
	}

	// A disabled admin: 403 account_disabled on the admin API with a still-valid token.
	ownerID, owner := env.user("owner", "owner")
	_ = ownerID
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+adminID.String()+"/disable", owner, ""), 200, "owner disables admin")
	r = env.do(http.MethodGet, "/api/admin/users", admin, "")
	if r.code != http.StatusForbidden || r.errCode() != "account_disabled" {
		t.Fatalf("disabled admin: %d %s", r.code, r.body)
	}
}

func (env *adminEnv) createInvite(token, body string) (id, raw string) {
	env.t.Helper()
	r := env.do(http.MethodPost, "/api/admin/invites", token, body)
	env.expect(r, 201, "create invite "+body)
	var out struct {
		Invite struct {
			ID             string `json:"id"`
			Status         string `json:"status"`
			CreatedByEmail string `json:"createdByEmail"`
		} `json:"invite"`
		Token string `json:"token"`
		Link  string `json:"link"`
	}
	if err := json.Unmarshal([]byte(r.body), &out); err != nil {
		env.t.Fatal(err)
	}
	if out.Token == "" || out.Link != env.cfg.FrontendOrigin+"/register#invite="+out.Token || out.Invite.Status != "active" || out.Invite.CreatedByEmail == "" {
		env.t.Fatalf("created invite: %s", r.body)
	}
	return out.Invite.ID, out.Token
}

func (env *adminEnv) register(email, token string) apiResp {
	return env.do(http.MethodPost, "/api/auth/register", "",
		fmt.Sprintf(`{"email":%q,"password":%q,"inviteToken":%q,"acceptTerms":true}`, email, dbTestPassword, token))
}

// TestDBInviteMisuse: wrong e-mail, used up, expired, revoked and unknown invites are refused;
// a valid one bypasses the allowlist ("none" here), gives the invite's role, and is audited.
func TestDBInviteMisuse(t *testing.T) {
	env := newAdminEnv(t)
	adminID, admin := env.user("admin", "admin")
	_, owner := env.user("owner", "owner")

	// Plain sign-up is closed (allowlist "none").
	env.expect(env.do(http.MethodPost, "/api/auth/register", "", fmt.Sprintf(`{"email":%q,"password":%q,"acceptTerms":true}`, env.email("plain"), dbTestPassword)), 403, "closed")

	// Bound to one e-mail.
	boundID, bound := env.createInvite(admin, fmt.Sprintf(`{"email":%q,"days":3,"note":"cousin"}`, strings.ToUpper(env.email("bound"))))
	r := env.checkInvite(bound)
	env.expect(r, 200, "check")
	if !strings.Contains(r.body, `"emailBound":true`) || strings.Contains(r.body, env.email("bound")) {
		t.Fatalf("check must mask the e-mail: %s", r.body)
	}
	r = env.register(env.email("other"), bound)
	if r.code != 403 || r.errCode() != "invite_email_mismatch" {
		t.Fatalf("wrong e-mail: %d %s", r.code, r.body)
	}
	env.expect(env.register(env.email("bound"), bound), 201, "right e-mail")
	r = env.register(env.email("bound2"), bound)
	if r.code != 403 || r.errCode() != "invite_invalid" {
		t.Fatalf("used up: %d %s", r.code, r.body)
	}
	env.expect(env.checkInvite(bound), 404, "check used up")
	var newID uuid.UUID
	if err := env.pool.QueryRow(context.Background(), `SELECT id FROM users WHERE email = $1`, env.email("bound")).Scan(&newID); err != nil {
		t.Fatal(err)
	}
	if n := env.audits(service.AuditInviteRedeem, boundID, &newID); n != 1 {
		t.Fatalf("redeem audit rows = %d", n)
	}
	if n := env.audits(service.AuditInviteCreate, boundID, &adminID); n != 1 {
		t.Fatalf("create audit rows = %d", n)
	}

	// Multi-use: exactly max_uses sign-ups, even in parallel.
	_, multi := env.createInvite(admin, `{"maxUses":3}`)
	var wg sync.WaitGroup
	codes := make([]int, 8)
	for i := range codes {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			codes[i] = env.register(env.email(fmt.Sprintf("multi%d", i)), multi).code
		}(i)
	}
	wg.Wait()
	ok := 0
	for _, c := range codes {
		if c == 201 {
			ok++
		} else if c != 403 {
			t.Fatalf("parallel sign-up: %v", codes)
		}
	}
	if ok != 3 {
		t.Fatalf("%d sign-ups on a 3-use invite: %v", ok, codes)
	}

	// Expired.
	expID, expired := env.createInvite(admin, `{}`)
	if _, err := env.pool.Exec(context.Background(), `UPDATE invites SET expires_at = now() - interval '1 minute' WHERE id = $1`, expID); err != nil {
		t.Fatal(err)
	}
	r = env.register(env.email("late"), expired)
	if r.code != 403 || r.errCode() != "invite_invalid" {
		t.Fatalf("expired: %d %s", r.code, r.body)
	}

	// Revoked (audited), and revoking twice is a 404.
	revID, revoked := env.createInvite(admin, `{}`)
	env.expect(env.do(http.MethodDelete, "/api/admin/invites/"+revID, admin, ""), 204, "revoke")
	env.expect(env.do(http.MethodDelete, "/api/admin/invites/"+revID, admin, ""), 404, "revoke again")
	if n := env.audits(service.AuditInviteRevoke, revID, &adminID); n != 1 {
		t.Fatalf("revoke audit rows = %d", n)
	}
	r = env.register(env.email("revoked"), revoked)
	if r.code != 403 || r.errCode() != "invite_invalid" {
		t.Fatalf("revoked: %d %s", r.code, r.body)
	}

	// Unknown / garbage tokens.
	for _, tok := range []string{"nope", strings.Repeat("a", 64), "' OR 1=1 --"} {
		r = env.register(env.email("guess"), tok)
		if r.code != 403 || r.errCode() != "invite_invalid" {
			t.Fatalf("token %q: %d %s", tok, r.code, r.body)
		}
	}
	env.expect(env.checkInvite("nope"), 404, "check unknown")
	env.expect(env.do(http.MethodPost, "/api/admin/invites", admin, `{"days":365}`), 400, "too long")
	env.expect(env.do(http.MethodPost, "/api/admin/invites", admin, `{"maxUses":100000}`), 400, "too many uses")
	env.expect(env.do(http.MethodPost, "/api/admin/invites", admin, `{"email":"not an email"}`), 400, "bad e-mail")
	env.expect(env.do(http.MethodPost, "/api/admin/invites", admin, `{"role":"owner"}`), 400, "owner invite")

	// The owner may invite an admin (bound, single use); the account starts as admin.
	env.expect(env.do(http.MethodPost, "/api/admin/invites", owner, `{"role":"admin"}`), 400, "admin invite needs an e-mail")
	_, adminInv := env.createInvite(owner, fmt.Sprintf(`{"role":"admin","email":%q}`, env.email("newadmin")))
	env.expect(env.register(env.email("newadmin"), adminInv), 201, "admin invite")
	var naID uuid.UUID
	_ = env.pool.QueryRow(context.Background(), `SELECT id FROM users WHERE email = $1`, env.email("newadmin")).Scan(&naID)
	if role, _ := env.role(naID); role != "admin" {
		t.Fatalf("admin invite gave %s", role)
	}
	// Revoking an admin invite needs the owner, like creating one.
	pendingID, _ := env.createInvite(owner, fmt.Sprintf(`{"role":"admin","email":%q}`, env.email("admin2")))
	r = env.do(http.MethodDelete, "/api/admin/invites/"+pendingID, admin, "")
	if r.code != 403 || r.errCode() != "forbidden" {
		t.Fatalf("admin revokes an admin invite: %d %s", r.code, r.body)
	}
	env.expect(env.do(http.MethodDelete, "/api/admin/invites/"+pendingID, owner, ""), 204, "owner revokes an admin invite")

	// Invite audit rows hold user ids and masked e-mails only, never a full address.
	var plain int
	if err := env.pool.QueryRow(context.Background(),
		`SELECT count(*) FROM audit_log WHERE target_type = 'invite' AND (detail::text LIKE '%' || $1 || '%' OR detail::text LIKE '%' || $2 || '%' OR detail::text LIKE '%' || $3 || '%')`,
		env.email("bound"), env.email("newadmin"), env.email("admin2")).Scan(&plain); err != nil {
		t.Fatal(err)
	}
	if plain != 0 {
		t.Fatalf("%d invite audit rows contain a plain e-mail", plain)
	}

	// No token ever lands in the audit log.
	var leaks int
	if err := env.pool.QueryRow(context.Background(),
		`SELECT count(*) FROM audit_log WHERE detail::text LIKE '%' || $1 || '%' OR detail::text LIKE '%' || $2 || '%'`,
		bound, multi).Scan(&leaks); err != nil {
		t.Fatal(err)
	}
	if leaks != 0 {
		t.Fatalf("%d audit rows contain an invite token", leaks)
	}
	// The audit API lists the invite rows for an admin.
	r = env.do(http.MethodGet, "/api/admin/audit?targetType=invite&targetId="+boundID, admin, "")
	env.expect(r, 200, "audit list")
	if !strings.Contains(r.body, `"action":"invite.create"`) || !strings.Contains(r.body, `"action":"invite.redeem"`) {
		t.Fatalf("audit list: %s", r.body)
	}
	// Invite list shows statuses, never tokens.
	r = env.do(http.MethodGet, "/api/admin/invites", admin, "")
	env.expect(r, 200, "invite list")
	if strings.Contains(r.body, bound) || strings.Contains(r.body, "token") {
		t.Fatalf("invite list leaks tokens: %s", r.body)
	}
	for _, st := range []string{`"status":"used"`, `"status":"expired"`, `"status":"revoked"`} {
		if !strings.Contains(r.body, st) {
			t.Fatalf("invite list has no %s: %s", st, r.body)
		}
	}
}

// TestDBAdminStatsAndMe: the stats answer and /auth/me carries the role.
func TestDBAdminStatsAndMe(t *testing.T) {
	env := newAdminEnv(t)
	_, admin := env.user("admin", "admin")
	_, learner := env.user("learner", "learner")
	r := env.do(http.MethodGet, "/api/admin/stats", admin, "")
	env.expect(r, 200, "stats")
	for _, k := range []string{"usersTotal", "admins", "disabled", "new7d", "active7d", "attemptsToday", "attempts7d", "lessons7d"} {
		if !strings.Contains(r.body, `"`+k+`"`) {
			t.Fatalf("stats has no %s: %s", k, r.body)
		}
	}
	r = env.do(http.MethodGet, "/api/auth/me", learner, "")
	env.expect(r, 200, "me")
	if !strings.Contains(r.body, `"role":"learner"`) {
		t.Fatalf("me: %s", r.body)
	}
	r = env.do(http.MethodGet, "/api/auth/me", admin, "")
	if !strings.Contains(r.body, `"role":"admin"`) {
		t.Fatalf("me: %s", r.body)
	}
}

// checkInvite is POST /api/auth/invite/check with the token in the body.
func (env *adminEnv) checkInvite(token string) apiResp {
	return env.do(http.MethodPost, "/api/auth/invite/check", "", fmt.Sprintf(`{"token":%q}`, token))
}
