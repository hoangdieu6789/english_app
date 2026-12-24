package service

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
)

func TestWeekBounds(t *testing.T) {
	vn, err := time.LoadLocation("Asia/Ho_Chi_Minh")
	if err != nil {
		t.Fatal(err)
	}
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name                          string
		now                           time.Time
		loc                           *time.Location
		lastStart, thisStart, lastEnd string // RFC 3339 in loc
	}{
		{
			// Tuesday 2026-11-03 18:30 UTC is already Wednesday 01:30 in Vietnam.
			name: "learner's day, not UTC", now: time.Date(2026, 11, 3, 18, 30, 0, 0, time.UTC), loc: vn,
			lastStart: "2026-10-26T00:00:00+07:00", thisStart: "2026-11-02T00:00:00+07:00", lastEnd: "2026-10-28T01:30:00+07:00",
		},
		{
			name: "Monday morning: this week has just begun", now: time.Date(2026, 11, 2, 1, 0, 0, 0, vn), loc: vn,
			lastStart: "2026-10-26T00:00:00+07:00", thisStart: "2026-11-02T00:00:00+07:00", lastEnd: "2026-10-26T01:00:00+07:00",
		},
		{
			name: "Sunday night: almost two full weeks", now: time.Date(2026, 11, 8, 23, 59, 0, 0, vn), loc: vn,
			lastStart: "2026-10-26T00:00:00+07:00", thisStart: "2026-11-02T00:00:00+07:00", lastEnd: "2026-11-01T23:59:00+07:00",
		},
		{
			// US clocks went back on Sunday 2026-11-01: the local wall clock is kept.
			name: "across a DST change", now: time.Date(2026, 11, 4, 9, 0, 0, 0, ny), loc: ny,
			lastStart: "2026-10-26T00:00:00-04:00", thisStart: "2026-11-02T00:00:00-05:00", lastEnd: "2026-10-28T09:00:00-04:00",
		},
	}
	for _, c := range cases {
		ls, ts, le := WeekBounds(c.now, c.loc)
		got := [3]string{ls.Format(time.RFC3339), ts.Format(time.RFC3339), le.Format(time.RFC3339)}
		want := [3]string{c.lastStart, c.thisStart, c.lastEnd}
		if got != want {
			t.Errorf("%s: got %v, want %v", c.name, got, want)
		}
		if !(ls.Before(le) && !le.After(ts)) {
			t.Errorf("%s: bounds out of order: %v", c.name, got)
		}
	}
}

type fakeWeekRepo struct {
	lastStart, thisStart, lastEnd time.Time
	this, last                    domain.WeekTotals
}

func (f *fakeWeekRepo) WeekCompare(_ context.Context, _ uuid.UUID, lastStart, thisStart, lastEnd time.Time) (domain.WeekTotals, domain.WeekTotals, error) {
	f.lastStart, f.thisStart, f.lastEnd = lastStart, thisStart, lastEnd
	return f.this, f.last, nil
}

func TestWeekCompareService(t *testing.T) {
	vn, _ := time.LoadLocation("Asia/Ho_Chi_Minh")
	repo := &fakeWeekRepo{this: domain.WeekTotals{Attempts: 4, Accuracy: 81}, last: domain.WeekTotals{Attempts: 2, Accuracy: 75}}
	svc := NewWeekCompareService(repo)
	svc.now = func() time.Time { return time.Date(2026, 11, 3, 18, 30, 0, 0, time.UTC) }
	got, err := svc.Compare(context.Background(), uuid.New(), vn)
	if err != nil {
		t.Fatal(err)
	}
	if got.ThisStart.Format("2006-01-02") != "2026-11-02" || got.LastStart.Format("2006-01-02") != "2026-10-26" {
		t.Fatalf("weeks %v / %v, want Mondays 2026-11-02 / 2026-10-26", got.ThisStart, got.LastStart)
	}
	if got.This.Attempts != 4 || got.Last.Attempts != 2 {
		t.Fatalf("totals not passed through: %+v", got)
	}
	if !repo.thisStart.Equal(time.Date(2026, 11, 1, 17, 0, 0, 0, time.UTC)) {
		t.Fatalf("repo got this week start %v, want Monday 00:00 in Vietnam", repo.thisStart)
	}
}
