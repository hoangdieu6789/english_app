package service

// GET /api/practice/sentence LLM refills count under the per-user daily AI kill switch
// (ai_total), not under a plan metric (integration review).

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

type countingGenerator struct {
	calls atomic.Int32
	fail  bool
}

func (g *countingGenerator) GenerateBatch(context.Context, []string, int, int, string) ([]GeneratedSentence, error) {
	g.calls.Add(1)
	if g.fail {
		return nil, errors.New("llm down")
	}
	return []GeneratedSentence{{Text: "A brand new generated sentence for you."}, {Text: "Another generated sentence to practise."}}, nil
}

type fakeBudget struct {
	left               int
	reserved, released int
}

func (b *fakeBudget) ReserveKillSwitch(context.Context, uuid.UUID) (func(), error) {
	if b.left <= 0 {
		return nil, &QuotaError{Metric: MetricAITotal, Period: PeriodDay, Cap: true}
	}
	b.left--
	b.reserved++
	return func() { b.released++; b.left++ }, nil
}

func TestPracticeSentenceRefillCountsUnderTheKillSwitch(t *testing.T) {
	ctx := context.Background()
	uid := uuid.New()
	// A learner with history (no starter list): the empty queue needs an LLM batch.
	repo := &fallbackSentenceRepo{shown: []string{"An old sentence the learner already practised."}}
	gen := &countingGenerator{}
	svc := NewPracticeSentenceService(gen, repo, 0)
	svc.starters = []GeneratedSentence{{Text: "Built-in starter sentence."}}
	b := &fakeBudget{left: 1}
	svc.UseAIBudget(b)
	if _, err := svc.NextSentence(ctx, uid, "en"); err != nil {
		t.Fatal(err)
	}
	svc.Wait()
	if gen.calls.Load() != 1 || b.reserved != 1 || b.released != 0 {
		t.Fatalf("first batch: calls %d reserved %d released %d", gen.calls.Load(), b.reserved, b.released)
	}
	// The kill switch is used up: no further paid call; the queue drains, then a built-in
	// sentence is served.
	for i := 0; i < 3; i++ {
		s, err := svc.NextSentence(ctx, uid, "en")
		if err != nil || s == nil {
			t.Fatalf("over the cap: %v %v", s, err)
		}
		svc.Wait()
	}
	if gen.calls.Load() != 1 {
		t.Fatalf("LLM called over the kill switch: %d calls", gen.calls.Load())
	}
	// A failed batch gives its unit back.
	gen2 := &countingGenerator{fail: true}
	svc2 := NewPracticeSentenceService(gen2, &fallbackSentenceRepo{shown: []string{"old"}}, 0)
	svc2.starters = []GeneratedSentence{{Text: "Built-in starter sentence."}}
	b2 := &fakeBudget{left: 5}
	svc2.UseAIBudget(b2)
	if _, err := svc2.NextSentence(ctx, uid, "en"); err != nil {
		t.Fatal(err)
	}
	svc2.Wait()
	if gen2.calls.Load() == 0 || b2.reserved != b2.released {
		t.Fatalf("failed batch: calls %d reserved %d released %d", gen2.calls.Load(), b2.reserved, b2.released)
	}
}

// The real kill switch: ai_total only (no plan metric), refused over AI_DAILY_LIMIT_PER_USER,
// released after a failed call, nothing counted when the cap is off.
func TestDBReserveKillSwitch(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("killsw", "learner")
	capped := NewEntitlementService(env.bill.db, 2, 0)
	capped.SetClock(env.clock)
	rel1, err := capped.ReserveKillSwitch(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := capped.ReserveKillSwitch(ctx, uid); err != nil {
		t.Fatal(err)
	}
	if _, err := capped.ReserveKillSwitch(ctx, uid); !isQuota(err, PeriodDay) {
		t.Fatalf("over the cap: %v", err)
	}
	if env.used(uid, MetricAITotal, PeriodDay) != 2 || env.used(uid, MetricFeedback, PeriodDay) != 0 {
		t.Fatalf("counters: ai_total %d feedback %d", env.used(uid, MetricAITotal, PeriodDay), env.used(uid, MetricFeedback, PeriodDay))
	}
	rel1()
	if env.used(uid, MetricAITotal, PeriodDay) != 1 {
		t.Fatalf("after release: %d", env.used(uid, MetricAITotal, PeriodDay))
	}
	// The next UTC day starts a new count.
	env.set(env.now.Add(24 * time.Hour))
	if _, err := capped.ReserveKillSwitch(ctx, uid); err != nil {
		t.Fatalf("next day: %v", err)
	}
	off := NewEntitlementService(env.bill.db, 0, 0)
	off.SetClock(env.clock)
	other := env.user("killoff", "learner")
	if _, err := off.ReserveKillSwitch(ctx, other); err != nil || env.used(other, MetricAITotal, PeriodDay) != 0 {
		t.Fatalf("cap off: %v %d", err, env.used(other, MetricAITotal, PeriodDay))
	}
	env.disable(other)
	if _, err := capped.ReserveKillSwitch(ctx, other); !errors.Is(err, ErrAccountDisabled) {
		t.Fatalf("disabled: %v", err)
	}
}
