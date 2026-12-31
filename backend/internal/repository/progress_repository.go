package repository

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository/sqlcgen"
)

// summaryParallelQueries is how many Summary queries run at the same time. The pool is
// small (10 connections, see cmd/api), so one Summary call does not take all of it.
const summaryParallelQueries = 4

// ProgressRepository reads a learner's practice history. tz is an IANA time zone name,
// already validated by the caller.
type ProgressRepository interface {
	// Summary fills everything except Streak (computed by the service from ActiveDayList).
	// weeksSince / daysSince: first local week (Monday) and first local day of the chart series.
	Summary(ctx context.Context, userID uuid.UUID, tz string, weeksSince, daysSince time.Time, maxRows int) (*domain.ProgressSummary, error)
	// ActiveDayList returns the local dates with at least one attempt, newest first.
	ActiveDayList(ctx context.Context, userID uuid.UUID, tz string) ([]time.Time, error)
	// Band30 is Summary's Last30Days.Band and Banded alone (the header chip), one query.
	Band30(ctx context.Context, userID uuid.UUID) (band float32, banded int, err error)
}

type progressRepository struct {
	q *sqlcgen.Queries
}

func NewProgressRepository(pool *pgxpool.Pool) ProgressRepository {
	return &progressRepository{q: sqlcgen.New(pool)}
}

func (r *progressRepository) ActiveDayList(ctx context.Context, userID uuid.UUID, tz string) ([]time.Time, error) {
	days, err := r.q.ProgressActiveDays(ctx, sqlcgen.ProgressActiveDaysParams{Tz: tz, UserID: userID})
	if err != nil {
		return nil, err
	}
	out := make([]time.Time, 0, len(days))
	for _, d := range days {
		if d.Valid {
			out = append(out, d.Time)
		}
	}
	return out, nil
}

func (r *progressRepository) Band30(ctx context.Context, userID uuid.UUID) (float32, int, error) {
	row, err := r.q.ProgressBand30(ctx, userID)
	if err != nil {
		return 0, 0, err
	}
	return row.Band30d, int(row.Banded30d), nil
}

// Summary runs its queries at the same time (independent reads, summaryParallelQueries at
// once); the first error cancels the others.
func (r *progressRepository) Summary(ctx context.Context, userID uuid.UUID, tz string, weeksSince, daysSince time.Time, maxRows int) (*domain.ProgressSummary, error) {
	var (
		totals   sqlcgen.ProgressTotalsRow
		weeks    []sqlcgen.ProgressWeeklyRow
		daily    []sqlcgen.ProgressDailyRow
		phonemes []sqlcgen.ProgressHardPhonemesRow
		criteria []sqlcgen.ProgressCriteriaRow
		tasks    []sqlcgen.ProgressByTaskRow
		graders  []sqlcgen.ProgressGradersRow
		secs     int32
		words    []sqlcgen.ProgressWeakWordsRow
	)
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(summaryParallelQueries)
	run := func(name string, query func() error) {
		g.Go(func() error {
			if err := query(); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			return nil
		})
	}
	run("totals", func() (err error) {
		totals, err = r.q.ProgressTotals(gctx, sqlcgen.ProgressTotalsParams{Tz: tz, UserID: userID})
		return err
	})
	run("weekly", func() (err error) {
		weeks, err = r.q.ProgressWeekly(gctx, sqlcgen.ProgressWeeklyParams{
			Tz: tz, UserID: userID, Since: pgtype.Date{Time: weeksSince, Valid: true},
		})
		return err
	})
	run("daily", func() (err error) {
		daily, err = r.q.ProgressDaily(gctx, sqlcgen.ProgressDailyParams{
			Tz: tz, UserID: userID, Since: pgtype.Date{Time: daysSince, Valid: true},
		})
		return err
	})
	run("phonemes", func() (err error) {
		phonemes, err = r.q.ProgressHardPhonemes(gctx, sqlcgen.ProgressHardPhonemesParams{UserID: userID, MaxRows: int32(maxRows)})
		return err
	})
	run("criteria", func() (err error) {
		criteria, err = r.q.ProgressCriteria(gctx, userID)
		return err
	})
	run("by task", func() (err error) {
		tasks, err = r.q.ProgressByTask(gctx, userID)
		return err
	})
	run("graders", func() (err error) {
		graders, err = r.q.ProgressGraders(gctx, userID)
		return err
	})
	run("speaking time", func() (err error) {
		secs, err = r.q.ProgressSpeakingSecondsToday(gctx, sqlcgen.ProgressSpeakingSecondsTodayParams{UserID: userID, Tz: tz})
		return err
	})
	run("weak words", func() (err error) {
		words, err = r.q.ProgressWeakWords(gctx, sqlcgen.ProgressWeakWordsParams{UserID: userID, MaxRows: int32(maxRows)})
		return err
	})
	if err := g.Wait(); err != nil {
		return nil, err
	}

	s := &domain.ProgressSummary{
		Attempts:      int(totals.Attempts),
		AttemptsToday: int(totals.AttemptsToday),
		Last30Days: domain.PeriodStats{
			Attempts: int(totals.Attempts30d),
			Accuracy: totals.Accuracy30d,
			Fluency:  totals.Fluency30d,
			Band:     totals.Band30d,
			Banded:   int(totals.Banded30d),
		},
		Days:                 []domain.WeekStats{},
		Weeks:                []domain.WeekStats{},
		HardPhonemes:         []domain.PhonemeStats{},
		Criteria:             []domain.CriterionStats{},
		ByTask:               []domain.TaskStats{},
		Graders:              []domain.GraderStats{},
		WeakWords:            []domain.WordStats{},
		SpeakingSecondsToday: int(secs),
	}
	for _, d := range daily {
		s.Days = append(s.Days, domain.WeekStats{
			Start: d.Day.Time, Attempts: int(d.Attempts), Accuracy: d.Accuracy, Fluency: d.Fluency, Band: d.Band,
		})
	}
	for _, w := range weeks {
		s.Weeks = append(s.Weeks, domain.WeekStats{
			Start: w.Week.Time, Attempts: int(w.Attempts), Accuracy: w.Accuracy, Fluency: w.Fluency, Band: w.Band,
		})
	}
	for _, p := range phonemes {
		s.HardPhonemes = append(s.HardPhonemes, domain.PhonemeStats{Phoneme: p.Phoneme, Score: p.Score, Samples: int(p.Samples)})
	}
	for _, c := range criteria {
		s.Criteria = append(s.Criteria, domain.CriterionStats{Criterion: c.Criterion, Band: c.Band, Samples: int(c.Samples)})
	}
	for _, t := range tasks {
		s.ByTask = append(s.ByTask, domain.TaskStats{TaskType: t.TaskType, Attempts: int(t.Attempts), AvgBand: t.AvgBand, BestBand: t.BestBand})
	}
	for _, gr := range graders {
		s.Graders = append(s.Graders, domain.GraderStats{Provider: gr.Provider, Model: gr.Model, Attempts: int(gr.Attempts)})
	}
	for _, w := range words {
		s.WeakWords = append(s.WeakWords, domain.WordStats{Word: w.Word, Score: w.Score, Times: int(w.Times)})
	}
	return s, nil
}
