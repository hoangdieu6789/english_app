package service

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand/v2"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/safego"
)

const (
	recentSentenceHistoryLimit = 30
	// One LLM call fills the queue with a batch; a background refill starts when it runs low,
	// so the learner almost never waits for the LLM.
	sentenceBatchSize   = 10
	sentenceRefillBelow = 3
	sentenceRefillTTL   = 2 * time.Minute
)

// A new learner's first sentences come from this fixed list, so the first Shadowing sentence
// shows at once instead of after a ~17 s LLM batch. The LLM refills the queue in the
// background when it runs low.
//
// starterGlossLang is the language of the glosses in practice_sentence_starters.json.
const starterGlossLang = "vi"

//go:embed practice_sentence_starters.json
var starterSentencesJSON []byte

func loadStarterSentences(minWords int) []GeneratedSentence {
	var all []GeneratedSentence
	if err := json.Unmarshal(starterSentencesJSON, &all); err != nil {
		panic(fmt.Sprintf("practice_sentence_starters.json: %v", err))
	}
	out := all[:0]
	for _, s := range all {
		if countWords(s.Text) >= minWords {
			out = append(out, s)
		}
	}
	return out
}

// ErrSentenceAIBusy means the queue was empty, the LLM failed and no built-in sentence was
// available. The handler answers 503 "try again later".
var ErrSentenceAIBusy = errors.New("practice sentence: AI busy and no built-in sentence")

type PracticeSentenceService struct {
	generator SentenceGenerator
	repo      repository.PracticeSentenceRepository
	minWords  int                 // rubric Pronunciation needs this many words (rubric.yaml min_words)
	starters  []GeneratedSentence // first queue of a new learner (no LLM call)

	fillLocks sync.Map // userID -> *sync.Mutex: one LLM batch per user at a time
	refilling sync.Map // userID -> struct{}: at most one background refill goroutine per user
	wg        sync.WaitGroup
	// budget (optional) counts each LLM batch under the per-user daily AI kill switch
	// (ai_total, AI_DAILY_LIMIT_PER_USER), not under a plan metric: over it the learner gets
	// built-in sentences instead of another paid call.
	budget AIBudget
}

// AIBudget takes one unit of the per-user daily AI kill switch for a server-side LLM call;
// release gives it back when the call failed. EntitlementService implements it.
type AIBudget interface {
	ReserveKillSwitch(ctx context.Context, userID uuid.UUID) (release func(), err error)
}

// UseAIBudget counts the LLM batches under b (nil = not counted).
func (s *PracticeSentenceService) UseAIBudget(b AIBudget) { s.budget = b }

func NewPracticeSentenceService(generator SentenceGenerator, repo repository.PracticeSentenceRepository, minWords int) *PracticeSentenceService {
	return &PracticeSentenceService{generator: generator, repo: repo, minWords: minWords, starters: loadStarterSentences(minWords)}
}

// NextSentence returns the next queued sentence. Only an empty queue (first use) waits for
// the LLM; otherwise the sentence comes from the database and the queue is topped up in the
// background.
// The gloss is returned only when it is in lang (sentences queued before the learner changed
// language keep their old gloss, which is hidden).
func (s *PracticeSentenceService) NextSentence(ctx context.Context, userID uuid.UUID, lang string) (*domain.PracticeSentence, error) {
	lang = i18n.Normalize(lang)
	sentence, err := s.repo.ClaimNext(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("claim queued sentence: %w", err)
	}
	if sentence == nil {
		// Waits for a background refill that is already running instead of paying for a second batch.
		if err := s.fillBelow(ctx, userID, 1, lang); err != nil {
			if !errors.Is(err, errGenerateSentences) {
				return nil, err
			}
			// The LLM is down or rate-limited: queue one built-in sentence so practice goes on.
			log.Printf("practice sentences: %v; using a built-in sentence", err)
			if ferr := s.queueStarterFallback(ctx, userID, lang); ferr != nil {
				return nil, ferr
			}
		}
		if sentence, err = s.repo.ClaimNext(ctx, userID); err != nil {
			return nil, fmt.Errorf("claim queued sentence: %w", err)
		}
		if sentence == nil {
			return nil, fmt.Errorf("sentence queue still empty after generating")
		}
	}

	if n, err := s.repo.CountQueued(ctx, userID); err == nil && n < sentenceRefillBelow {
		s.refillAsync(userID, lang)
	}
	if sentence.GlossLang != lang {
		sentence.Gloss = s.starterGloss(sentence.Text, lang) // "" unless a starter glossed in lang
	}
	return sentence, nil
}

