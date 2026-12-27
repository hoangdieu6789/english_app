package repository

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/repository/sqlcgen"
)

// WithTx runs fn with queries bound to one transaction. It commits when fn returns nil and
// rolls back when fn returns an error or panics (the panic goes on).
func WithTx(ctx context.Context, pool *pgxpool.Pool, fn func(q *sqlcgen.Queries) error) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		return fn(sqlcgen.New(pool).WithTx(tx))
	})
}

// AuthRepos are the repositories of the auth flows, all on the same connection.
type AuthRepos struct {
	Users         UserRepository
	RefreshTokens RefreshTokenRepository
	Resets        PasswordResetRepository
}

// AuthTxRunner runs multi-step auth writes (refresh rotation, password reset) in one
// transaction, so a failure half-way leaves nothing half-done.
type AuthTxRunner interface {
	InTx(ctx context.Context, fn func(r AuthRepos) error) error
}

type authTxRunner struct{ pool *pgxpool.Pool }

func NewAuthTxRunner(pool *pgxpool.Pool) AuthTxRunner { return authTxRunner{pool: pool} }

func (a authTxRunner) InTx(ctx context.Context, fn func(r AuthRepos) error) error {
	return WithTx(ctx, a.pool, func(q *sqlcgen.Queries) error {
		return fn(AuthRepos{
			Users:         &userRepository{q: q},
			RefreshTokens: &refreshTokenRepository{q: q},
			Resets:        &passwordResetRepository{q: q},
		})
	})
}
