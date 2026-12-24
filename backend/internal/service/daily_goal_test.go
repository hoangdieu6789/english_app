package service

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
)

type memDailyGoals struct {
	saved map[uuid.UUID]int
	calls int
}

func (m *memDailyGoals) UpdateDailyGoal(_ context.Context, id uuid.UUID, goal int) error {
	m.calls++
	if m.saved == nil {
		m.saved = map[uuid.UUID]int{}
	}
	m.saved[id] = goal
	return nil
}

func TestDailyGoalSetValidates(t *testing.T) {
	repo := &memDailyGoals{}
	svc := NewDailyGoalService(repo)
	uid := uuid.New()
	for _, bad := range []int{-1, 0, 4, 51, 100} {
		if err := svc.Set(context.Background(), uid, bad); !errors.Is(err, ErrInvalidDailyGoal) {
			t.Errorf("Set(%d) = %v, want ErrInvalidDailyGoal", bad, err)
		}
	}
	if repo.calls != 0 {
		t.Fatalf("invalid goals reached the repository %d times", repo.calls)
	}
	for _, ok := range []int{5, 10, 20, 30, 50} {
		if err := svc.Set(context.Background(), uid, ok); err != nil {
			t.Fatalf("Set(%d) = %v", ok, err)
		}
		if repo.saved[uid] != ok {
			t.Fatalf("saved %d, want %d", repo.saved[uid], ok)
		}
	}
}

func TestDailyGoalOrDefault(t *testing.T) {
	cases := map[int]int{0: 10, 4: 10, 5: 5, 20: 20, 50: 50, 51: 10}
	for in, want := range cases {
		if got := DailyGoalOrDefault(in); got != want {
			t.Errorf("DailyGoalOrDefault(%d) = %d, want %d", in, got, want)
		}
	}
}
