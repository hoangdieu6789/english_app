package service

import (
	"context"
	"encoding/binary"
	"errors"
	"math"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/repository"
)

func TestWAVSeconds(t *testing.T) {
	near := func(got, want float64) bool { return math.Abs(got-want) < 0.01 }
	if s := WAVSeconds(toneWAV(0, 3)); !near(s, 3) {
		t.Errorf("3 s tone = %.2f s", s)
	}
	// A header that cannot be read: the bytes count as 16 kHz 16-bit mono (minus a header).
	junk := make([]byte, 44+32000*4)
	if s := WAVSeconds(junk); !near(s, 4) {
		t.Errorf("junk = %.2f s, want 4", s)
	}
	if s := WAVSeconds([]byte("RIFF")); s != 0 {
		t.Errorf("tiny junk = %.2f s", s)
	}
	// A header claiming a much higher byte rate cannot shrink the length.
	lying := toneWAV(0, 6)
	fmtOff, _, _, _ := parseWAV(lying)
	binary.LittleEndian.PutUint32(lying[fmtOff+4:], 384000)
	binary.LittleEndian.PutUint16(lying[fmtOff+2:], 8)
	if s := WAVSeconds(lying); !near(s, 6) {
		t.Errorf("lying header = %.2f s, want 6", s)
	}
	// A lower byte rate (8 kHz) is longer than the app format says: the header wins.
	slow := toneWAV(0, 2)
	binary.LittleEndian.PutUint32(slow[fmtOff+4:], 8000)
	if s := WAVSeconds(slow); !near(s, 4) {
		t.Errorf("8 kHz header = %.2f s, want 4", s)
	}
	// A data size larger than the file (recorders write wrong sizes) uses the real bytes.
	big := toneWAV(0, 1)
	binary.LittleEndian.PutUint32(big[40:], 1<<30)
	if s := WAVSeconds(big); !near(s, 1) {
		t.Errorf("wrong data size = %.2f s, want 1", s)
	}
}

// countScorer counts provider calls.
type countScorer struct {
	fakeScorer
	calls *int
}

func (c countScorer) Score(ctx context.Context, wav []byte, ref string) (*ScoreResult, error) {
	*c.calls++
	return c.fakeScorer.Score(ctx, wav, ref)
}

type oneWordReviewRepo struct{ repository.ReviewRepository }

func (oneWordReviewRepo) Get(context.Context, uuid.UUID, uuid.UUID, string) (*domain.ReviewWord, error) {
	return &domain.ReviewWord{Word: "good", Kind: domain.ReviewPronunciation}, nil
}

func (oneWordReviewRepo) UpdateSchedule(context.Context, *domain.ReviewWord) error { return nil }

type oneSentenceRepo struct{ repository.NotebookRepository }

func (oneSentenceRepo) Sentence(context.Context, uuid.UUID, uuid.UUID) (*domain.NotebookSentence, error) {
	return &domain.NotebookSentence{Text: "I turned it down."}, nil
}

func TestAudioCapsCheckTrimmedAudioBeforeAzure(t *testing.T) {
	calls := 0
	svc := NewPronunciationService(countScorer{calls: &calls}, nil, fakeStorage{}, &fakeRepo{})
	ctx := context.Background()

	var tooLong *AudioTooLongError
	if _, err := svc.ScoreWord(ctx, toneWAV(0, 9), "good"); !errors.As(err, &tooLong) || !errors.Is(err, ErrNotDelivered) || tooLong.Max != MaxWordAudioSeconds {
		t.Fatalf("9 s word: %v", err)
	}
	// Silence around the word is trimmed first: 20 s of recording, 2 s of speech.
	if _, err := svc.ScoreWord(ctx, toneWAV(9, 2), "good"); err != nil {
		t.Fatalf("2 s word in 20 s of recording: %v", err)
	}
	if _, err := svc.SubmitAttempt(ctx, [16]byte{}, toneWAV(0, 31), "Good morning.", SpeakingTask{Type: TaskShadowing}); !errors.As(err, &tooLong) || tooLong.Max != MaxShadowingAudioSeconds {
		t.Fatalf("31 s shadowing: %v", err)
	}
	if calls != 1 {
		t.Fatalf("Azure calls = %d, want 1 (refused recordings never reach it)", calls)
	}

	rcalls := 0
	review := &ReviewService{scorer: countScorer{calls: &rcalls}, repo: oneWordReviewRepo{}}
	if _, err := review.Review(ctx, [16]byte{}, [16]byte{}, toneWAV(0, 9), "en"); !errors.As(err, &tooLong) {
		t.Fatalf("9 s review word: %v", err)
	}
	if rcalls != 0 {
		t.Fatalf("review: Azure calls = %d", rcalls)
	}

	ncalls := 0
	nb := &NotebookService{scorer: countScorer{calls: &ncalls}, repo: oneSentenceRepo{}}
	if _, err := nb.Speak(ctx, [16]byte{}, [16]byte{}, toneWAV(0, 21)); !errors.As(err, &tooLong) || tooLong.Max != MaxSentenceAudioSeconds {
		t.Fatalf("21 s notebook sentence: %v", err)
	}
	if ncalls != 0 {
		t.Fatalf("notebook: Azure calls = %d", ncalls)
	}
}

