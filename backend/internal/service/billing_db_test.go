package service

// SUB-001 P2 DB tests: the Postgres metering and plan logic (skipped without
// TEST_DATABASE_URL, a failure with CI_REQUIRE_DB=1; the DB must be migrated, see testdb).

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/testdb"
)

type billingEnv struct {
	t    *testing.T
	pool *pgxpool.Pool
	ent  *EntitlementService
	bill *BillingService
	now  time.Time
	mu   sync.Mutex
	tag  string
}

func newBillingEnv(t *testing.T) *billingEnv {
	t.Helper()
	pool := testdb.Pool(t)
	db := repository.NewBilling(pool)
	env := &billingEnv{t: t, pool: pool, now: time.Date(2027, 3, 10, 12, 0, 0, 0, time.UTC),
		tag: strings.ReplaceAll(uuid.NewString()[:8], "-", "") + ".p2.test"}
	env.ent = NewEntitlementService(db, 0, 0)
	env.ent.SetClock(env.clock)
	env.bill = NewBillingService(db, env.ent, BankConfig{BIN: "970422", AccountNo: "0123456789", AccountName: "NGUYEN VAN A"}, DefaultCosts)
	t.Cleanup(func() {
		bg := context.Background()
		like := "%@" + env.tag
		ids := `(SELECT id FROM users WHERE email LIKE $1)`
		// audit_log is append-only (P1 trigger): its rows stay.
		for _, q := range []string{
			`DELETE FROM subscriptions WHERE user_id IN ` + ids,
			`DELETE FROM payment_orders WHERE user_id IN ` + ids,
			`DELETE FROM usage_events WHERE user_id IN ` + ids,
			`DELETE FROM app_events WHERE user_id IN ` + ids,
			`DELETE FROM users WHERE email LIKE $1`,
		} {
			if _, err := pool.Exec(bg, q, like); err != nil {
				t.Logf("cleanup: %v", err)
			}
		}
	})
	return env
}

func (env *billingEnv) clock() time.Time {
	env.mu.Lock()
	defer env.mu.Unlock()
	return env.now
}

func (env *billingEnv) set(t time.Time) {
	env.mu.Lock()
	defer env.mu.Unlock()
	env.now = t
}

func (env *billingEnv) user(name, role string) uuid.UUID {
	env.t.Helper()
	var id uuid.UUID
	err := env.pool.QueryRow(context.Background(),
		`INSERT INTO users (email, password_hash, role, terms_accepted_at, terms_version) VALUES ($1, 'x', $2, now(), $3) RETURNING id`,
		name+"@"+env.tag, role, TermsVersion).Scan(&id)
	if err != nil {
		env.t.Fatal(err)
	}
	return id
}

func (env *billingEnv) used(uid uuid.UUID, metric, period string) int {
	env.t.Helper()
	var n int
	err := env.pool.QueryRow(context.Background(), `SELECT coalesce(sum(used), 0) FROM usage_counters
		WHERE user_id = $1 AND metric = $2 AND period = $3`, uid, metric, period).Scan(&n)
	if err != nil {
		env.t.Fatal(err)
	}
	return n
}

func (env *billingEnv) setUsed(uid uuid.UUID, metric, period string, start time.Time, n int) {
	env.t.Helper()
	if _, err := env.pool.Exec(context.Background(), `INSERT INTO usage_counters (user_id, metric, period, period_start, used)
		VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, metric, period, period_start) DO UPDATE SET used = EXCLUDED.used`,
		uid, metric, period, repository.Date(start), n); err != nil {
		env.t.Fatal(err)
	}
}

func isQuota(err error, period string) bool {
	var qe *QuotaError
	return errors.As(err, &qe) && qe.Period == period
}

