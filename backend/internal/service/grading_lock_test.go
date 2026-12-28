package service

import (
	"context"
	"encoding/json"
	"os"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/rubric"
)

// Over the ielts_grading limit the answer is still scored: Pronunciation band + fluency,
// LLM criteria not_assessed with reason plan_limit, no background LLM step, no overall band.
func TestSubmitIELTSGradingLockedIsAPartialResult(t *testing.T) {
	sample, err := os.ReadFile("../rubric/examples/sample-evaluation.json")
	if err != nil {
		t.Fatal(err)
	}
	repo := &fakeRepo{}
	svc := NewPronunciationService(fakeScorer{raw: firstSampleSegment(t)}, NewSpeakingGrader(loadRubric(t), &sourceLLM{reply: string(sample)}, nil), fakeStorage{}, repo)
	var graded atomic.Int32
	a, err := svc.SubmitAttempt(context.Background(), uuid.New(), []byte("RIFF"), "", SpeakingTask{
		Type: "part1", Prompt: "Do you like music?", GradingLocked: true, OnGraded: func(bool) { graded.Add(1) },
	})
	if err != nil {
		t.Fatal(err)
	}
	svc.Wait()
	var res rubric.Result
	if err := json.Unmarshal(a.Rubric, &res); err != nil {
		t.Fatal(err)
	}
	locked := 0
	for _, na := range res.NotAssessed {
		if na.Reason == ReasonPlanLimit {
			locked++
		}
	}
	if a.GradingStatus != domain.GradingDone || a.RubricScore != nil || res.Pronunciation == nil || !res.Pronunciation.Assessed ||
		locked != 3 || len(repo.updates) != 0 || graded.Load() != 0 {
		t.Fatalf("locked: status=%s score=%v pron=%+v locked=%d updates=%d graded=%d", a.GradingStatus, a.RubricScore, res.Pronunciation, locked, len(repo.updates), graded.Load())
	}
}

// OnGraded reports whether the LLM graded the answer, so the unit of a failed grading can be
// given back.
func TestSubmitIELTSOnGradedReportsFailure(t *testing.T) {
	repo := &fakeRepo{}
	svc := NewPronunciationService(fakeScorer{raw: firstSampleSegment(t)}, NewSpeakingGrader(loadRubric(t), failingLLM{}, nil), fakeStorage{}, repo)
	got := make(chan bool, 1)
	if _, err := svc.SubmitAttempt(context.Background(), uuid.New(), []byte("RIFF"), "", SpeakingTask{
		Type: "part3", Prompt: "Why?", OnGraded: func(ok bool) { got <- ok },
	}); err != nil {
		t.Fatal(err)
	}
	svc.Wait()
	select {
	case ok := <-got:
		if ok {
			t.Fatal("OnGraded(true) for a failed LLM")
		}
	default:
		t.Fatal("OnGraded not called")
	}
}