func (s *PracticeSentenceService) refillAsync(userID uuid.UUID, lang string) {
	if _, busy := s.refilling.LoadOrStore(userID, struct{}{}); busy {
		return
	}
	s.wg.Add(1)
	safego.Go(nil, "practice sentence refill", func() {
		defer s.wg.Done()
		defer s.refilling.Delete(userID)
		ctx, cancel := context.WithTimeout(context.Background(), sentenceRefillTTL)
		defer cancel()
		if err := s.fillBelow(ctx, userID, sentenceRefillBelow, lang); err != nil {
			log.Printf("practice sentences: background refill: %v", err)
		}
	})
}

// Wait blocks until the background refills have finished (graceful shutdown).
func (s *PracticeSentenceService) Wait() { s.wg.Wait() }

// fillBelow generates one batch if fewer than min sentences are queued. Calls for the same
// user run one at a time, and each re-checks the queue after waiting.
func (s *PracticeSentenceService) fillBelow(ctx context.Context, userID uuid.UUID, min int, lang string) error {
	l, _ := s.fillLocks.LoadOrStore(userID, &sync.Mutex{})
	mu := l.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()

	n, err := s.repo.CountQueued(ctx, userID)
	if err != nil {
		return fmt.Errorf("count queued sentences: %w", err)
	}
	if n >= min {
		return nil
	}
	recent, err := s.repo.ListRecentTexts(ctx, userID, recentSentenceHistoryLimit)
	if err != nil {
		return fmt.Errorf("list recent sentences: %w", err)
	}
	if len(recent) == 0 && len(s.starters) > 0 {
		// A new learner: the fixed starter list, no LLM wait.
		for _, g := range s.starters {
			gloss := g.Gloss // the starters are glossed in Vietnamese only
			if lang != starterGlossLang {
				gloss = ""
			}
			if _, err := s.repo.Create(ctx, userID, g.Text, g.Phonetic, gloss, lang); err != nil {
				return fmt.Errorf("save starter sentence: %w", err)
			}
		}
		return nil
	}
	release := func() {}
	if s.budget != nil {
		r, err := s.budget.ReserveKillSwitch(ctx, userID)
		if err != nil {
			// Over the daily AI kill switch (or the counter failed): no paid call; the caller
			// falls back to a built-in sentence.
			return fmt.Errorf("%w: %w", errGenerateSentences, err)
		}
		release = r
	}
	batch, err := s.generator.GenerateBatch(ctx, recent, sentenceBatchSize, s.minWords, lang)
	if err != nil {
		release()
		return fmt.Errorf("%w: %w", errGenerateSentences, err)
	}
	for _, g := range batch {
		if _, err := s.repo.Create(ctx, userID, g.Text, g.Phonetic, g.Gloss, lang); err != nil {
			return fmt.Errorf("save generated sentence: %w", err)
		}
	}
	return nil
}

var errGenerateSentences = errors.New("generate sentences")

// queueStarterFallback queues one built-in sentence, preferring one the learner has not seen
// recently, else the one seen longest ago (so the same sentence never comes twice in a row
// while there are two or more). It returns ErrSentenceAIBusy when there are no built-in
// sentences.
func (s *PracticeSentenceService) queueStarterFallback(ctx context.Context, userID uuid.UUID, lang string) error {
	if len(s.starters) == 0 {
		return ErrSentenceAIBusy
	}
	recent, err := s.repo.ListRecentTexts(ctx, userID, recentSentenceHistoryLimit)
	if err != nil {
		return fmt.Errorf("list recent sentences: %w", err)
	}
	seenAt := make(map[string]int, len(recent)) // text -> position in recent (0 = newest)
	for i, t := range recent {
		if _, ok := seenAt[t]; !ok {
			seenAt[t] = i
		}
	}
	candidates := make([]GeneratedSentence, 0, len(s.starters))
	for _, g := range s.starters {
		if _, ok := seenAt[g.Text]; !ok {
			candidates = append(candidates, g)
		}
	}
	if len(candidates) == 0 {
		// All seen lately: a repeat beats an error, but never the sentence just shown. The
		// starter seen longest ago comes back.
		oldest := -1
		for _, g := range s.starters {
			switch at := seenAt[g.Text]; {
			case at > oldest:
				oldest, candidates = at, []GeneratedSentence{g}
			case at == oldest:
				candidates = append(candidates, g)
			}
		}
	}
	g := candidates[rand.IntN(len(candidates))]
	gloss := g.Gloss
	if lang != starterGlossLang {
		gloss = ""
	}
	if _, err := s.repo.Create(ctx, userID, g.Text, g.Phonetic, gloss, lang); err != nil {
		return fmt.Errorf("save fallback sentence: %w", err)
	}
	return nil
}

func countWords(s string) int { return len(strings.Fields(s)) }

// starterGloss returns the built-in gloss of a starter sentence when lang is the starters'
// gloss language, else "".
func (s *PracticeSentenceService) starterGloss(text, lang string) string {
	if lang != starterGlossLang {
		return ""
	}
	for _, g := range s.starters {
		if g.Text == text {
			return g.Gloss
		}
	}
	return ""
}
