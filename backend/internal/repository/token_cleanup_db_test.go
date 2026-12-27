package repository

import (
	"context"
	"testing"
	"time"
)

func TestDBTokenCleanupDeletesOnlyStaleTokens(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	uid := testUser(t, pool)
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM refresh_tokens WHERE user_id = $1`, uid)
		_, _ = pool.Exec(bg, `DELETE FROM password_reset_tokens WHERE user_id = $1`, uid)
	})
	// name -> (expires_at offset, revoked_at offset or nil, rotated), relative to now.
	refresh := []struct {
		hash    string
		expires string
		revoked *string
		rotated bool
		keep    bool
	}{
		{"live", "30 days", nil, false, true},
		{"revoked-1h", "29 days", ptr("-1 hour"), false, true},
		{"rotated-31s", "29 days", ptr("-31 seconds"), true, true},
		{"rotated-6d", "20 days", ptr("-6 days"), true, true},
		{"expired-1d", "-1 day", nil, false, true},
		{"revoked-8d", "20 days", ptr("-8 days"), false, false},
		{"rotated-8d", "20 days", ptr("-8 days"), true, false},
		{"expired-8d", "-8 days", nil, false, false},
	}
	for _, r := range refresh {
		if _, err := pool.Exec(ctx, `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, revoked_at, rotated)
			VALUES ($1, $2, now() + $3::interval, now() + $4::interval, $5)`, uid, "cleanup-"+uid.String()+r.hash, r.expires, r.revoked, r.rotated); err != nil {
			t.Fatal(err)
		}
	}
	resets := []struct {
		hash    string
		expires string
		used    *string
		keep    bool
	}{
		{"live", "30 minutes", nil, true},
		{"used-1h", "-30 minutes", ptr("-1 hour"), true},
		{"expired-1h", "-1 hour", nil, true},
		{"used-2d", "-2 days", ptr("-2 days"), false},
		{"expired-2d", "-2 days", nil, false},
	}
	for _, r := range resets {
		if _, err := pool.Exec(ctx, `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at)
			VALUES ($1, $2, now() + $3::interval, now() + $4::interval)`, uid, "cleanup-"+uid.String()+r.hash, r.expires, r.used); err != nil {
			t.Fatal(err)
		}
	}

	repo := NewTokenCleanupRepository(pool)
	nRefresh, err := repo.DeleteStaleRefreshTokens(ctx, 7*24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	nReset, err := repo.DeleteStaleResetTokens(ctx, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	// Other tests share the database, so only this user's rows are checked; the counts are
	// at least this user's stale rows.
	if nRefresh < 3 || nReset < 2 {
		t.Fatalf("deleted %d refresh / %d reset tokens, want at least 3 / 2", nRefresh, nReset)
	}
	for _, r := range refresh {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM refresh_tokens WHERE token_hash = $1`, "cleanup-"+uid.String()+r.hash).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if (n == 1) != r.keep {
			t.Errorf("refresh token %s: present=%v, want %v", r.hash, n == 1, r.keep)
		}
	}
	for _, r := range resets {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM password_reset_tokens WHERE token_hash = $1`, "cleanup-"+uid.String()+r.hash).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if (n == 1) != r.keep {
			t.Errorf("reset token %s: present=%v, want %v", r.hash, n == 1, r.keep)
		}
	}
}

// The dropped tables (migration 000023) must be gone.
func TestDBUnusedTablesDropped(t *testing.T) {
	pool := testPool(t)
	for _, table := range []string{"sessions", "vocab_gaps", "progress_snapshots"} {
		var reg *string
		if err := pool.QueryRow(context.Background(), `SELECT to_regclass($1)::text`, "public."+table).Scan(&reg); err != nil {
			t.Fatal(err)
		}
		if reg != nil {
			t.Errorf("table %s still exists", table)
		}
	}
}

func ptr(s string) *string { return &s }
