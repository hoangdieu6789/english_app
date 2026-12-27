package service

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
)

// Business rules that used to live in the handlers (CODE-09).

func TestCanDeleteLesson(t *testing.T) {
	me, other := uuid.New(), uuid.New()
	ptr := func(u uuid.UUID) *uuid.UUID { return &u }
	cases := []struct {
		name string
		l    domain.Lesson
		want bool
	}{
		{"own lesson", domain.Lesson{OwnerID: ptr(me), Status: domain.LessonReady}, true},
		{"own lesson still making", domain.Lesson{OwnerID: ptr(me), CreatedBy: ptr(me), Status: domain.LessonPending}, true},
		{"someone else's", domain.Lesson{OwnerID: ptr(other), Status: domain.LessonReady}, false},
		{"shared lesson", domain.Lesson{Status: domain.LessonReady}, false},
		{"shared AI lesson I asked for, ready", domain.Lesson{CreatedBy: ptr(me), Status: domain.LessonReady}, false},
		{"shared AI lesson I asked for, pending", domain.Lesson{CreatedBy: ptr(me), Status: domain.LessonPending}, false},
		{"shared AI lesson I asked for, failed", domain.Lesson{CreatedBy: ptr(me), Status: domain.LessonFailed}, true},
		{"failed AI lesson someone else asked for", domain.Lesson{CreatedBy: ptr(other), Status: domain.LessonFailed}, false},
	}
	for _, tc := range cases {
		// The old handler expression, kept here to prove the rule did not change.
		l := tc.l
		old := (l.OwnerID != nil && *l.OwnerID == me) || (l.CreatedBy != nil && *l.CreatedBy == me && l.Status == domain.LessonFailed)
		if got := CanDeleteLesson(&l, me); got != tc.want || got != old {
			t.Errorf("%s: got %v, want %v (old handler rule %v)", tc.name, got, tc.want, old)
		}
	}
}

type failingQuestionRepo struct{ *fakeQuestionRepo }

func (failingQuestionRepo) Get(context.Context, uuid.UUID) (*domain.QuestionSet, error) {
	return nil, errors.New("db down")
}

func TestCheckSetForTask(t *testing.T) {
	ctx := context.Background()
	repo := newFakeQuestionRepo()
	_, _ = repo.Insert(ctx, domain.QuestionSet{Kind: domain.QuestionKindPart1, Topic: "Home"})
	_, _ = repo.Insert(ctx, domain.QuestionSet{Kind: domain.QuestionKindCueCard, Topic: "A trip"})
	part1, cue := repo.sets[0].ID, repo.sets[1].ID
	svc := NewIeltsQuestionService(repo, nil)
	cases := []struct {
		id   uuid.UUID
		task string
		want error
	}{
		{part1, "part1", nil},
		{cue, "part2", nil},
		{cue, "part3", nil},
		{cue, "part1", ErrQuestionSetForTask},
		{part1, "part2", ErrQuestionSetForTask},
		{uuid.New(), "part1", ErrQuestionSetForTask},
		{part1, TaskShadowing, ErrQuestionSetNeedsPart},
		{part1, "full_test", ErrQuestionSetNeedsPart},
	}
	for _, tc := range cases {
		if err := svc.CheckSetForTask(ctx, tc.id, tc.task); !errors.Is(err, tc.want) || (tc.want == nil && err != nil) {
			t.Errorf("%s %s: got %v, want %v", tc.id, tc.task, err, tc.want)
		}
	}
	// The texts are the API's 400 messages.
	if ErrQuestionSetNeedsPart.Error() != "questionSetId needs taskType part1, part2 or part3" ||
		ErrQuestionSetForTask.Error() != "unknown questionSetId for this taskType" {
		t.Fatal("question set messages changed")
	}
	err := NewIeltsQuestionService(failingQuestionRepo{repo}, nil).CheckSetForTask(ctx, part1, "part1")
	if err == nil || errors.Is(err, ErrQuestionSetForTask) || errors.Is(err, ErrQuestionSetNeedsPart) {
		t.Fatalf("a repository error must stay an internal error, got %v", err)
	}
}

func TestSingleWordResult(t *testing.T) {
	ph := []domain.PhonemeScore{{Phoneme: "k", Score: 90}}
	cases := []struct {
		name     string
		res      ScoreResult
		score    float32
		phonemes int
	}{
		{"first word", ScoreResult{OverallScore: 50, WordScores: []domain.WordScore{{AccuracyScore: 80, Phonemes: ph}}}, 80, 1},
		{"omitted word is 0", ScoreResult{OverallScore: 50, WordScores: []domain.WordScore{{AccuracyScore: 70, ErrorType: "omission", Phonemes: ph}}}, 0, 1},
		{"no words: overall", ScoreResult{OverallScore: 42, PhonemeScores: ph}, 42, 1},
		{"no phonemes: empty list", ScoreResult{OverallScore: 42}, 42, 0},
	}
	for _, tc := range cases {
		got := singleWordResult(&tc.res)
		if got.Score != tc.score || got.Phonemes == nil || len(got.Phonemes) != tc.phonemes {
			t.Errorf("%s: got %+v", tc.name, got)
		}
	}
	if WordAccuracy(domain.WordScore{AccuracyScore: 60, ErrorType: "mispronunciation"}) != 60 {
		t.Fatal("a mispronounced word keeps its accuracy")
	}
}

func TestNotebookErrorKinds(t *testing.T) {
	if !errors.Is(ErrSentenceInput, ErrNotebookInput) || ErrSentenceInput.Error() != "invalid notebook entry: sentence" {
		t.Fatalf("ErrSentenceInput = %q", ErrSentenceInput)
	}
	cause := errors.New("llm down")
	wrapped := fmt.Errorf("%w: %w", ErrSentenceGrading, cause)
	if !errors.Is(wrapped, ErrSentenceGrading) || !errors.Is(wrapped, cause) || wrapped.Error() != "grade sentence: llm down" {
		t.Fatalf("grading error = %q", wrapped)
	}
	svc := &NotebookService{}
	if _, err := svc.GradeSentence(context.Background(), uuid.New(), uuid.New(), "en", "too short"); !errors.Is(err, ErrSentenceInput) {
		t.Fatalf("a 2-word sentence: got %v", err)
	}
}

func TestIsNewBestAndPassed(t *testing.T) {
	for _, tc := range []struct {
		best, score int
		want        bool
	}{{10, 10, true}, {12, 10, false}, {0, 0, false}} {
		if got := IsNewBest(tc.best, tc.score); got != tc.want {
			t.Errorf("IsNewBest(%d, %d) = %v", tc.best, tc.score, got)
		}
	}
	for q, want := range map[int]bool{1: false, 2: false, 3: true, 5: true} {
		if got := (&ReviewResult{Quality: q}).Passed(); got != want {
			t.Errorf("quality %d passed = %v", q, got)
		}
	}
}
