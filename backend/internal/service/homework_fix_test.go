package service

import (
	"errors"
	"testing"
	"time"
)

// TestSeatPremiumRun: Premium ends when the active seat total first drops below
// SeatPremiumMin (round-1 review case: 5 seats for 3 days + 1 seat for 12 months).
func TestSeatPremiumRun(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	d := func(days int) time.Time { return now.AddDate(0, 0, days) }
	for _, tc := range []struct {
		name   string
		grants []seatSpan
		ok     bool
		end    time.Time
	}{
		{"reviewer case", []seatSpan{{1, d(-1), d(365)}, {5, d(-1), d(3)}}, true, d(3)},
		{"under the minimum", []seatSpan{{4, d(-1), d(30)}}, false, time.Time{}},
		{"exactly 5, one grant", []seatSpan{{5, d(-2), d(30)}}, true, d(30)},
		{"stacked: 3+3+3 end at 10/20/30 → below 5 at 20", []seatSpan{{3, d(-1), d(30)}, {3, d(-1), d(10)}, {3, d(-1), d(20)}}, true, d(20)},
		{"10 seats then 2 left", []seatSpan{{10, d(-5), d(7)}, {2, d(-5), d(90)}}, true, d(7)},
	} {
		start, end, ok := seatPremiumRun(tc.grants)
		if ok != tc.ok || !end.Equal(tc.end) {
			t.Errorf("%s: ok %v end %s, want %v %s", tc.name, ok, end, tc.ok, tc.end)
		}
		if ok && start.After(now) {
			t.Errorf("%s: start %s after now", tc.name, start)
		}
	}
}

// TestCleanAssignmentTitle: assignment titles map the class-name rules to their own errors.
func TestCleanAssignmentTitle(t *testing.T) {
	for in, want := range map[string]error{
		"Week 3 – Animals 🐶": nil,
		"":                   ErrAssignmentTitle,
		"   ":                ErrAssignmentTitle,
		"...":                ErrAssignmentTitleBlank,
		"a\u200bb":           ErrAssignmentTitleHidden,
		"x\x00":              ErrAssignmentTitleHidden,
	} {
		if _, err := cleanAssignmentTitle(in); !errors.Is(err, want) && !(err == nil && want == nil) {
			t.Errorf("%q: %v, want %v", in, err, want)
		}
	}
	long := ""
	for i := 0; i < 81; i++ {
		long += "a"
	}
	if _, err := cleanAssignmentTitle(long); !errors.Is(err, ErrAssignmentTitle) {
		t.Errorf("81 chars: %v", err)
	}
}

// TestAutoClosed: closed AssignmentAutoClose after the due date.
func TestAutoClosed(t *testing.T) {
	due := time.Date(2026, 12, 1, 16, 59, 0, 0, time.UTC)
	if autoClosed(due, due.Add(AssignmentAutoClose)) || !autoClosed(due, due.Add(AssignmentAutoClose+time.Second)) {
		t.Fatal("auto-close boundary")
	}
}