// withDataSize sets the data chunk size field of a toneWAV/buildWAV file (header is 44 bytes).
func withDataSize(wav []byte, size uint32) []byte {
	binary.LittleEndian.PutUint32(wav[40:], size)
	return wav
}

// Review r1: a data chunk size that is too SMALL (0 from a streaming header, or a short size
// with more PCM after it) must not shrink the measured length, and the trim must work on the
// same bytes the measure counted.
func TestWAVSecondsTooSmallDataSize(t *testing.T) {
	near := func(got, want float64) bool { return math.Abs(got-want) < 0.01 }
	if s := WAVSeconds(withDataSize(toneWAV(0, 60), 0)); !near(s, 60) {
		t.Errorf("data size 0 + 60 s PCM = %.2f s, want 60", s)
	}
	if s := WAVSeconds(withDataSize(toneWAV(0, 60), 32000)); !near(s, 60) {
		t.Errorf("data size 1 s + 60 s PCM = %.2f s, want 60", s)
	}
	// A fake chunk header after a short data size still counts: every byte after the data
	// chunk start is measured, because the whole file goes to Azure when the trim keeps it.
	fake := withDataSize(toneWAV(0, 60), 32000)
	copy(fake[44+32000:], "LIST")
	binary.LittleEndian.PutUint32(fake[44+32000+4:], uint32(len(fake)-(44+32000+8)))
	if s := WAVSeconds(fake); s < 59.9 {
		t.Errorf("short size + fake LIST chunk = %.2f s, want >= 60", s)
	}
	// A real trailing chunk after an honest data size keeps the declared audio.
	honest := append(toneWAV(0, 2), []byte("LIST\x04\x00\x00\x00abcd")...)
	if _, _, n, _ := parseWAV(honest); n != 2*32000 {
		t.Errorf("honest data + LIST: data = %d bytes, want %d", n, 2*32000)
	}
	// Size 0 is normalised for the trim too: 1 s silence + 2 s tone + 1 s silence trims to ~2 s.
	tr := TrimSilenceWAV(withDataSize(toneWAV(1, 2), 0))
	if s := WAVSeconds(tr); s < 2 || s > 2.5 {
		t.Errorf("trimmed size-0 file = %.2f s, want ~2", s)
	}
}

func TestAudioCapsRefuseTooSmallDataSizeBeforeAzure(t *testing.T) {
	calls := 0
	svc := NewPronunciationService(countScorer{calls: &calls}, nil, fakeStorage{}, &fakeRepo{})
	ctx := context.Background()
	var tooLong *AudioTooLongError
	for name, wav := range map[string][]byte{
		"data size 0":           withDataSize(toneWAV(0, 60), 0),
		"short size + 60 s PCM": withDataSize(toneWAV(0, 60), 32000),
		"short size + 9 s PCM":  withDataSize(toneWAV(0, 9), 32000),
		"size 0 in 2 s silence": withDataSize(toneWAV(2, 9), 0),
	} {
		if _, err := svc.ScoreWord(ctx, wav, "good"); !errors.As(err, &tooLong) || !errors.Is(err, ErrNotDelivered) {
			t.Errorf("%s: %v, want AudioTooLongError", name, err)
		}
	}
	if _, err := svc.SubmitAttempt(ctx, [16]byte{}, withDataSize(toneWAV(0, 40), 0), "Good morning.", SpeakingTask{Type: TaskShadowing}); !errors.As(err, &tooLong) {
		t.Errorf("shadowing, data size 0: %v", err)
	}
	if _, err := svc.SubmitAttempt(ctx, [16]byte{}, withDataSize(toneWAV(0, 40), 32000), "Good morning.", SpeakingTask{Type: TaskShadowing}); !errors.As(err, &tooLong) {
		t.Errorf("shadowing, short size: %v", err)
	}
	if calls != 0 {
		t.Fatalf("Azure calls = %d, want 0", calls)
	}
}
