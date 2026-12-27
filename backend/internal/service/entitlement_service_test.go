package service

import (
	"testing"
	"time"
)

func TestResolvePlanAndBanner(t *testing.T) {
	day := 24 * time.Hour
	t0 := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
	trial := planBlock{plan: PlanTrial, rank: 1, start: t0, end: t0.Add(7 * day), source: "trial"}
	p1 := planBlock{plan: PlanPremium, rank: 2, grace: 3 * day, start: t0.Add(2 * day), end: t0.Add(32 * day), source: "grant"}
	p2 := planBlock{plan: PlanPremium, rank: 2, grace: 3 * day, start: t0.Add(32 * day), end: t0.Add(62 * day), source: "manual_payment"}
	cases := []struct {
		name    string
		blocks  []planBlock
		at      time.Time
		plan    string
		grace   bool
		endsAt  time.Time
		banner  string
		daysBan int
	}{
		{"nothing", nil, t0, PlanFree, false, time.Time{}, "", 0},
		{"trial", []planBlock{trial}, t0.Add(day), PlanTrial, false, t0.Add(7 * day), "", 0},
		{"trial ends soon", []planBlock{trial}, t0.Add(5*day + time.Hour), PlanTrial, false, t0.Add(7 * day), "trial_ends_soon", 2},
		{"trial over: no grace", []planBlock{trial}, t0.Add(7 * day), PlanFree, false, time.Time{}, "", 0},
		{"premium beats trial", []planBlock{trial, p1}, t0.Add(3 * day), PlanPremium, false, t0.Add(32 * day), "", 0},
		{"stacked run end", []planBlock{p1, p2}, t0.Add(10 * day), PlanPremium, false, t0.Add(62 * day), "", 0},
		{"T-3", []planBlock{p1}, t0.Add(29 * day), PlanPremium, false, t0.Add(32 * day), "ends_soon", 3},
		{"grace", []planBlock{p1}, t0.Add(33 * day), PlanPremium, true, t0.Add(32 * day), "grace", 2},
		{"grace over", []planBlock{p1}, t0.Add(35*day + time.Second), PlanFree, false, time.Time{}, "", 0},
		{"trial active, premium in grace", []planBlock{p1, {plan: PlanTrial, rank: 1, start: t0.Add(33 * day), end: t0.Add(40 * day), source: "trial"}}, t0.Add(33 * day), PlanPremium, true, t0.Add(32 * day), "grace", 2},
	}
	for _, c := range cases {
		st := ResolvePlan(c.blocks, c.at)
		if st.Code != c.plan || st.InGrace != c.grace {
			t.Errorf("%s: plan %s grace %t, want %s %t", c.name, st.Code, st.InGrace, c.plan, c.grace)
			continue
		}
		if !c.endsAt.IsZero() && (st.EndsAt == nil || !st.EndsAt.Equal(c.endsAt)) {
			t.Errorf("%s: endsAt %v, want %v", c.name, st.EndsAt, c.endsAt)
		}
		b := RenewalBannerFor(st, c.at)
		switch {
		case c.banner == "" && b != nil:
			t.Errorf("%s: banner %+v, want none", c.name, b)
		case c.banner != "" && (b == nil || b.Kind != c.banner || b.DaysLeft != c.daysBan):
			t.Errorf("%s: banner %+v, want %s %d", c.name, b, c.banner, c.daysBan)
		}
	}
}

func TestCapsAndCosts(t *testing.T) {
	s := &EntitlementService{dayCap: 5, ttsCap: 100}
	// The AI cap is a separate ai_total counter (Reserve), not a cap on each plan limit.
	if l := s.capped(Limit{Metric: MetricSpeech, Period: PeriodDay, Max: 80}); l.Max != 80 {
		t.Fatalf("plan limit changed by the AI cap: %d", l.Max)
	}
	if l := s.capped(Limit{Metric: MetricTTS, Period: PeriodDay, Max: Unlimited}); l.Max != 100 {
		t.Fatalf("tts cap on unlimited: %d", l.Max)
	}
	if l := s.capped(Limit{Metric: MetricLessons, Period: PeriodMonth, Max: 10}); l.Max != 10 {
		t.Fatalf("month not capped: %d", l.Max)
	}
	if l := s.capped(Limit{Metric: MetricTTS, Period: PeriodDay, Max: 300}); l.Max != 100 {
		t.Fatalf("tts cap: %d", l.Max)
	}
	c := DefaultCosts
	if got := c.Cost(MetricSpeech, "seconds", 1, 30); got != 30*11.6 {
		t.Fatalf("speech cost %v", got)
	}
	if got := c.Cost(MetricGrading, "calls", 2, 2); got != 1100 {
		t.Fatalf("grading cost %v", got)
	}
}
