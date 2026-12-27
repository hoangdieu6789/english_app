package handler

// Security review fixes, against a real Postgres (see admin_db_test.go): invite tokens never
// reach the access or error log, the audit log is append-only in the database, a demoted
// admin's in-flight action fails, and two set-owner runs cannot both make an owner.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

// TestDBInviteTokenNeverLogged: the whole invite flow (create, check, sign up, plus a token
// sent the old way in the path and in a query) through the real router with the real access
// logger and error handler; neither log contains the token.
func TestDBInviteTokenNeverLogged(t *testing.T) {
	env := newAdminEnv(t)
	var access, errLog bytes.Buffer
	env.e.Use(middleware.AccessLog(&access))
	env.e.HTTPErrorHandler = middleware.ErrorHandler(env.e, log.New(&errLog, "", 0))
	_, admin := env.user("admin", "admin")

	_, token := env.createInvite(admin, `{"maxUses":2}`)
	env.expect(env.checkInvite(token), 200, "check")
	env.expect(env.register(env.email("logged"), token), 201, "sign-up")
	// Old-style and hand-made requests that put the token in the URL: no route, still logged.
	env.do(http.MethodGet, "/api/auth/invite/"+token, "", "")
	env.do(http.MethodGet, "/register?invite="+token, "", "")
	env.do(http.MethodGet, "/api/admin/invites?token="+token, admin, "")
	// The check route only takes POST with a body; GET with the token is gone.
	if r := env.do(http.MethodGet, "/api/auth/invite/check", "", ""); r.code != http.StatusMethodNotAllowed && r.code != http.StatusNotFound {
		t.Fatalf("GET check: %d", r.code)
	}

	for name, out := range map[string]string{"access": access.String(), "error": errLog.String()} {
		if strings.Contains(strings.ToLower(out), token) {
			t.Fatalf("%s log contains the invite token:\n%s", name, out)
		}
	}
	if !strings.Contains(access.String(), `"uri":"/api/auth/invite/[redacted]"`) {
		t.Fatalf("access log has no redacted invite path:\n%s", access.String())
	}
	if lines := strings.Count(access.String(), "\n"); lines < 7 {
		t.Fatalf("only %d access lines:\n%s", lines, access.String())
	}
}

// TestDBAuditLogAppendOnly: the trigger refuses UPDATE, DELETE and TRUNCATE; deleting the
// actor's account still works (actor_id becomes NULL, the row stays).
func TestDBAuditLogAppendOnly(t *testing.T) {
	env := newAdminEnv(t)
	adminID, admin := env.user("admin", "admin")
	learnerID, _ := env.user("learner", "learner")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+learnerID.String()+"/revoke-sessions", admin, ""), 204, "audited action")
	var id int64
	if err := env.pool.QueryRow(context.Background(),
		`SELECT id FROM audit_log WHERE actor_id = $1 AND target_id = $2`, adminID, learnerID.String()).Scan(&id); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, q := range []string{
		`UPDATE audit_log SET action = 'user.enable' WHERE id = $1`,
		`UPDATE audit_log SET detail = '{}' WHERE id = $1`,
		`UPDATE audit_log SET actor_id = gen_random_uuid() WHERE id = $1`,
		`UPDATE audit_log SET actor_id = NULL, action = 'x' WHERE id = $1`,
		// Only the foreign key's own ON DELETE SET NULL may clear the actor, not the app.
		`UPDATE audit_log SET actor_id = NULL WHERE id = $1`,
		`DELETE FROM audit_log WHERE id = $1`,
	} {
		if _, err := env.pool.Exec(ctx, q, id); err == nil || !strings.Contains(err.Error(), "append-only") {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if _, err := env.pool.Exec(ctx, `TRUNCATE audit_log`); err == nil || !strings.Contains(err.Error(), "append-only") {
		t.Fatalf("TRUNCATE: %v", err)
	}
	// The actor's account is deleted: ON DELETE SET NULL is the one allowed change.
	if _, err := env.pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, adminID); err != nil {
		t.Fatalf("delete the actor's account: %v", err)
	}
	var actor *uuid.UUID
	var action string
	if err := env.pool.QueryRow(ctx, `SELECT actor_id, action FROM audit_log WHERE id = $1`, id).Scan(&actor, &action); err != nil {
		t.Fatal(err)
	}
	if actor != nil || action != service.AuditUserRevoke {
		t.Fatalf("after account deletion: actor=%v action=%s", actor, action)
	}
}

