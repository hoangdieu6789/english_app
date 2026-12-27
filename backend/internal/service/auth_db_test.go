package service

// Auth flows against a real Postgres with all migrations applied (skipped unless
// TEST_DATABASE_URL is set; see repository/progress_db_test.go for how to start one).

import (
	"context"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"

	"englishapp/backend/internal/repository"
	"englishapp/backend/pkg/config"
)

func dbAuth(t *testing.T) (*AuthService, *pgxpool.Pool, uuid.UUID) {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	hash, _ := bcrypt.GenerateFromPassword([]byte("OldPassw0rd!"), bcrypt.MinCost)
	var uid uuid.UUID
	if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id`,
		uuid.NewString()+"@test.local", string(hash)).Scan(&uid); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM refresh_tokens WHERE user_id = $1`, uid)
		_, _ = pool.Exec(bg, `DELETE FROM password_reset_tokens WHERE user_id = $1`, uid)
		_, _ = pool.Exec(bg, `DELETE FROM users WHERE id = $1`, uid)
	})
	cfg := &config.Config{JWTAccessSecret: "s", AccessTokenTTL: time.Minute, RefreshTokenTTL: time.Hour}
	svc := NewAuthService(repository.NewUserRepository(pool), repository.NewRefreshTokenRepository(pool), cfg)
	svc.UseTransactions(repository.NewAuthTxRunner(pool))
	svc.EnablePasswordReset(repository.NewPasswordResetRepository(pool), LogMailer{})
	return svc, pool, uid
}

func liveTokens(t *testing.T, pool *pgxpool.Pool, uid uuid.UUID) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL`, uid).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestDBRefreshParallelExactlyOneWins(t *testing.T) {
	svc, pool, uid := dbAuth(t)
	ctx := context.Background()
	for round := 0; round < 20; round++ {
		start, err := svc.issueTokens(ctx, uid, "x@test.local", true)
		if err != nil {
			t.Fatal(err)
		}
		const n = 2
		var wg sync.WaitGroup
		gate := make(chan struct{})
		results := make([]error, n)
		for i := 0; i < n; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				<-gate
				_, results[i] = svc.Refresh(ctx, start.RefreshToken)
			}(i)
		}
		close(gate)
		wg.Wait()
		wins := 0
		for _, err := range results {
			switch {
			case err == nil:
				wins++
			case !errors.Is(err, ErrInvalidRefreshToken):
				t.Fatalf("round %d: unexpected error %v", round, err)
			}
		}
		if wins != 1 {
			t.Fatalf("round %d: %d parallel refreshes won, want exactly 1", round, wins)
		}
	}
	// One live token per round (the winner's); the loser inside the grace period ended nothing.
	if got := liveTokens(t, pool, uid); got != 20 {
		t.Fatalf("live tokens = %d, want 20", got)
	}
}

func TestDBRefreshReuseRevokesFamily(t *testing.T) {
	svc, pool, uid := dbAuth(t)
	ctx := context.Background()
	a, err := svc.issueTokens(ctx, uid, "x@test.local", true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.issueTokens(ctx, uid, "x@test.local", true); err != nil { // another device
		t.Fatal(err)
	}
	if _, err := svc.Refresh(ctx, a.RefreshToken); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Refresh(ctx, a.RefreshToken); !errors.Is(err, ErrInvalidRefreshToken) {
		t.Fatalf("replay inside grace: %v", err)
	}
	if got := liveTokens(t, pool, uid); got != 2 {
		t.Fatalf("live after replay inside grace = %d, want 2", got)
	}
	if _, err := pool.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() - interval '1 hour' WHERE token_hash = $1`,
		hashToken(a.RefreshToken)); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Refresh(ctx, a.RefreshToken); !errors.Is(err, ErrInvalidRefreshToken) {
		t.Fatalf("reuse: %v", err)
	}
	if got := liveTokens(t, pool, uid); got != 0 {
		t.Fatalf("live after reuse = %d, want 0", got)
	}
}

