package repository

import (
	"context"
	"errors"
	"testing"
	"time"

	"englishapp/backend/internal/repository/sqlcgen"
)

func TestWithTxRollsBackOnError(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	uid := testUser(t, pool)
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM refresh_tokens WHERE user_id = $1`, uid) })
	boom := errors.New("boom")
	err := WithTx(ctx, pool, func(q *sqlcgen.Queries) error {
		if _, err := (&refreshTokenRepository{q: q}).Create(ctx, uid, "h-rollback", time.Now().Add(time.Hour), true); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v, want boom", err)
	}
	if _, err := NewRefreshTokenRepository(pool).GetByHash(ctx, "h-rollback"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("the insert must be rolled back: %v", err)
	}
	if err := NewAuthTxRunner(pool).InTx(ctx, func(r AuthRepos) error {
		_, err := r.RefreshTokens.Create(ctx, uid, "h-commit", time.Now().Add(time.Hour), true)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	rt, err := NewRefreshTokenRepository(pool).Rotate(ctx, "h-commit")
	if err != nil || !rt.Rotated || rt.RevokedAt == nil {
		t.Fatalf("committed token: %+v %v", rt, err)
	}
	if _, err := NewRefreshTokenRepository(pool).Rotate(ctx, "h-commit"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second rotate: %v", err)
	}
}
