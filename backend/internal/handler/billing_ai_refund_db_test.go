package handler

// SUB-001 P2 re-review S1: AI routes give the learner's unit back when the provider fails.
// Real router + Postgres + real services with an LLM that always fails.

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/domain"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

type failingLLM struct{}

func (failingLLM) Complete(context.Context, string, string) (string, error) {
	return "", errors.New("llm: 503 overloaded") // a plain error: the services type it
}

type failingEnricher struct{}

func (failingEnricher) Enrich(context.Context, []string, map[string]string, string) (map[string]domain.VocabInfo, error) {
	return nil, errors.New("llm: 503 overloaded")
}

func newFailingAIEnv(t *testing.T, llm service.LLMCompleter, enricher service.VocabEnricher) *adminEnv {
	return newBillingAPIEnvWith(t, service.BankConfig{}, func(h *Handlers, pool *pgxpool.Pool) {
		vocab := service.NewVocabService(repository.NewVocabRepository(pool), repository.NewUserRepository(pool), enricher)
		// The word bank this test draws from: seeded here (idempotent), not left behind by
		// another test, so the test also passes on a freshly migrated database.
		if err := vocab.Seed(context.Background()); err != nil {
			t.Fatalf("seed the word bank: %v", err)
		}
		coach := service.NewCoachService(llm, repository.NewCoachRepository(pool), repository.NewPronunciationRepository(pool), vocab)
		h.Coach = NewCoachHandler(coach)
		h.Ielts = NewIeltsHandler(nil, service.NewExaminerService(llm))
		h.Review = NewReviewHandler(nil, vocab)
	})
}

func (env *adminEnv) used(uid any, metric string) int {
	var n int
	_ = env.pool.QueryRow(context.Background(), `SELECT coalesce(sum(used), 0) FROM usage_counters WHERE user_id = $1 AND metric = $2`, uid, metric).Scan(&n)
	return n
}

func TestDBAIRoutesRefundOnProviderFailure(t *testing.T) {
	for _, tc := range []struct {
		name string
		llm  service.LLMCompleter
		enr  service.VocabEnricher
	}{
		{"provider fails", failingLLM{}, failingEnricher{}},
		{"no provider configured", nil, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := newFailingAIEnv(t, tc.llm, tc.enr)
			uid, tok := env.user("ai", "learner")
			calls := []struct{ path, body string }{
				{"/api/coach/sample", `{"taskType":"part1","question":"Do you like music?"}`},
				{"/api/ielts/followup", `{"taskType":"part1","topic":"music","turns":[{"question":"Do you like music?","answer":"Yes I like pop music a lot."}]}`},
				{"/api/review/vocab", `{"count":3}`},
			}
			for _, c := range calls {
				// English: the shared test word bank only has Vietnamese meanings, so the words need
				// the (failing) AI.
				r := env.doReq(http.MethodPost, c.path, tok, "en", c.body)
				if r.code != http.StatusServiceUnavailable {
					t.Fatalf("%s: %d %s, want 503", c.path, r.code, r.body)
				}
			}
			if n := env.used(uid, service.MetricFeedback); n != 0 {
				t.Fatalf("ai_feedback used = %d after failed calls, want 0 (refunded)", n)
			}
		})
	}
}

// The follow-up of a mock test gives its session use back when the provider fails.
func TestDBMockFollowupGivesTheUseBack(t *testing.T) {
	env := newFailingAIEnv(t, failingLLM{}, failingEnricher{})
	uid, tok := env.user("mockfu", "learner")
	ent := service.NewEntitlementService(repository.NewBilling(env.pool), 0, 0)
	sid, _, err := ent.StartMock(context.Background(), uid)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodPost, "/api/ielts/followup", strings.NewReader(`{"taskType":"part1","topic":"music","turns":[{"question":"Do you like music?","answer":"Yes I like pop music a lot."}]}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Mock-Test-Id", sid.String())
	if r := env.doHTTP(req, tok); r.code != http.StatusServiceUnavailable {
		t.Fatalf("follow-up: %d %s", r.code, r.body)
	}
	var uses int
	_ = env.pool.QueryRow(context.Background(), `SELECT uses FROM mock_test_sessions WHERE id = $1`, sid).Scan(&uses)
	if uses != 0 || env.used(uid, service.MetricFeedback) != 0 {
		t.Fatalf("mock uses = %d, ai_feedback = %d after a provider failure, want 0/0", uses, env.used(uid, service.MetricFeedback))
	}
}
