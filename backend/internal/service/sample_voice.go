package service

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"englishapp/backend/internal/repository"
)

// Sample voice: the Azure voice that reads sample sentences for one learner (Practice
// Listen, Listen slowly, chunk practice, the answer coach). The learner picks it in
// Settings. "" (users.sample_voice NULL) means the default voice, TTSDefaultVoice.
//
// The list must match the CHECK in migration 000020 and is a subset of the lesson voices
// that GET /tts accepts (TTSVoicesFemale / TTSVoicesMale).
var SampleVoices = []string{
	"en-US-AvaMultilingualNeural",    // US, female (default)
	"en-US-AndrewMultilingualNeural", // US, male
	"en-GB-SoniaNeural",              // UK, female
	"en-GB-RyanNeural",               // UK, male
}

// ErrInvalidSampleVoice: the voice is not one of SampleVoices.
var ErrInvalidSampleVoice = errors.New("unknown sample voice")

// ValidSampleVoice reports whether v is one of SampleVoices.
func ValidSampleVoice(v string) bool {
	for _, s := range SampleVoices {
		if s == v {
			return true
		}
	}
	return false
}

// SampleVoiceOrDefault returns v, or TTSDefaultVoice when v is empty or not allowed
// (e.g. a voice removed from the list).
func SampleVoiceOrDefault(v string) string {
	if ValidSampleVoice(v) {
		return v
	}
	return TTSDefaultVoice
}

type SampleVoiceService struct {
	repo repository.SampleVoiceRepository
}

func NewSampleVoiceService(repo repository.SampleVoiceRepository) *SampleVoiceService {
	return &SampleVoiceService{repo: repo}
}

// Set saves the learner's sample voice. "" clears it (back to the default voice).
func (s *SampleVoiceService) Set(ctx context.Context, userID uuid.UUID, voice string) error {
	if voice != "" && !ValidSampleVoice(voice) {
		return ErrInvalidSampleVoice
	}
	return s.repo.UpdateSampleVoice(ctx, userID, voice)
}