// 50 parallel requests when the counter is at limit-1: exactly one gets the last unit.
func TestDBReserveAtomicUnderConcurrency(t *testing.T) {
	env := newBillingEnv(t)
	uid := env.user("race", "learner") // Free: speech_scoring 15 per day
	env.setUsed(uid, MetricSpeech, PeriodDay, env.now, 14)
	var okN, quotaN, otherN atomic.Int32
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, err := env.ent.Reserve(context.Background(), uid, MetricSpeech)
			switch {
			case err == nil:
				okN.Add(1)
			case isQuota(err, PeriodDay):
				quotaN.Add(1)
			default:
				otherN.Add(1)
				t.Errorf("reserve: %v", err)
			}
		}()
	}
	close(start)
	wg.Wait()
	if okN.Load() != 1 || quotaN.Load() != 49 || otherN.Load() != 0 {
		t.Fatalf("ok=%d quota=%d other=%d, want 1/49/0", okN.Load(), quotaN.Load(), otherN.Load())
	}
	if n := env.used(uid, MetricSpeech, PeriodDay); n != 15 {
		t.Fatalf("used = %d, want 15", n)
	}
	// Also from a fresh counter: 50 parallel on limit 15 → exactly 15.
	uid2 := env.user("race2", "learner")
	okN.Store(0)
	start2 := make(chan struct{})
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start2
			if _, err := env.ent.Reserve(context.Background(), uid2, MetricSpeech); err == nil {
				okN.Add(1)
			}
		}()
	}
	close(start2)
	wg.Wait()
	if okN.Load() != 15 || env.used(uid2, MetricSpeech, PeriodDay) != 15 {
		t.Fatalf("fresh counter: ok=%d used=%d, want 15", okN.Load(), env.used(uid2, MetricSpeech, PeriodDay))
	}
}

func TestDBReleaseRefundsAndCountsSurviveARestart(t *testing.T) {
	env := newBillingEnv(t)
	uid := env.user("refund", "learner") // Free ai_feedback 3/day
	ctx := context.Background()
	var rs []*Reservation
	for i := 0; i < 3; i++ {
		r, err := env.ent.Reserve(ctx, uid, MetricFeedback)
		if err != nil {
			t.Fatal(err)
		}
		rs = append(rs, r)
	}
	if _, err := env.ent.Reserve(ctx, uid, MetricFeedback); !isQuota(err, PeriodDay) {
		t.Fatalf("4th: %v, want quota", err)
	}
	env.ent.Release(ctx, rs[0]) // the upstream call failed
	if n := env.used(uid, MetricFeedback, PeriodDay); n != 2 {
		t.Fatalf("used after release = %d, want 2", n)
	}
	// A second service (another replica, or after a restart) sees the same count (CODE-29).
	other := NewEntitlementService(repository.NewBilling(env.pool), 0, 0)
	other.SetClock(env.clock)
	if _, err := other.Reserve(ctx, uid, MetricFeedback); err != nil {
		t.Fatalf("replica reserve: %v", err)
	}
	if _, err := env.ent.Reserve(ctx, uid, MetricFeedback); !isQuota(err, PeriodDay) {
		t.Fatalf("after the replica took the last unit: %v", err)
	}
	// Release never goes below zero.
	env.ent.Release(ctx, rs[1])
	env.ent.Release(ctx, rs[1])
	env.ent.Release(ctx, rs[1])
	env.ent.Release(ctx, rs[1])
	if n := env.used(uid, MetricFeedback, PeriodDay); n != 0 {
		t.Fatalf("used = %d, want 0", n)
	}
}