// TestDBDemotedAdminInFlight: the route middleware let the request through as admin, then the
// admin was demoted (or disabled) before the service ran: every admin write re-reads the
// actor in its transaction and refuses.
func TestDBDemotedAdminInFlight(t *testing.T) {
	env := newAdminEnv(t)
	adminID, _ := env.user("admin", "admin")
	learnerID, _ := env.user("learner", "learner")
	svc := service.NewAdminService(repository.NewAdminRepository(env.pool), repository.NewAdminTxRunner(env.pool), env.cfg)
	ctx := context.Background()
	stale := service.Actor{ID: adminID, Role: rbac.Admin} // what the middleware saw

	if _, err := env.pool.Exec(ctx, `UPDATE users SET role = 'learner' WHERE id = $1`, adminID); err != nil {
		t.Fatal(err)
	}
	checks := map[string]error{
		"disable":         svc.SetDisabled(ctx, stale, learnerID, true, ""),
		"revoke sessions": svc.RevokeSessions(ctx, stale, learnerID),
		"revoke invite":   svc.RevokeInvite(ctx, stale, uuid.New()),
	}
	_, err := svc.CreateInvite(ctx, stale, service.InviteInput{})
	checks["create invite"] = err
	for name, err := range checks {
		if !errors.Is(err, service.ErrOutranked) {
			t.Errorf("demoted admin, %s: %v", name, err)
		}
	}
	// Disabled instead of demoted: same.
	if _, err := env.pool.Exec(ctx, `UPDATE users SET role = 'admin', disabled_at = now() WHERE id = $1`, adminID); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetDisabled(ctx, stale, learnerID, true, ""); !errors.Is(err, service.ErrOutranked) {
		t.Errorf("disabled admin: %v", err)
	}
	// An owner demoted to admin (by SQL) loses role changes at once, with a stale owner Actor.
	if _, err := env.pool.Exec(ctx, `UPDATE users SET disabled_at = NULL WHERE id = $1`, adminID); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetRole(ctx, service.Actor{ID: adminID, Role: rbac.Owner}, learnerID, rbac.Admin, ""); !errors.Is(err, service.ErrOutranked) {
		t.Errorf("stale owner actor: %v", err)
	}
	var disabled bool
	_ = env.pool.QueryRow(ctx, `SELECT disabled_at IS NOT NULL FROM users WHERE id = $1`, learnerID).Scan(&disabled)
	if disabled {
		t.Fatal("the learner was disabled by a demoted admin")
	}
}

// TestDBSetOwnerRace: two `api set-owner` runs for different accounts at the same moment.
// Deterministic: run A has made its owner but not committed yet, so run B's ListOwners sees
// nobody; B's UPDATE then waits on users_one_owner and fails when A commits. Without the
// unique index B would also succeed (two owners).
func TestDBSetOwnerRace(t *testing.T) {
	env := newAdminEnv(t)
	ctx := context.Background()
	var n int
	if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM users WHERE role = 'owner'`).Scan(&n); err != nil || n != 0 {
		t.Skipf("the test database already has an owner (%d, %v)", n, err)
	}
	svc := service.NewAdminService(repository.NewAdminRepository(env.pool), repository.NewAdminTxRunner(env.pool), env.cfg)
	aID, _ := env.user("runa", "learner")
	env.user("runb", "learner")

	txA, err := env.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = txA.Rollback(ctx) }()
	if _, err := txA.Exec(ctx, `UPDATE users SET role = 'owner' WHERE id = $1`, aID); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := svc.SetOwner(ctx, env.email("runb"))
		done <- err
	}()
	// Let B reach its UPDATE (it blocks on the index entry A holds), then commit A.
	waitForLockWait(t, env)
	if err := txA.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, service.ErrOwnerExists) || !strings.Contains(err.Error(), "same moment") {
		t.Fatalf("run B: %v", err)
	}
	if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM users WHERE role = 'owner'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("%d owners (%v)", n, err)
	}
	// A third run later sees the owner and is refused by the plain check.
	env.user("runc", "learner")
	if _, err := svc.SetOwner(ctx, env.email("runc")); !errors.Is(err, service.ErrOwnerExists) {
		t.Fatalf("run C: %v", err)
	}
}

// waitForLockWait waits until some backend is blocked on a lock (B's UPDATE).
func waitForLockWait(t *testing.T, env *adminEnv) {
	t.Helper()
	for i := 0; i < 200; i++ {
		var waiting int
		_ = env.pool.QueryRow(context.Background(),
			`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`).Scan(&waiting)
		if waiting > 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("run B never blocked on the owner index")
}

// TestDBSetOwnerParallel: many runs at once, exactly one owner.
func TestDBSetOwnerParallel(t *testing.T) {
	env := newAdminEnv(t)
	var n int
	if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM users WHERE role = 'owner'`).Scan(&n); err != nil || n != 0 {
		t.Skipf("the test database already has an owner (%d, %v)", n, err)
	}
	svc := service.NewAdminService(repository.NewAdminRepository(env.pool), repository.NewAdminTxRunner(env.pool), env.cfg)
	const runs = 6
	emails := make([]string, runs)
	for i := range emails {
		emails[i] = env.email(fmt.Sprintf("cand%d", i))
		env.user(fmt.Sprintf("cand%d", i), "learner")
	}
	var wg sync.WaitGroup
	errs := make([]error, runs)
	for i := range emails {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, errs[i] = svc.SetOwner(context.Background(), emails[i])
		}(i)
	}
	wg.Wait()
	won := 0
	for _, err := range errs {
		switch {
		case err == nil:
			won++
		case errors.Is(err, service.ErrOwnerExists):
		default:
			t.Fatalf("set-owner: %v", err)
		}
	}
	if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM users WHERE role = 'owner'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if won != 1 || n != 1 {
		t.Fatalf("%d runs won, %d owners: %v", won, n, errs)
	}
}

// TestDBCreatedInviteHasCreator: the create-invite answer names the creator (as the list does).
func TestDBCreatedInviteHasCreator(t *testing.T) {
	env := newAdminEnv(t)
	_, admin := env.user("admin", "admin")
	r := env.do(http.MethodPost, "/api/admin/invites", admin, `{}`)
	env.expect(r, 201, "create")
	var out struct {
		Invite struct {
			CreatedByEmail string `json:"createdByEmail"`
		} `json:"invite"`
	}
	_ = json.Unmarshal([]byte(r.body), &out)
	if out.Invite.CreatedByEmail != env.email("admin") {
		t.Fatalf("createdByEmail = %q", out.Invite.CreatedByEmail)
	}
}
