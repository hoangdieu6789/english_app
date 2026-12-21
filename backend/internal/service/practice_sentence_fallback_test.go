package service

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
)

// fallbackSentenceRepo is an in-memory PracticeSentenceRepository.
type fallbackSentenceRepo struct {
	mu     sync.Mutex
	queued []*domain.PracticeSentence
	shown  []string // newest last
}

func (r *fallbackSentenceRepo) Create(_ context.Context, userID uuid.UUID, text, phonetic, gloss, glossLang string) (*domain.PracticeSentence, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := &domain.PracticeSentence{ID: uuid.New(), UserID: userID, Text: text, Phonetic: phonetic, Gloss: gloss, GlossLang: glossLang}
	r.queued = append(r.queued, s)
	return s, nil
}

func (r *fallbackSentenceRepo) ClaimNext(_ context.Context, _ uuid.UUID) (*domain.PracticeSentence, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.queued) == 0 {
		return nil, nil
	}
	s := r.queued[0]
	r.queued = r.queued[1:]
	r.shown = append(r.shown, s.Text)
	return s, nil
}

func (r *fallbackSentenceRepo) CountQueued(_ context.Context, _ uuid.UUID) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.queued), nil
}

func (r *fallbackSentenceRepo) ListRecentTexts(_ context.Context, _ uuid.UUID, limit int) ([]string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, q := range r.queued {
		out = append(out, q.Text)
	}
	for i := len(r.shown) - 1; i >= 0; i-- {
		out = append(out, r.shown[i])
	}
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

type failingSentenceGenerator struct{}

func (failingSentenceGenerator) GenerateBatch(context.Context, []string, int, int, string) ([]GeneratedSentence, error) {
	return nil, errors.New("openrouter api returned status 429")
}

func TestNextSentenceFallsBackToStarterWhenLLMFails(t *testing.T) {
	repo := &fallbackSentenceRepo{shown: []string{"An old sentence the learner already practised."}}
	svc := NewPracticeSentenceService(failingSentenceGenerator{}, repo, 0)
	svc.starters = []GeneratedSentence{
		{Text: "Seen starter one.", Gloss: "một"},
		{Text: "Fresh starter two.", Gloss: "hai"},
	}
	repo.shown = append(repo.shown, "Seen starter one.")
	ctx := context.Background()

	got, err := svc.NextSentence(ctx, uuid.New(), "vi")
	if err != nil {
		t.Fatalf("NextSentence: %v", err)
	}
	if got.Text != "Fresh starter two." || got.Gloss != "hai" {
		t.Fatalf("got %q / %q, want the unseen starter with its vi gloss", got.Text, got.Gloss)
	}

	// Every starter seen lately: a repeat is still better than an error.
	got, err = svc.NextSentence(ctx, uuid.New(), "en")
	if err != nil {
		t.Fatalf("NextSentence (all seen): %v", err)
	}
	if got.Text != "Seen starter one." && got.Text != "Fresh starter two." {
		t.Fatalf("got %q, want one of the starters", got.Text)
	}
	if got.Gloss != "" {
		t.Fatalf("gloss %q in en, want none (starters are glossed in vi)", got.Gloss)
	}
	svc.wg.Wait() // background refill (fails again) must finish before the test ends
}

func TestNextSentenceAIBusyWithoutStarters(t *testing.T) {
	repo := &fallbackSentenceRepo{shown: []string{"An old sentence."}}
	svc := NewPracticeSentenceService(failingSentenceGenerator{}, repo, 0)
	svc.starters = nil

	_, err := svc.NextSentence(context.Background(), uuid.New(), "en")
	if !errors.Is(err, ErrSentenceAIBusy) {
		t.Fatalf("err = %v, want ErrSentenceAIBusy", err)
	}
}
