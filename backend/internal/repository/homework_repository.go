package repository

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"englishapp/backend/internal/domain"
)

// CLS-002 class assignments and class seats use the Billing data (all sqlc queries on one
// connection or transaction; db/queries/homework.sql and seats.sql). These are the extra
// helpers their services need.

// LockActor re-reads the acting user FOR SHARE inside the transaction (as admin and class
// writes do).
func (b *Billing) LockActor(ctx context.Context, id uuid.UUID) (*domain.User, error) {
	return (&adminRepository{q: b.Queries}).LockActor(ctx, id)
}

// LockAttempt locks one attempt row in the transaction (a homework result and the
// background grading of the same attempt then never miss each other).
func (b *Billing) LockAttempt(ctx context.Context, id uuid.UUID) error {
	_, err := b.Queries.HwLockAttempt(ctx, id)
	return err
}

// LikePattern is a search text for ILIKE ... ESCAPE '\' (empty = NULL: no filter).
func LikePattern(s string) pgtype.Text { return likePattern(s) }
