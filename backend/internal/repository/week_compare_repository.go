package repository

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository/sqlcgen"
)

// WeekCompareRepository reads this week against last week in one query (ProgressWeekCompare).
type WeekCompareRepository interface {
	// WeekCompare totals attempts in [thisStart, now) and [lastStart, lastEnd).
	WeekCompare(ctx context.Context, userID uuid.UUID, lastStart, thisStart, lastEnd time.Time) (domain.WeekTotals, domain.WeekTotals, error)
}

type weekCompareRepository struct {
	q *sqlcgen.Queries
}

func NewWeekCompareRepository(pool *pgxpool.Pool) WeekCompareRepository {
	return &weekCompareRepository{q: sqlcgen.New(pool)}
}

func (r *weekCompareRepository) WeekCompare(ctx context.Context, userID uuid.UUID, lastStart, thisStart, lastEnd time.Time) (domain.WeekTotals, domain.WeekTotals, error) {
	ts := func(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }
	row, err := r.q.ProgressWeekCompare(ctx, sqlcgen.ProgressWeekCompareParams{
		UserID: userID, LastStart: ts(lastStart), ThisStart: ts(thisStart), LastEnd: ts(lastEnd),
	})
	if err != nil {
		return domain.WeekTotals{}, domain.WeekTotals{}, err
	}
	this := domain.WeekTotals{
		Attempts: int(row.ThisAttempts), SpeakingSeconds: int(row.ThisSeconds),
		Accuracy: row.ThisAccuracy, Band: row.ThisBand, Banded: int(row.ThisBanded),
	}
	last := domain.WeekTotals{
		Attempts: int(row.LastAttempts), SpeakingSeconds: int(row.LastSeconds),
		Accuracy: row.LastAccuracy, Band: row.LastBand, Banded: int(row.LastBanded),
	}
	return this, last, nil
}
