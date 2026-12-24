package service

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository"
)

// WeekCompareService compares this week so far with the same span of last week. A fair
// comparison on any day: on Wednesday noon it is Monday–Wednesday noon against Monday–
// Wednesday noon of last week, not three days against seven.
type WeekCompareService struct {
	repo repository.WeekCompareRepository
	now  func() time.Time
}

func NewWeekCompareService(repo repository.WeekCompareRepository) *WeekCompareService {
	return &WeekCompareService{repo: repo, now: time.Now}
}

// WeekBounds returns, in loc: last Monday 00:00, this Monday 00:00 and the same wall-clock
// moment one week before now (time.Date normalises, so DST changes keep local times).
func WeekBounds(now time.Time, loc *time.Location) (lastStart, thisStart, lastEnd time.Time) {
	n := now.In(loc)
	y, m, d := n.Date()
	back := (int(n.Weekday()) + 6) % 7 // days since Monday
	thisStart = time.Date(y, m, d-back, 0, 0, 0, 0, loc)
	lastStart = time.Date(y, m, d-back-7, 0, 0, 0, 0, loc)
	lastEnd = time.Date(y, m, d-7, n.Hour(), n.Minute(), n.Second(), n.Nanosecond(), loc)
	return lastStart, thisStart, lastEnd
}

// Compare returns the learner's week comparison, with weeks in loc.
func (s *WeekCompareService) Compare(ctx context.Context, userID uuid.UUID, loc *time.Location) (*domain.WeekCompare, error) {
	lastStart, thisStart, lastEnd := WeekBounds(s.now(), loc)
	this, last, err := s.repo.WeekCompare(ctx, userID, lastStart, thisStart, lastEnd)
	if err != nil {
		return nil, fmt.Errorf("week compare: %w", err)
	}
	return &domain.WeekCompare{
		ThisStart: dateIn(thisStart, loc),
		LastStart: dateIn(lastStart, loc),
		This:      this,
		Last:      last,
	}, nil
}
