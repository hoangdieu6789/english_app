package repository

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/repository/sqlcgen"
)

// TokenCleanupRepository deletes auth tokens nobody can use any more.
type TokenCleanupRepository interface {
	// DeleteStaleRefreshTokens deletes refresh tokens that expired or were revoked more than
	// keep ago and returns how many it deleted.
	DeleteStaleRefreshTokens(ctx context.Context, keep time.Duration) (int64, error)
	// DeleteStaleResetTokens deletes password reset tokens used or expired more than keep ago.
	DeleteStaleResetTokens(ctx context.Context, keep time.Duration) (int64, error)
}

type tokenCleanupRepository struct {
	q *sqlcgen.Queries
}

func NewTokenCleanupRepository(pool *pgxpool.Pool) TokenCleanupRepository {
	return &tokenCleanupRepository{q: sqlcgen.New(pool)}
}

func (r *tokenCleanupRepository) DeleteStaleRefreshTokens(ctx context.Context, keep time.Duration) (int64, error) {
	return r.q.DeleteStaleRefreshTokens(ctx, keep.Seconds())
}

func (r *tokenCleanupRepository) DeleteStaleResetTokens(ctx context.Context, keep time.Duration) (int64, error) {
	return r.q.DeleteStalePasswordResetTokens(ctx, keep.Seconds())
}
