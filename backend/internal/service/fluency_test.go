package service

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
)

func TestFillFluency(t *testing.T) {
	raw, err := os.ReadFile("../rubric/examples/azure/rest-sample.json")
	if err != nil {
		t.Fatal(err)
	}
	g := NewSpeakingGrader(loadRubric(t), nil, nil)
	text := "Good morning."
	azure, whisper := TranscriptAzure, TranscriptWhisper

	a := &domain.PronunciationAttempt{AzureResult: raw, RecognizedText: &text, TranscriptSource: &azure}
	g.FillFluency(a)
	if a.Fluency == nil || a.Fluency.Words != 2 || a.Fluency.WordsPerMinute <= 0 || a.Fluency.FillerCount == nil {
		t.Fatalf("azure: %+v", a.Fluency)
	}

	// Old attempts (before transcript_source) were recognised by Azure: fillers count.
	a = &domain.PronunciationAttempt{AzureResult: raw, RecognizedText: &text}
	if g.FillFluency(a); a.Fluency == nil || a.Fluency.FillerCount == nil {
		t.Fatalf("old attempt: %+v", a.Fluency)
	}

	// whisper drops fillers: not measured.
	a = &domain.PronunciationAttempt{AzureResult: raw, RecognizedText: &text, TranscriptSource: &whisper}
	if g.FillFluency(a); a.Fluency == nil || a.Fluency.FillerCount != nil {
		t.Fatalf("whisper: %+v", a.Fluency)
	}

	for _, bad := range [][]byte{nil, []byte("not json")} {
		a = &domain.PronunciationAttempt{AzureResult: bad}
		if g.FillFluency(a); a.Fluency != nil {
			t.Errorf("%q: want nil fluency", bad)
		}
	}
}

func TestSubmitAttemptReturnsFluency(t *testing.T) {
	svc := NewPronunciationService(fakeScorer{raw: firstSampleSegment(t)}, NewSpeakingGrader(loadRubric(t), nil, nil), fakeStorage{}, &fakeRepo{})
	a, err := svc.SubmitAttempt(context.Background(), uuid.New(), []byte("RIFF"), "Good morning.", SpeakingTask{Type: TaskShadowing})
	if err != nil {
		t.Fatal(err)
	}
	if a.Fluency == nil || a.Fluency.Words == 0 {
		t.Fatalf("fluency = %+v", a.Fluency)
	}
}
