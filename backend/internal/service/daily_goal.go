package service

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"englishapp/backend/internal/repository"
)

// Daily goal for the dashboard ring: recorded answers per day. An answer is one scored
// attempt (a shadowing sentence on Practice or an IELTS speaking answer), the same thing the
// ring and attemptsToday count. Games, review cards, dictation, listening and minimal-pair
// drills do not save attempts, so they do not count.
//
// The streak does not depend on the goal: a day keeps the streak with one attempt. So a
// learner who raises the goal never loses a streak, and old days (when the goal was not
// stored per day) keep their meaning.
const (
	MinDailyGoal     = 5
	MaxDailyGoal     = 50
	DefaultDailyGoal = 10 // users.daily_goal default (migration 000019)
)

// ErrInvalidDailyGoal: the goal is outside MinDailyGoal..MaxDailyGoal.
var ErrInvalidDailyGoal = errors.New("daily goal must be 5-50")

// ValidDailyGoal reports whether n is an allowed daily goal.
func ValidDailyGoal(n int) bool {
	return n >= MinDailyGoal && n <= MaxDailyGoal
}

// DailyGoalOrDefault returns n, or DefaultDailyGoal when n is not an allowed goal (e.g. 0
// from a user value that was never loaded).
func DailyGoalOrDefault(n int) int {
	if ValidDailyGoal(n) {
		return n
	}
	return DefaultDailyGoal
}

type DailyGoalService struct {
	repo repository.DailyGoalRepository
}

func NewDailyGoalService(repo repository.DailyGoalRepository) *DailyGoalService {
	return &DailyGoalService{repo: repo}
}

// Set saves the learner's daily goal.
func (s *DailyGoalService) Set(ctx context.Context, userID uuid.UUID, goal int) error {
	if !ValidDailyGoal(goal) {
		return ErrInvalidDailyGoal
	}
	return s.repo.UpdateDailyGoal(ctx, userID, goal)
}
