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

// ReviewTxRunner runs several review-card writes (the weak words of one attempt) in one
// transaction: all of them are saved or none.
type ReviewTxRunner interface {
	InTx(ctx context.Context, fn func(r ReviewRepository) error) error
}

// VocabTxRunner runs several vocab writes (the new cards of one request) in one transaction.
type VocabTxRunner interface {
	InTx(ctx context.Context, fn func(r VocabRepository) error) error
}

type reviewTxRunner struct{ pool *pgxpool.Pool }

func NewReviewTxRunner(pool *pgxpool.Pool) ReviewTxRunner { return reviewTxRunner{pool: pool} }

func (a reviewTxRunner) InTx(ctx context.Context, fn func(r ReviewRepository) error) error {
	return WithTx(ctx, a.pool, func(q *sqlcgen.Queries) error { return fn(&reviewRepository{q: q}) })
}

type vocabTxRunner struct{ pool *pgxpool.Pool }

func NewVocabTxRunner(pool *pgxpool.Pool) VocabTxRunner { return vocabTxRunner{pool: pool} }

func (a vocabTxRunner) InTx(ctx context.Context, fn func(r VocabRepository) error) error {
	return WithTx(ctx, a.pool, func(q *sqlcgen.Queries) error { return fn(&reviewRepository{q: q}) })
}
