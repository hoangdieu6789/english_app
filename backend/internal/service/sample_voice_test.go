package service

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
)

type memSampleVoices struct{ saved []string }

func (m *memSampleVoices) UpdateSampleVoice(_ context.Context, _ uuid.UUID, voice string) error {
	m.saved = append(m.saved, voice)
	return nil
}

func TestSampleVoiceSetValidates(t *testing.T) {
	repo := &memSampleVoices{}
	svc := NewSampleVoiceService(repo)
	uid := uuid.New()
	for _, bad := range []string{"en-US-GuyNeural", "ava", "en-gb-ryanneural", " en-GB-RyanNeural"} {
		if err := svc.Set(context.Background(), uid, bad); !errors.Is(err, ErrInvalidSampleVoice) {
			t.Errorf("Set(%q) = %v, want ErrInvalidSampleVoice", bad, err)
		}
	}
	for _, ok := range append(append([]string{}, SampleVoices...), "") {
		if err := svc.Set(context.Background(), uid, ok); err != nil {
			t.Errorf("Set(%q) = %v", ok, err)
		}
	}
	if len(repo.saved) != len(SampleVoices)+1 {
		t.Fatalf("saved %v, want only the valid voices and \"\"", repo.saved)
	}
}

func TestSampleVoicesAreLessonVoices(t *testing.T) {
	lesson := map[string]bool{}
	for _, v := range append(append([]string{}, TTSVoicesFemale...), TTSVoicesMale...) {
		lesson[v] = true
	}
	for _, v := range SampleVoices {
		if !lesson[v] {
			t.Errorf("%s is not a lesson voice: GET /tts would reject it", v)
		}
	}
	if SampleVoices[0] != TTSDefaultVoice {
		t.Errorf("first sample voice %s, want the default %s", SampleVoices[0], TTSDefaultVoice)
	}
}

func TestSampleVoiceOrDefault(t *testing.T) {
	if got := SampleVoiceOrDefault(""); got != TTSDefaultVoice {
		t.Errorf("empty -> %s", got)
	}
	if got := SampleVoiceOrDefault("en-US-GuyNeural"); got != TTSDefaultVoice {
		t.Errorf("not allowed -> %s", got)
	}
	if got := SampleVoiceOrDefault("en-GB-RyanNeural"); got != "en-GB-RyanNeural" {
		t.Errorf("ryan -> %s", got)
	}
}