func TestDBPeriodRolloverUTC(t *testing.T) {
	env := newBillingEnv(t)
	uid := env.user("roll", "learner")
	ctx := context.Background()
	// Day: 23:59:59 UTC (06:59 Vietnam) the limit is used up; at 00:00 UTC it is new.
	env.set(time.Date(2027, 3, 10, 23, 59, 59, 0, time.UTC))
	for i := 0; i < 2; i++ { // Free ielts_grading 2/day
		if _, err := env.ent.Reserve(ctx, uid, MetricGrading); err != nil {
			t.Fatal(err)
		}
	}
	_, err := env.ent.Reserve(ctx, uid, MetricGrading)
	var qe *QuotaError
	if !errors.As(err, &qe) || qe.ResetsAt == nil || !qe.ResetsAt.Equal(time.Date(2027, 3, 11, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("over the day limit: %v %+v", err, qe)
	}
	env.set(time.Date(2027, 3, 11, 0, 0, 0, 0, time.UTC))
	if _, err := env.ent.Reserve(ctx, uid, MetricGrading); err != nil {
		t.Fatalf("new UTC day: %v", err)
	}
	// Month: Free ai_lessons 1/month; 31 Mar 23:59 used, 1 Apr 00:00 new.
	env.set(time.Date(2027, 3, 31, 23, 59, 0, 0, time.UTC))
	if _, err := env.ent.Reserve(ctx, uid, MetricLessons); err != nil {
		t.Fatal(err)
	}
	if _, err := env.ent.Reserve(ctx, uid, MetricLessons); !isQuota(err, PeriodMonth) {
		t.Fatalf("2nd lesson in March: %v", err)
	}
	env.set(time.Date(2027, 4, 1, 0, 0, 0, 0, time.UTC))
	if _, err := env.ent.Reserve(ctx, uid, MetricLessons); err != nil {
		t.Fatalf("new UTC month: %v", err)
	}
}

func TestDBTrialGraceAndDowngrade(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	t0 := env.now
	uid := env.user("trial", "learner")
	if err := env.ent.StartTrial(ctx, uid); err != nil {
		t.Fatal(err)
	}
	if err := env.ent.StartTrial(ctx, uid); err != nil { // once per account
		t.Fatal(err)
	}
	var trials int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM subscriptions WHERE user_id = $1 AND source = 'trial'`, uid).Scan(&trials)
	if trials != 1 {
		t.Fatalf("trials = %d", trials)
	}
	st, limits, err := env.ent.State(ctx, uid)
	if err != nil || st.Code != PlanTrial || !st.EndsAt.Equal(t0.Add(7*24*time.Hour)) {
		t.Fatalf("trial state: %+v %v", st, err)
	}
	if l := limitOf(limits, MetricSpeech, PeriodDay); l != 80 {
		t.Fatalf("trial speech limit = %d", l)
	}
	// Trial: 3 mock tests in total, then quota (period total, resets when the trial ends).
	for i := 0; i < 3; i++ {
		env.set(t0.Add(time.Duration(i) * 48 * time.Hour))
		if _, err := env.ent.Reserve(ctx, uid, MetricMock); err != nil {
			t.Fatalf("trial mock %d: %v", i, err)
		}
	}
	_, err = env.ent.Reserve(ctx, uid, MetricMock)
	var qe *QuotaError
	if !errors.As(err, &qe) || qe.Period != PeriodTotal || qe.Plan != PlanTrial || qe.ResetsAt == nil || !qe.ResetsAt.Equal(t0.Add(7*24*time.Hour)) {
		t.Fatalf("4th trial mock: %v %+v", err, qe)
	}
	// Banner on the trial's last day.
	env.set(t0.Add(7*24*time.Hour - time.Hour))
	e, _ := env.ent.Entitlements(ctx, uid)
	if e.Banner == nil || e.Banner.Kind != "trial_last_day" {
		t.Fatalf("trial last-day banner: %+v", e.Banner)
	}
	// The trial ends: no grace, straight to Free.
	env.set(t0.Add(7*24*time.Hour + time.Second))
	if st, _, _ := env.ent.State(ctx, uid); st.Code != PlanFree || !st.TrialUsed || st.InGrace {
		t.Fatalf("after the trial: %+v", st)
	}

	// Premium 30 days granted now; renewal banner T-7…T-1, grace 3 days, then Free.
	owner := env.user("owner", "admin") // the DB allows one owner; Actor carries the role
	pStart := env.now
	if _, err := env.bill.Grant(ctx, &Actor{ID: owner, Role: rbac.Owner}, uid, GrantInput{Days: 30, Reason: "test"}); err != nil {
		t.Fatal(err)
	}
	end := pStart.Add(30 * 24 * time.Hour)
	env.set(end.Add(-7 * 24 * time.Hour))
	e, _ = env.ent.Entitlements(ctx, uid)
	if e.Plan.Code != PlanPremium || e.Banner == nil || e.Banner.Kind != "ends_soon" || e.Banner.DaysLeft != 7 {
		t.Fatalf("T-7: %+v %+v", e.Plan, e.Banner)
	}
	env.set(end.Add(-8 * 24 * time.Hour))
	if e, _ = env.ent.Entitlements(ctx, uid); e.Banner != nil {
		t.Fatalf("T-8 has a banner: %+v", e.Banner)
	}
	env.set(end.Add(-2 * time.Hour))
	if e, _ = env.ent.Entitlements(ctx, uid); e.Banner == nil || e.Banner.Kind != "last_day" {
		t.Fatalf("last day: %+v", e.Banner)
	}
	env.set(end.Add(24 * time.Hour))
	e, _ = env.ent.Entitlements(ctx, uid)
	if e.Plan.Code != PlanPremium || !e.Plan.InGrace || e.Banner == nil || e.Banner.Kind != "grace" || e.Banner.DaysLeft != 2 {
		t.Fatalf("grace day 1: %+v %+v", e.Plan, e.Banner)
	}
	if l := limitOf(mustLimits(t, env, uid), MetricSpeech, PeriodDay); l != 80 {
		t.Fatalf("grace keeps Premium limits: %d", l)
	}
	env.set(end.Add(3*24*time.Hour + time.Second))
	st, limits, _ = env.ent.State(ctx, uid)
	if st.Code != PlanFree || st.LastPremium == nil || !st.LastPremium.Equal(end) || limitOf(limits, MetricSpeech, PeriodDay) != 15 {
		t.Fatalf("after grace: %+v", st)
	}
	// Downgrade never deletes data: the subscription rows and usage stay.
	var subs int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM subscriptions WHERE user_id = $1`, uid).Scan(&subs)
	if subs != 2 {
		t.Fatalf("subscriptions = %d, want 2 (kept)", subs)
	}
}

