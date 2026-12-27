package service

// SUB-001 P2 review fixes, DB tests that need no owner account (the DB allows one owner and
// the handler package's tests use it; owner-only paths are tested there).

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/repository"
)

func (env *billingEnv) disable(uid uuid.UUID) {
	env.t.Helper()
	if _, err := env.pool.Exec(context.Background(), `UPDATE users SET disabled_at = now() WHERE id = $1`, uid); err != nil {
		env.t.Fatal(err)
	}
}

// CRITICAL 1: a disabled account gets no unit (Reserve), no mock-test use, no order and no
// product event, even before its access token expires.
func TestDBDisabledAccountIsRefusedEverywhere(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("dis", "learner")
	sid, _, err := env.ent.StartMock(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	env.disable(uid)
	for _, m := range Metrics {
		if _, err := env.ent.Reserve(ctx, uid, m); !errors.Is(err, ErrAccountDisabled) {
			t.Errorf("reserve %s: %v, want ErrAccountDisabled", m, err)
		}
	}
	if ok, err := env.ent.UseMock(ctx, uid, sid); ok || err != nil {
		t.Errorf("mock use for a disabled account: %t %v", ok, err)
	}
	if _, _, err := env.bill.CreateOrder(ctx, uid, "premium_1m"); !errors.Is(err, ErrAccountDisabled) {
		t.Errorf("order: %v", err)
	}
	if err := env.ent.ClientEvent(ctx, uid, EventPaywallShown, nil); !errors.Is(err, ErrAccountDisabled) {
		t.Errorf("event: %v", err)
	}
	if err := env.bill.AcceptTerms(ctx, uid, TermsVersion, ""); !errors.Is(err, ErrAccountDisabled) {
		t.Errorf("accept terms: %v", err)
	}
	var n int
	_ = env.pool.QueryRow(ctx, `SELECT coalesce(sum(used), 0) FROM usage_counters WHERE user_id = $1`, uid).Scan(&n)
	if n != 0 {
		t.Fatalf("a disabled account took %d units", n)
	}
}

// CRITICAL 2: no order before the terms are accepted; accepting stores time + version and an
// audit row with the learner as actor.
func TestDBOrderNeedsTermsAndAcceptTerms(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("noterms", "learner")
	if _, err := env.pool.Exec(ctx, `UPDATE users SET terms_accepted_at = NULL, terms_version = NULL WHERE id = $1`, uid); err != nil {
		t.Fatal(err)
	}
	if ok, _ := env.bill.TermsAccepted(ctx, uid); ok {
		t.Fatal("terms accepted before accepting")
	}
	if _, _, err := env.bill.CreateOrder(ctx, uid, "premium_1m"); !errors.Is(err, ErrTermsRequired) {
		t.Fatalf("order without terms: %v", err)
	}
	if err := env.bill.AcceptTerms(ctx, uid, "1999-old", ""); !errors.Is(err, ErrBillingBadInput) {
		t.Fatalf("old version: %v", err)
	}
	if err := env.bill.AcceptTerms(ctx, uid, TermsVersion, "203.0.113.9"); err != nil {
		t.Fatal(err)
	}
	var ver string
	var at *time.Time
	_ = env.pool.QueryRow(ctx, `SELECT terms_version, terms_accepted_at FROM users WHERE id = $1`, uid).Scan(&ver, &at)
	if ver != TermsVersion || at == nil {
		t.Fatalf("stored %q %v", ver, at)
	}
	var audits int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE action = 'terms.accept' AND actor_id = $1 AND target_id = $2`, uid, uid.String()).Scan(&audits)
	if audits != 1 {
		t.Fatalf("terms.accept audits = %d", audits)
	}
	if _, created, err := env.bill.CreateOrder(ctx, uid, "premium_1m"); err != nil || !created {
		t.Fatalf("order after accepting: %t %v", created, err)
	}
}

// (f) 20 parallel order requests: one pending order per price and never more than
// MaxOpenOrders open.
func TestDBOrdersUnderParallelRequests(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("racer", "learner")
	prices := []string{"premium_1m", "premium_3m", "premium_6m"}
	var wg sync.WaitGroup
	var created, reused, other atomic.Int32
	ids := sync.Map{}
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			o, c, err := env.bill.CreateOrder(ctx, uid, prices[i%3])
			switch {
			case err != nil:
				other.Add(1)
				t.Errorf("order %d: %v", i, err)
			case c:
				created.Add(1)
				ids.Store(o.PriceID, o.ID)
			default:
				reused.Add(1)
			}
		}(i)
	}
	wg.Wait()
	if created.Load() != 3 || reused.Load() != 17 || other.Load() != 0 {
		t.Fatalf("created=%d reused=%d other=%d, want 3/17/0", created.Load(), reused.Load(), other.Load())
	}
	var pending int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM payment_orders WHERE user_id = $1 AND status = 'pending'`, uid).Scan(&pending)
	if pending != 3 {
		t.Fatalf("pending orders = %d, want 3", pending)
	}
	// 4 prices in parallel with 3 open already: the founding price is refused (no grant),
	// and a 4th normal one would be over MaxOpenOrders: simulate with a second user.
	u2 := env.user("racer2", "learner")
	var tooMany atomic.Int32
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if _, _, err := env.bill.CreateOrder(ctx, u2, prices[i%3]); errors.Is(err, ErrTooManyOrders) {
				tooMany.Add(1)
			}
		}(i)
	}
	wg.Wait()
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM payment_orders WHERE user_id = $1 AND status = 'pending'`, u2).Scan(&pending)
	if pending != 3 || tooMany.Load() != 0 {
		t.Fatalf("second user: pending=%d tooMany=%d", pending, tooMany.Load())
	}
	// A 4th price (all 3 open): refused.
	if _, err := env.pool.Exec(ctx, `UPDATE plan_prices SET active = true WHERE id = 'premium_1m'`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `UPDATE payment_orders SET price_id = 'premium_6m' WHERE user_id = $1 AND price_id = 'premium_1m'`, u2); err != nil {
		t.Fatal(err)
	}
	if _, _, err := env.bill.CreateOrder(ctx, u2, "premium_1m"); !errors.Is(err, ErrTooManyOrders) {
		t.Fatalf("4th open order: %v", err)
	}
}

// (g) events: allowed names, per-user rate limit.
func TestDBClientEventsRateLimit(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("events", "learner")
	env.set(time.Now()) // created_at is the DB clock
	if err := env.ent.ClientEvent(ctx, uid, "order_created", nil); !errors.Is(err, ErrBillingBadInput) {
		t.Fatalf("server-only event name: %v", err)
	}
	for i := 0; i < EventRatePerMinute; i++ {
		if err := env.ent.ClientEvent(ctx, uid, EventPaywallShown, map[string]any{"metric": "ielts_grading"}); err != nil {
			t.Fatalf("event %d: %v", i, err)
		}
	}
	if err := env.ent.ClientEvent(ctx, uid, EventUpgradeClicked, nil); !errors.Is(err, ErrEventRateLimited) {
		t.Fatalf("event %d: %v, want rate limited", EventRatePerMinute+1, err)
	}
}

// (b) mock-test sessions: 14 uses, cleanup of expired sessions; (g) cleanup of old events.
func TestDBMockSessionUsesAndCleanup(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("mockclean", "learner")
	sid, _, err := env.ent.StartMock(ctx, uid)
	if err != nil {
		t.Fatal(err)
	}
	used := 0
	for {
		ok, err := env.ent.UseMock(ctx, uid, sid)
		if err != nil {
			t.Fatal(err)
		}
		if !ok {
			break
		}
		used++
	}
	if used != MockSessionMaxUses || MockSessionMaxUses != 14 {
		t.Fatalf("uses = %d, want 14", used)
	}
	if _, err := env.pool.Exec(ctx, `INSERT INTO app_events (user_id, name, created_at) VALUES ($1, 'paywall_shown', now() - interval '91 days')`, uid); err != nil {
		t.Fatal(err)
	}
	env.set(env.now.Add(MockSessionTTL + 25*time.Hour)) // the session expires on the service clock
	env.ent.Cleanup(ctx)
	var sessions, events int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM mock_test_sessions WHERE id = $1`, sid).Scan(&sessions)
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM app_events WHERE user_id = $1 AND created_at < now() - interval '90 days'`, uid).Scan(&events)
	if sessions != 0 || events != 0 {
		t.Fatalf("after clean-up: sessions=%d old events=%d", sessions, events)
	}
}

// (i) founding grant: the first real run stores the cutoff; once a founding grant exists a
// run needs --again, and the stored cutoff wins over a newer --created-before.
func TestDBFoundingGrantGuards(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	t.Cleanup(func() {
		_, _ = env.pool.Exec(context.Background(), `DELETE FROM billing_settings WHERE key = $1`, FoundingCutoffKey)
	})
	var existing int
	_ = env.pool.QueryRow(ctx, `SELECT count(*) FROM subscriptions WHERE campaign = 'founding'`).Scan(&existing)
	if existing > 0 {
		t.Skip("the test DB already has founding grants")
	}
	uid := env.user("founder", "learner")
	// Dry run with the default cutoff (now) lists this user and stores nothing.
	res, err := env.bill.GrantFounding(ctx, FoundingOptions{Days: 30, DryRun: true})
	if err != nil || res.Granted != 0 || !containsStr(res.Emails, "founder@"+env.tag) {
		t.Fatalf("dry run: %+v %v", res, err)
	}
	if _, err := env.bill.db.GetBillingSetting(ctx, FoundingCutoffKey); err == nil {
		t.Fatal("a dry run stored the cutoff")
	}
	// A real run with a cutoff in the past grants nobody (all accounts are newer) and stores it.
	past := time.Date(1999, 1, 1, 0, 0, 0, 0, time.UTC)
	res, err = env.bill.GrantFounding(ctx, FoundingOptions{Days: 30, CreatedBefore: &past})
	if err != nil || res.Granted != 0 || !res.Cutoff.Equal(past) {
		t.Fatalf("first run: %+v %v", res, err)
	}
	// A founding grant now exists (given by hand): a second run is refused without --again.
	if _, err := env.bill.Grant(ctx, nil, uid, GrantInput{Days: 30, Reason: "founding", Campaign: "founding"}); err != nil {
		t.Fatal(err)
	}
	if _, err := env.bill.GrantFounding(ctx, FoundingOptions{Days: 30}); !errors.Is(err, ErrFoundingDone) {
		t.Fatalf("second run: %v", err)
	}
	// --again with a newer --created-before still uses the stored 1999 cutoff: nobody.
	now := time.Now()
	res, err = env.bill.GrantFounding(ctx, FoundingOptions{Days: 30, Again: true, CreatedBefore: &now})
	if err != nil || res.Candidates != 0 || !res.Cutoff.Equal(past) {
		t.Fatalf("again: %+v %v", res, err)
	}
	if ok, until, _ := env.bill.FoundingEligible(ctx, uid); !ok || until == nil {
		t.Fatal("not eligible after the founding grant")
	}
	if _, _, err := env.bill.CreateOrder(ctx, uid, "founding_1m"); err != nil {
		t.Fatalf("founding order: %v", err)
	}
	env.set(env.now.Add(31 * 24 * time.Hour))
	if ok, _, _ := env.bill.FoundingEligible(ctx, uid); ok {
		t.Fatal("still eligible after 30 days without a paid founding order")
	}
}

func containsStr(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

// (j) bank account validation.
func TestBankConfigValidate(t *testing.T) {
	ok := BankConfig{BIN: "970436", AccountNo: "0123456789", AccountName: "NGUYEN VAN A", BankName: "Vietcombank"}
	if err := ok.Validate(); err != nil || !ok.Enabled() {
		t.Fatalf("valid: %v", err)
	}
	for name, b := range map[string]BankConfig{
		"empty":         {},
		"bin 5 digits":  {BIN: "97043", AccountNo: "0123", AccountName: "A B"},
		"bin letters":   {BIN: "97043X", AccountNo: "0123", AccountName: "A B"},
		"account dash":  {BIN: "970436", AccountNo: "0123-456", AccountName: "A B"},
		"name lower":    {BIN: "970436", AccountNo: "0123456", AccountName: "Nguyen Van A"},
		"name diacritc": {BIN: "970436", AccountNo: "0123456", AccountName: "NGUYỄN VĂN A"},
	} {
		if b.Enabled() {
			t.Errorf("%s: enabled", name)
		}
	}
}

// (a) only typed provider failures are refunded.
func TestIsUpstreamFailure(t *testing.T) {
	bg := context.Background()
	canceled, cancel := context.WithCancel(bg)
	cancel()
	up := asUpstream(errors.New("azure 500"))
	cases := []struct {
		name string
		ctx  context.Context
		err  error
		want bool
	}{
		{"provider failure", bg, up, true},
		{"wrapped twice", bg, asUpstream(up), true},
		{"no speech (billed)", bg, asUpstream(&NoSpeechError{Status: "NoMatch"}), false},
		{"client went away", canceled, up, false},
		{"canceled error", bg, asUpstream(context.Canceled), false},
		{"save failed", bg, errors.New("save attempt: db down"), false},
		{"nil", bg, nil, false},
	}
	for _, c := range cases {
		if got := IsUpstreamFailure(c.ctx, c.err); got != c.want {
			t.Errorf("%s: %t, want %t", c.name, got, c.want)
		}
	}
	if !strings.Contains(up.Error(), "azure 500") {
		t.Fatal(up)
	}
}

// S3: with the kill switch on, calls covered by a mock test count toward ai_total (without
// using a plan metric); over it the session use is not taken; a failed call gives both back.
func TestDBKillSwitchCountsMockCalls(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("mockcap", "learner")
	capped := NewEntitlementService(repository.NewBilling(env.pool), 2, 0)
	capped.SetClock(env.clock)
	sid, _, err := capped.StartMock(ctx, uid) // mock_tests unit: not an AI call of the cap
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if ok, err := capped.UseMock(ctx, uid, sid); !ok || err != nil {
			t.Fatalf("use %d: %t %v", i, ok, err)
		}
	}
	ok, err := capped.UseMock(ctx, uid, sid)
	var qe *QuotaError
	if ok || !errors.As(err, &qe) || !qe.Cap {
		t.Fatalf("third covered call over the cap: %t %v", ok, err)
	}
	var uses int
	_ = env.pool.QueryRow(ctx, `SELECT uses FROM mock_test_sessions WHERE id = $1`, sid).Scan(&uses)
	if uses != 2 || env.used(uid, MetricAITotal, PeriodDay) != 2 || env.used(uid, MetricSpeech, PeriodDay) != 0 {
		t.Fatalf("uses=%d ai_total=%d speech=%d, want 2/2/0", uses, env.used(uid, MetricAITotal, PeriodDay), env.used(uid, MetricSpeech, PeriodDay))
	}
	capped.ReleaseMock(ctx, uid, sid)
	if env.used(uid, MetricAITotal, PeriodDay) != 1 {
		t.Fatalf("ai_total after a refund = %d, want 1", env.used(uid, MetricAITotal, PeriodDay))
	}
}

// Nit: the event limit is atomic under parallel requests, and server-side events do not count.
func TestDBClientEventsAtomicAndServerEventsFree(t *testing.T) {
	env := newBillingEnv(t)
	ctx := context.Background()
	uid := env.user("evpar", "learner")
	env.set(time.Now())
	for i := 0; i < 70; i++ { // server events (quota_exceeded …) are not the learner's
		if err := env.ent.Event(ctx, &uid, EventQuotaExceeded, nil); err != nil {
			t.Fatal(err)
		}
	}
	var wg sync.WaitGroup
	var okN, limited atomic.Int32
	for i := 0; i < EventRatePerMinute+20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			switch err := env.ent.ClientEvent(ctx, uid, EventPaywallShown, nil); {
			case err == nil:
				okN.Add(1)
			case errors.Is(err, ErrEventRateLimited):
				limited.Add(1)
			default:
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if okN.Load() != EventRatePerMinute || limited.Load() != 20 {
		t.Fatalf("accepted=%d limited=%d, want %d/20", okN.Load(), limited.Load(), EventRatePerMinute)
	}
}

func TestBankNameLengthInCharacters(t *testing.T) {
	b := BankConfig{BIN: "970436", AccountNo: "0123456789", AccountName: "NGUYEN VAN A",
		BankName: strings.Repeat("Ngân hàng Ngoại thương ", 2)} // > 40 bytes, < 60 characters
	if err := b.Validate(); err != nil {
		t.Fatalf("Vietnamese bank name: %v", err)
	}
	b.BankName = strings.Repeat("ạ", 61)
	if b.Validate() == nil {
		t.Fatal("61 characters accepted")
	}
}