func TestDBRefreshExpiredAndLoggedOut(t *testing.T) {
	svc, pool, uid := dbAuth(t)
	ctx := context.Background()
	a, _ := svc.issueTokens(ctx, uid, "x@test.local", true)
	b, _ := svc.issueTokens(ctx, uid, "x@test.local", true)
	if _, err := pool.Exec(ctx, `UPDATE refresh_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = $1`,
		hashToken(a.RefreshToken)); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Refresh(ctx, a.RefreshToken); !errors.Is(err, ErrInvalidRefreshToken) {
		t.Fatalf("expired: %v", err)
	}
	if err := svc.Logout(ctx, b.RefreshToken); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() - interval '1 hour' WHERE token_hash = $1`,
		hashToken(b.RefreshToken)); err != nil {
		t.Fatal(err)
	}
	c, _ := svc.issueTokens(ctx, uid, "x@test.local", true)
	if _, err := svc.Refresh(ctx, b.RefreshToken); !errors.Is(err, ErrInvalidRefreshToken) {
		t.Fatalf("logged out: %v", err)
	}
	if _, err := svc.Refresh(ctx, c.RefreshToken); err != nil {
		t.Fatalf("a logged-out token must not end other sessions: %v", err)
	}
}

func TestDBResetPasswordIsOneTransaction(t *testing.T) {
	svc, pool, uid := dbAuth(t)
	ctx := context.Background()
	if _, err := svc.issueTokens(ctx, uid, "x@test.local", true); err != nil {
		t.Fatal(err)
	}
	raw := "reset-" + uuid.NewString()
	if err := repository.NewPasswordResetRepository(pool).Create(ctx, uid, hashToken(raw), time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := svc.ResetPassword(ctx, raw, "NewPassw0rd!"); err != nil {
		t.Fatal(err)
	}
	if got := liveTokens(t, pool, uid); got != 0 {
		t.Fatalf("live tokens after reset = %d, want 0", got)
	}
	var hash string
	if err := pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id = $1`, uid).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte("NewPassw0rd!")) != nil {
		t.Fatal("password not changed")
	}
	if err := svc.ResetPassword(ctx, raw, "Other0ne!!"); !errors.Is(err, ErrInvalidResetToken) {
		t.Fatalf("second use: %v", err)
	}
}

// Token clean-up and reuse detection (CODE-22): a rotated token still in the table trips reuse
// detection; one deleted by the clean-up (rotated > RefreshTokenKeep ago) is unknown, so it is
// refused with ErrInvalidRefreshToken (401) and ends no other session.
func TestDBTokenCleanupKeepsReuseDetection(t *testing.T) {
	svc, pool, uid := dbAuth(t)
	ctx := context.Background()
	cleanup := NewTokenCleanup(repository.NewTokenCleanupRepository(pool))
	backdate := func(raw, ago string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() - $2::interval WHERE token_hash = $1`,
			hashToken(raw), ago); err != nil {
			t.Fatal(err)
		}
	}
	present := func(raw string) bool {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM refresh_tokens WHERE token_hash = $1`, hashToken(raw)).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n == 1
	}

	// Expired 8 days ago -> deleted -> replay is a plain 401 that ends no other session.
	old, _ := svc.issueTokens(ctx, uid, "x@test.local", true)
	if _, err := svc.Refresh(ctx, old.RefreshToken); err != nil {
		t.Fatal(err)
	}
	backdate(old.RefreshToken, "8 days")
	if _, err := pool.Exec(ctx, `UPDATE refresh_tokens SET expires_at = now() - interval '8 days' WHERE token_hash = $1`,
		hashToken(old.RefreshToken)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := cleanup.Once(ctx); err != nil {
		t.Fatal(err)
	}
	if present(old.RefreshToken) {
		t.Fatal("token expired 8 days ago must be deleted")
	}
	liveBefore := liveTokens(t, pool, uid)
	if _, err := svc.Refresh(ctx, old.RefreshToken); !errors.Is(err, ErrInvalidRefreshToken) {
		t.Fatalf("deleted token: err = %v, want ErrInvalidRefreshToken", err)
	}
	if got := liveTokens(t, pool, uid); got != liveBefore || got == 0 {
		t.Fatalf("a deleted (unknown) token must end no session: live %d -> %d", liveBefore, got)
	}

	// Rotated 8 days ago but not expired -> kept until it expires -> replay revokes every session.
	recent, _ := svc.issueTokens(ctx, uid, "x@test.local", true)
	if _, err := svc.Refresh(ctx, recent.RefreshToken); err != nil {
		t.Fatal(err)
	}
	backdate(recent.RefreshToken, "8 days")
	if _, _, err := cleanup.Once(ctx); err != nil {
		t.Fatal(err)
	}
	if !present(recent.RefreshToken) {
		t.Fatal("a rotated token must be kept until it expires")
	}
	if _, err := svc.Refresh(ctx, recent.RefreshToken); !errors.Is(err, ErrInvalidRefreshToken) {
		t.Fatalf("reuse: %v", err)
	}
	if got := liveTokens(t, pool, uid); got != 0 {
		t.Fatalf("live after reuse of a kept token = %d, want 0", got)
	}
}