func mustLimits(t *testing.T, env *billingEnv, uid uuid.UUID) []Limit {
	_, l, err := env.ent.State(context.Background(), uid)
	if err != nil {
		t.Fatal(err)
	}
	return l
}

func limitOf(ls []Limit, metric, period string) int {
	for _, l := range ls {
		if l.Metric == metric && l.Period == period {
			return l.Max
		}
	}
	return -99
}

func TestDBPremiumMockDayAndMonthLimits(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	owner := env.user("owner", "admin") // the DB allows one owner; Actor carries the role
	uid := env.user("prem", "learner")
	if _, err := env.bill.Grant(ctx, &Actor{ID: owner, Role: rbac.Owner}, uid, GrantInput{Days: 60, Reason: "test"}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		if _, err := env.ent.Reserve(ctx, uid, MetricMock); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := env.ent.Reserve(ctx, uid, MetricMock); !isQuota(err, PeriodDay) {
		t.Fatalf("4th mock today: %v, want the day limit", err)
	}
	// The refused day step rolled back nothing else: month = 3.
	if n := env.used(uid, MetricMock, PeriodMonth); n != 3 {
		t.Fatalf("month used = %d, want 3", n)
	}
	// Month full (20) with the day free → refused by the month limit; the day step rolls back.
	u := env.now.UTC()
	env.setUsed(uid, MetricMock, PeriodMonth, time.Date(u.Year(), u.Month(), 1, 0, 0, 0, 0, time.UTC), 20)
	env.set(env.now.Add(24 * time.Hour))
	if _, err := env.ent.Reserve(ctx, uid, MetricMock); !isQuota(err, PeriodMonth) {
		t.Fatalf("month full: %v", err)
	}
	if n := env.used(uid, MetricMock, PeriodDay); n != 3 { // yesterday's 3, today's rolled back
		t.Fatalf("day used = %d, want 3 (rolled back)", n)
	}
}

func TestDBEmergencyCapAndMockSession(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("cap", "learner")
	capped := NewEntitlementService(repository.NewBilling(env.pool), 2, 0) // AI_DAILY_LIMIT_PER_USER=2
	capped.SetClock(env.clock)
	// The kill switch counts every AI metric together: 1 speech + 1 feedback, then any AI
	// call is refused (no upgrade hint); TTS is not an AI metric here.
	if _, err := capped.Reserve(ctx, uid, MetricSpeech); err != nil {
		t.Fatal(err)
	}
	if _, err := capped.Reserve(ctx, uid, MetricFeedback); err != nil {
		t.Fatal(err)
	}
	_, err := capped.Reserve(ctx, uid, MetricLessons)
	var qe *QuotaError
	if !errors.As(err, &qe) || !qe.Cap || qe.Limit != 2 {
		t.Fatalf("cap across metrics: %v %+v", err, qe)
	}
	if _, err := capped.Reserve(ctx, uid, MetricTTS); err != nil {
		t.Fatalf("TTS under the AI cap: %v", err)
	}
	if n := env.used(uid, MetricAITotal, PeriodDay); n != 2 {
		t.Fatalf("ai_total = %d, want 2", n)
	}
	if n := env.used(uid, MetricLessons, PeriodMonth); n != 0 {
		t.Fatalf("refused lesson kept its plan unit: %d", n)
	}
	// Mock session: MockSessionMaxUses uses, then refused; foreign user refused; expiry.
	sid, _, err := env.ent.StartMock(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	other := env.user("other", "learner")
	if ok, _ := env.ent.UseMock(ctx, other, sid); ok {
		t.Fatal("another user used the mock session")
	}
	for i := 0; i < MockSessionMaxUses; i++ {
		if ok, err := env.ent.UseMock(ctx, uid, sid); !ok || err != nil {
			t.Fatalf("use %d: %t %v", i, ok, err)
		}
	}
	if ok, _ := env.ent.UseMock(ctx, uid, sid); ok {
		t.Fatal("used past max uses")
	}
	env.ent.ReleaseMock(ctx, uid, sid)
	env.set(env.now.Add(MockSessionTTL + time.Second))
	if ok, _ := env.ent.UseMock(ctx, uid, sid); ok {
		t.Fatal("used an expired mock session")
	}
}

func TestDBGrantStacksAndIsGuarded(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	owner := env.user("owner", "admin") // the DB allows one owner; Actor carries the role
	admin := env.user("admin", "admin")
	admin2 := env.user("admin2", "admin")
	uid := env.user("stack", "learner")
	oa := &Actor{ID: owner, Role: rbac.Owner}
	s1, err := env.bill.Grant(ctx, oa, uid, GrantInput{Days: 30, Reason: "a"})
	if err != nil {
		t.Fatal(err)
	}
	amount := int64(149000)
	// Recording money is a payment: admin.billing.write (owner only), re-read from the DB.
	if _, err := env.bill.Grant(ctx, oa, uid, GrantInput{Days: 10, Reason: "b", AmountVND: &amount, PaymentRef: "FT123"}); !errors.Is(err, ErrOutranked) {
		t.Fatalf("admin grant with an amount: %v, want ErrOutranked", err)
	}
	// A disabled admin cannot grant even with the role in the request.
	gone := env.user("goneadmin", "admin")
	if _, err := env.pool.Exec(ctx, `UPDATE users SET disabled_at = now() WHERE id = $1`, gone); err != nil {
		t.Fatal(err)
	}
	if _, err := env.bill.Grant(ctx, &Actor{ID: gone, Role: rbac.Admin}, uid, GrantInput{Days: 1, Reason: "x"}); !errors.Is(err, ErrOutranked) {
		t.Fatalf("disabled admin grants: %v", err)
	}
	s2, err := env.bill.Grant(ctx, oa, uid, GrantInput{Days: 10, Reason: "b"})
	if err != nil {
		t.Fatal(err)
	}
	if !s2.StartsAt.Time.Equal(s1.EndsAt.Time) || s2.Source != "grant" {
		t.Fatalf("second block %v..%v source %s, want to start at %v", s2.StartsAt.Time, s2.EndsAt.Time, s2.Source, s1.EndsAt.Time)
	}
	st, _, _ := env.ent.State(ctx, uid)
	if !st.EndsAt.Equal(s2.EndsAt.Time) {
		t.Fatalf("run end = %v, want %v (stacked)", st.EndsAt, s2.EndsAt.Time)
	}
	aa := &Actor{ID: admin, Role: rbac.Admin}
	for name, c := range map[string]struct {
		actor  *Actor
		target uuid.UUID
		in     GrantInput
		want   error
	}{
		"self":          {aa, admin, GrantInput{Days: 1, Reason: "x"}, ErrSelfAction},
		"other admin":   {aa, admin2, GrantInput{Days: 1, Reason: "x"}, ErrOutranked},
		"owner":         {aa, owner, GrantInput{Days: 1, Reason: "x"}, ErrOutranked},
		"no reason":     {aa, uid, GrantInput{Days: 1}, ErrBillingBadInput},
		"too many days": {aa, uid, GrantInput{Days: 401, Reason: "x"}, ErrBillingBadInput},
		"trial plan":    {aa, uid, GrantInput{Plan: "trial", Days: 1, Reason: "x"}, ErrBillingBadInput},
		"unknown user":  {aa, uuid.New(), GrantInput{Days: 1, Reason: "x"}, ErrUserNotFound},
	} {
		if _, err := env.bill.Grant(ctx, c.actor, c.target, c.in); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
	var audits int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE action = 'subscription.grant' AND target_id = $1`, uid.String()).Scan(&audits)
	if audits != 2 {
		t.Fatalf("grant audits = %d, want 2", audits)
	}
	// Reset: clears the current counters, audited; an admin cannot reset another admin.
	env.setUsed(uid, MetricSpeech, PeriodDay, env.now, 9)
	if n, err := env.bill.ResetUsage(ctx, *aa, uid, MetricSpeech); err != nil || n != 1 || env.used(uid, MetricSpeech, PeriodDay) != 0 {
		t.Fatalf("reset: %d %v", n, err)
	}
	if _, err := env.bill.ResetUsage(ctx, *aa, admin2, MetricSpeech); !errors.Is(err, ErrOutranked) {
		t.Fatalf("reset another admin: %v", err)
	}
	if _, err := env.bill.ResetUsage(ctx, *aa, uid, "bogus"); !errors.Is(err, ErrBillingBadInput) {
		t.Fatalf("bad metric: %v", err)
	}
}

func TestDBUsageReportAndCost(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("cost", "learner")
	env.ent.RecordUsage(ctx, uid, MetricSpeech, UsageUnits{Provider: "azure_speech", Unit: "seconds", Units: 30}, "")
	env.ent.RecordUsage(ctx, uid, MetricGrading, UsageUnits{}, "")
	env.ent.RecordUsage(ctx, uid, MetricTTS, UsageUnits{Provider: "azure_tts", Unit: "chars", Units: 100}, "")
	env.set(time.Now()) // usage_events.created_at is now() in the DB
	b, err := env.bill.UserBilling(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	want := 30*DefaultCosts.SpeechPerSecond + DefaultCosts.LLMGrading + 100*DefaultCosts.TTSPerChar
	if d := b.CostMonthVND - want; d > 0.5 || d < -0.5 {
		t.Fatalf("cost = %.2f, want %.2f", b.CostMonthVND, want)
	}
	rep, err := env.bill.Usage(ctx, 7)
	if err != nil || rep.TotalVND < want-0.5 || len(rep.Top) == 0 {
		t.Fatalf("usage report: %+v %v", rep, err)
	}
}
