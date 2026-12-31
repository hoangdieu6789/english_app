package service

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"golang.org/x/sync/errgroup"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository"
)

const (
	// The chart adapts to how long the learner has practised: day by day for the first
	// progressDays days, then week by week for at most progressWeeks weeks (the UI picks).
	progressWeeks    = 10 // weeks fetched, including the current one
	progressDays     = 14 // days fetched, including today
	progressListRows = 5  // hardest phonemes and weak words shown
)

type ProgressService struct {
	repo repository.ProgressRepository
	now  func() time.Time
}

func NewProgressService(repo repository.ProgressRepository) *ProgressService {
	return &ProgressService{repo: repo, now: time.Now}
}

// Summary returns the learner's progress, with days and weeks in loc.
func (s *ProgressService) Summary(ctx context.Context, userID uuid.UUID, loc *time.Location) (*domain.ProgressSummary, error) {
	today := dateIn(s.now(), loc)
	monday := today.AddDate(0, 0, -((int(today.Weekday()) + 6) % 7))
	weeksSince := monday.AddDate(0, 0, -7*(progressWeeks-1))
	daysSince := today.AddDate(0, 0, -(progressDays - 1))

	// The two reads are independent: run them at the same time.
	var sum *domain.ProgressSummary
	var days []time.Time
	g, gctx := errgroup.WithContext(ctx)
	g.Go(func() (err error) {
		if sum, err = s.repo.Summary(gctx, userID, loc.String(), weeksSince, daysSince, progressListRows); err != nil {
			return fmt.Errorf("progress summary: %w", err)
		}
		return nil
	})
	g.Go(func() (err error) {
		if days, err = s.repo.ActiveDayList(gctx, userID, loc.String()); err != nil {
			return fmt.Errorf("progress active days: %w", err)
		}
		return nil
	})
	if err := g.Wait(); err != nil {
		return nil, err
	}
	sum.ActiveDays = len(days)
	if len(days) > 0 {
		sum.FirstDay = days[len(days)-1] // newest first; capped at 400 days, enough for the chart
	}
	sum.Streak = Streak(days, today)
	return sum, nil
}

// ProgressHeader is the header's part of the summary: the same Streak and Last30Days band.
type ProgressHeader struct {
	Streak int
	Band   float32 // 30-day IELTS band, 0 when none
	Banded int     // IELTS attempts behind Band
}

// Header returns the streak and the 30-day band of Summary with two cheap reads (run at the
// same time) instead of the whole summary: the app header shows them on every page.
func (s *ProgressService) Header(ctx context.Context, userID uuid.UUID, loc *time.Location) (*ProgressHeader, error) {
	today := dateIn(s.now(), loc)
	var days []time.Time
	h := &ProgressHeader{}
	g, gctx := errgroup.WithContext(ctx)
	g.Go(func() (err error) {
		if days, err = s.repo.ActiveDayList(gctx, userID, loc.String()); err != nil {
			return fmt.Errorf("progress active days: %w", err)
		}
		return nil
	})
	g.Go(func() (err error) {
		if h.Band, h.Banded, err = s.repo.Band30(gctx, userID); err != nil {
			return fmt.Errorf("progress band: %w", err)
		}
		return nil
	})
	if err := g.Wait(); err != nil {
		return nil, err
	}
	h.Streak = Streak(days, today)
	return h, nil
}

// Streak counts consecutive days with practice, newest first. It ends today, or yesterday
// when the learner has not practised yet today (the streak is not lost until the day ends).
func Streak(daysDesc []time.Time, today time.Time) int {
	if len(daysDesc) == 0 {
		return 0
	}
	want := today
	if !sameDate(daysDesc[0], today) {
		want = today.AddDate(0, 0, -1)
	}
	n := 0
	for _, d := range daysDesc {
		if !sameDate(d, want) {
			break
		}
		n++
		want = want.AddDate(0, 0, -1)
	}
	return n
}

// dateIn returns midnight of t's calendar date in loc, as a UTC date value (like DB dates).
func dateIn(t time.Time, loc *time.Location) time.Time {
	y, m, d := t.In(loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

func sameDate(a, b time.Time) bool {
	ay, am, ad := a.Date()
	by, bm, bd := b.Date()
	return ay == by && am == bm && ad == bd
}
