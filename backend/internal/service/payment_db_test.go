package service

// SUB-001 P3 DB tests: payOS orders (polling-first) with the fake provider, the webhook, the
// reconcile job and the renewal reminder e-mails. Skipped without TEST_DATABASE_URL, a failure
// with CI_REQUIRE_DB=1 (the DB must be migrated, see testdb).

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/repository"
)

const testHookKey = "test-checksum-key"

type payEnv struct {
	*billingEnv
	fake *FakeProvider
}

func newPayEnv(t *testing.T, poll time.Duration) *payEnv {
	t.Helper()
	env := newBillingEnv(t)
	fake := NewFakeProvider(testHookKey)
	fake.Now = env.clock
	env.bill.UsePayments(fake, PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: poll, CallTimeout: 5 * time.Second})
	pe := &payEnv{billingEnv: env, fake: fake}
	// Runs before newBillingEnv's clean-up (LIFO): webhook calls of this test's orders.
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = env.pool.Exec(bg, `DELETE FROM payment_webhook_events WHERE provider_order_code IN
			(SELECT c.provider_order_code FROM order_provider_codes c JOIN payment_orders o ON o.id = c.order_id
			 WHERE o.user_id IN (SELECT id FROM users WHERE email LIKE $1))`, "%@"+env.tag)
		// Owner alerts of this test's orders (and unknown-order alerts with a test reference).
		_, _ = env.pool.Exec(bg, `DELETE FROM admin_alerts WHERE order_id IN
			(SELECT id FROM payment_orders WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1))
			OR reference LIKE 'FT-TEST-%' OR kind = 'provider_unavailable'`, "%@"+env.tag)
	})
	t.Cleanup(env.bill.Wait) // runs first: background payOS cancels after webhooks (CODE-36)
	return pe
}

func (env *payEnv) count(q string, args ...any) int {
	env.t.Helper()
	var n int
	if err := env.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		env.t.Fatal(err)
	}
	return n
}

func (env *payEnv) blocks(uid uuid.UUID) int {
	return env.count(`SELECT count(*) FROM subscriptions WHERE user_id = $1 AND source = 'payment'`, uid)
}

func (env *payEnv) paidAudits(orderID uuid.UUID) int {
	return env.count(`SELECT count(*) FROM audit_log WHERE action = 'order.paid' AND target_id = $1 AND actor_id IS NULL`, orderID.String())
}

func (env *payEnv) order(uid uuid.UUID, price string) (uuid.UUID, int64) {
	env.t.Helper()
	o, created, err := env.bill.CreateOrder(context.Background(), uid, price)
	if err != nil || !created {
		env.t.Fatalf("create order: %v %v", created, err)
	}
	if o.Provider != ProviderPayOS || !o.CheckoutUrl.Valid || !o.ProviderOrderCode.Valid || len(o.Code) != PayOSDescriptionMax {
		env.t.Fatalf("payOS order = %+v", o)
	}
	return o.ID, o.ProviderOrderCode.Int64
}

func TestDBPayOSCreateOrderMakesLink(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	uid := env.user("buyer", "learner")
	o, created, err := env.bill.CreateOrder(ctx, uid, "premium_3m")
	if err != nil || !created {
		t.Fatal(created, err)
	}
	if o.AmountVnd != 379000 || o.ExpiresAt.Time.Sub(env.now) != 15*time.Minute || o.ProviderStatus.String != PayOSPending ||
		len(o.PayTo) == 0 || o.ProviderOrderCode.Int64 < 100_000_000_000 || o.ProviderOrderCode.Int64 > 999_999_999_999 {
		t.Fatalf("order = %+v", o)
	}
	// Same price again: the same order and link, no second payOS call.
	again, created, err := env.bill.CreateOrder(ctx, uid, "premium_3m")
	if err != nil || created || again.ID != o.ID || env.fake.Creates.Load() != 1 {
		t.Fatalf("reuse: %v %v %v creates=%d", again.ID, created, err, env.fake.Creates.Load())
	}
	// payOS on: no bank account needed; the manual order of the P2 flow is not reused.
	if env.bill.PaymentMode() != ProviderPayOS || !env.bill.PaymentsEnabled() {
		t.Fatal("mode")
	}
}

// Provider down when the order is made: 503 to the learner, the order stays pending without
// a link; the next try uses a new orderCode (the old one may exist at payOS) and works.
func TestDBPayOSLinkRetryAfterProviderDown(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	uid := env.user("retry", "learner")
	env.fake.SetDown(true)
	if _, _, err := env.bill.CreateOrder(ctx, uid, "premium_1m"); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("down: %v", err)
	}
	var first int64
	var errText string
	if err := env.pool.QueryRow(ctx, `SELECT provider_order_code, provider_error FROM payment_orders WHERE user_id = $1 AND status = 'pending' AND checkout_url IS NULL`, uid).
		Scan(&first, &errText); err != nil || errText == "" {
		t.Fatalf("pending order without link: %v %q", err, errText)
	}
	env.fake.SetDown(false)
	o, created, err := env.bill.CreateOrder(ctx, uid, "premium_1m")
	if err != nil || created || !o.CheckoutUrl.Valid || o.ProviderOrderCode.Int64 == first || o.ProviderError.Valid {
		t.Fatalf("retry: %+v %v %v", o, created, err)
	}
	if env.fake.Cancels.Load() != 1 {
		t.Fatalf("old orderCode not canceled: %d", env.fake.Cancels.Load())
	}
}

// Polling: pending while unpaid, then PAID with the exact amount grants the plan once, as
// system (order.paid, actor NULL), source payment; later polls change nothing.
func TestDBPayOSPollingGrantsOnce(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	uid := env.user("poll", "learner")
	oid, code := env.order(uid, "premium_1m")
	lo, err := env.bill.GetMyOrder(ctx, uid, oid)
	if err != nil || lo.Order.Status != "pending" || env.fake.Gets.Load() != 1 {
		t.Fatalf("first poll: %+v %v gets=%d", lo, err, env.fake.Gets.Load())
	}
	// Within PollEvery: the stored state, no payOS call.
	if _, err := env.bill.GetMyOrder(ctx, uid, oid); err != nil || env.fake.Gets.Load() != 1 {
		t.Fatalf("throttle: gets=%d %v", env.fake.Gets.Load(), err)
	}
	env.fake.Pay(code, 149000, "FT-POLL-1")
	env.set(env.now.Add(6 * time.Second))
	lo, err = env.bill.GetMyOrder(ctx, uid, oid)
	if err != nil || lo.Order.Status != "paid" || lo.PremiumUntil == nil || lo.Order.PaymentRef.String != "FT-POLL-1" || lo.Order.PaidBy.Valid {
		t.Fatalf("paid poll: %+v %v", lo, err)
	}
	if !lo.PremiumUntil.Equal(env.now.AddDate(0, 1, 0)) {
		t.Fatalf("premium until %s", lo.PremiumUntil)
	}
	env.set(env.now.Add(time.Minute))
	if _, err := env.bill.GetMyOrder(ctx, uid, oid); err != nil {
		t.Fatal(err)
	}
	if env.blocks(uid) != 1 || env.paidAudits(oid) != 1 || env.fake.Gets.Load() != 2 {
		t.Fatalf("blocks=%d audits=%d gets=%d", env.blocks(uid), env.paidAudits(oid), env.fake.Gets.Load())
	}
	if n := env.count(`SELECT count(*) FROM payment_transactions WHERE order_id = $1 AND reference = 'FT-POLL-1' AND counter_account_last4 = '6789'`, oid); n != 1 {
		t.Fatalf("transactions = %d", n)
	}
	// Another learner cannot read the order (404, no IDOR).
	other := env.user("other", "learner")
	if _, err := env.bill.GetMyOrder(ctx, other, oid); !errors.Is(err, ErrOrderNotFound) {
		t.Fatalf("IDOR: %v", err)
	}
}

// 10 parallel polls of a paid order: one block, one audit row. With the throttle only one of
// them asks payOS; without it (PollEvery 0, the row lock + order_id UNIQUE) still one grant.
func TestDBPayOSParallelPollsGrantOnce(t *testing.T) {
	for _, poll := range []time.Duration{5 * time.Second, time.Nanosecond} {
		t.Run(fmt.Sprint(poll), func(t *testing.T) {
			env := newPayEnv(t, poll)
			ctx := context.Background()
			uid := env.user("par", "learner")
			oid, code := env.order(uid, "premium_3m")
			env.fake.Pay(code, 379000, "FT-PAR-1")
			env.fake.SetDelay(20 * time.Millisecond)
			var wg sync.WaitGroup
			var paidSeen atomic.Int32
			start := make(chan struct{})
			for i := 0; i < 10; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					<-start
					lo, err := env.bill.GetMyOrder(ctx, uid, oid)
					if err != nil {
						t.Errorf("poll: %v", err)
						return
					}
					if lo.Order.Status == "paid" {
						paidSeen.Add(1)
					}
				}()
			}
			close(start)
			wg.Wait()
			if env.blocks(uid) != 1 || env.paidAudits(oid) != 1 {
				t.Fatalf("blocks=%d audits=%d", env.blocks(uid), env.paidAudits(oid))
			}
			if poll > time.Millisecond && env.fake.Gets.Load() != 1 {
				t.Fatalf("throttled polls made %d payOS calls", env.fake.Gets.Load())
			}
			if paidSeen.Load() == 0 {
				t.Fatal("no poll saw the paid order")
			}
		})
	}
}

func TestDBPayOSStatusOutcomes(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("outcomes", "learner")
	tick := func() { env.set(env.now.Add(time.Second)) }

	// Underpaid: mismatch, no grant, audited.
	o1, c1 := env.order(uid, "premium_1m")
	env.fake.Pay(c1, 100000, "FT-UNDER")
	tick()
	lo, err := env.bill.GetMyOrder(ctx, uid, o1)
	if err != nil || lo.Order.Status != "mismatch" || lo.Order.ProviderStatus.String != PayOSUnderpaid {
		t.Fatalf("underpaid: %+v %v", lo.Order, err)
	}
	if env.blocks(uid) != 0 || env.count(`SELECT count(*) FROM audit_log WHERE action = 'order.mismatch' AND target_id = $1`, o1.String()) != 1 {
		t.Fatal("mismatch audit / no block")
	}
	// Overpaid (PAID with more money than the order): mismatch too.
	o2, c2 := env.order(uid, "premium_3m")
	env.fake.Pay(c2, 400000, "FT-OVER")
	tick()
	if lo, _ := env.bill.GetMyOrder(ctx, uid, o2); lo.Order.Status != "mismatch" {
		t.Fatalf("overpaid: %s", lo.Order.Status)
	}
	// Expired / cancelled at payOS: the order closes.
	o3, c3 := env.order(uid, "premium_6m")
	env.fake.SetStatus(c3, PayOSExpired)
	tick()
	if lo, _ := env.bill.GetMyOrder(ctx, uid, o3); lo.Order.Status != "expired" || !lo.Order.ClosedAt.Valid {
		t.Fatalf("expired: %+v", lo.Order)
	}
	uid2 := env.user("outcomes2", "learner")
	o4, c4 := env.order(uid2, "premium_1m")
	env.fake.SetStatus(c4, PayOSCancelled)
	tick()
	if lo, _ := env.bill.GetMyOrder(ctx, uid2, o4); lo.Order.Status != "canceled" {
		t.Fatalf("cancelled: %+v", lo.Order)
	}
	// Provider down: the order stays pending, the error is stored for the admin.
	o5, c5 := env.order(uid2, "premium_3m")
	env.fake.Pay(c5, 379000, "FT-LATER")
	env.fake.SetDown(true)
	tick()
	lo, err = env.bill.GetMyOrder(ctx, uid2, o5)
	if err != nil || lo.Order.Status != "pending" || !lo.Order.ProviderError.Valid || env.blocks(uid2) != 0 {
		t.Fatalf("down: %+v %v", lo.Order, err)
	}
	// Back up: paid.
	env.fake.SetDown(false)
	tick()
	if lo, _ := env.bill.GetMyOrder(ctx, uid2, o5); lo.Order.Status != "paid" || lo.Order.ProviderError.Valid || env.blocks(uid2) != 1 {
		t.Fatalf("after outage: %+v", lo.Order)
	}
}

func TestDBPayOSWebhook(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	uid := env.user("hook", "learner")
	oid, code := env.order(uid, "premium_1m")

	// Bad signature: stored, nothing else.
	bad := WebhookBody("wrong-key", code, 149000, "FT-HOOK-1", true)
	if _, err := env.bill.HandleWebhook(ctx, bad, "203.0.113.9"); !errors.Is(err, ErrWebhookSignature) {
		t.Fatalf("bad signature: %v", err)
	}
	if n := env.count(`SELECT count(*) FROM payment_webhook_events WHERE provider_order_code = $1 AND NOT signature_ok AND outcome = 'bad_signature' AND remote_ip = '203.0.113.9'`, code); n != 1 {
		t.Fatalf("bad signature event rows = %d", n)
	}
	if env.blocks(uid) != 0 {
		t.Fatal("granted on a bad signature")
	}
	// Not a payOS body.
	if _, err := env.bill.HandleWebhook(ctx, []byte(`hello`), "203.0.113.9"); !errors.Is(err, ErrWebhookInvalid) {
		t.Fatalf("invalid: %v", err)
	}
	// Verified payment: paid once.
	body := WebhookBody(testHookKey, code, 149000, "FT-HOOK-1", true)
	res, err := env.bill.HandleWebhook(ctx, body, "203.0.113.9")
	if err != nil || res.Outcome != "paid" {
		t.Fatalf("paid: %+v %v", res, err)
	}
	// Replay (payOS retry): duplicate, no second block.
	for i := 0; i < 3; i++ {
		if res, err := env.bill.HandleWebhook(ctx, body, "203.0.113.9"); err != nil || res.Outcome != "duplicate" {
			t.Fatalf("replay: %+v %v", res, err)
		}
	}
	if env.blocks(uid) != 1 || env.paidAudits(oid) != 1 {
		t.Fatalf("blocks=%d audits=%d", env.blocks(uid), env.paidAudits(oid))
	}
	if n := env.count(`SELECT count(*) FROM payment_webhook_events WHERE provider_order_code = $1 AND signature_ok AND processed_at IS NOT NULL`, code); n != 4 {
		t.Fatalf("stored verified events = %d", n)
	}
	if n := env.count(`SELECT count(*) FROM payment_webhook_events WHERE provider_order_code = $1 AND payload::text LIKE '%0011223344556789%'`, code); n != 0 {
		t.Fatal("payer account number stored unmasked")
	}
	// A poll after the webhook: the order is paid, no payOS call needed, no second block.
	if lo, _ := env.bill.GetMyOrder(ctx, uid, oid); lo.Order.Status != "paid" || env.fake.Gets.Load() != 0 {
		t.Fatalf("poll after webhook: %s gets=%d", lo.Order.Status, env.fake.Gets.Load())
	}
	// A second, different transfer to the paid order: already_paid + late payment audit.
	if res, _ := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, code, 149000, "FT-HOOK-2", true), ""); res.Outcome != "already_paid" ||
		env.count(`SELECT count(*) FROM audit_log WHERE action = 'order.late_payment' AND target_id = $1`, oid.String()) != 1 || env.blocks(uid) != 1 {
		t.Fatalf("second transfer: %+v", res)
	}
	// Amount mismatch: no grant.
	oid2, code2 := env.order(uid, "premium_3m")
	if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, code2, 1000, "FT-HOOK-3", true), ""); err != nil || res.Outcome != "mismatch" {
		t.Fatalf("mismatch: %+v %v", res, err)
	}
	var st string
	_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, oid2).Scan(&st)
	if st != "mismatch" || env.blocks(uid) != 1 {
		t.Fatalf("mismatch order = %s blocks=%d", st, env.blocks(uid))
	}
	// Unknown order code (e.g. payOS's confirm-webhook test call): 200 unknown_order.
	if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, 123, 3000, "FT-TEST-"+uuid.NewString()[:8], true), ""); err != nil || res.Outcome != "unknown_order" {
		t.Fatalf("unknown: %+v %v", res, err)
	}
	_, _ = env.pool.Exec(ctx, `DELETE FROM payment_webhook_events WHERE provider_order_code = 123`)
	// Not successful (code 01): stored, nothing changes.
	oid3, code3 := env.order(uid, "premium_6m")
	if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, code3, 649000, "FT-HOOK-4", false), ""); err != nil || res.Outcome != "not_success" {
		t.Fatalf("not success: %+v %v", res, err)
	}
	_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, oid3).Scan(&st)
	if st != "pending" {
		t.Fatalf("not success changed the order: %s", st)
	}
	// payOS off: refused before anything is stored.
	off := NewBillingService(repository.NewBilling(env.pool), env.ent, BankConfig{}, DefaultCosts)
	if _, err := off.HandleWebhook(ctx, body, ""); !errors.Is(err, ErrPaymentsOff) {
		t.Fatalf("off: %v", err)
	}
}

// The poll and the webhook report the same bank transaction: one grant whichever comes first.
func TestDBPayOSWebhookAndPollSameTransaction(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("both", "learner")
	oid, code := env.order(uid, "premium_1m")
	env.fake.Pay(code, 149000, "FT-BOTH")
	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(2)
		go func() { defer wg.Done(); _, _ = env.bill.GetMyOrder(ctx, uid, oid) }()
		go func() {
			defer wg.Done()
			_, _ = env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, code, 149000, "FT-BOTH", true), "")
		}()
	}
	wg.Wait()
	if env.blocks(uid) != 1 || env.paidAudits(oid) != 1 {
		t.Fatalf("blocks=%d audits=%d", env.blocks(uid), env.paidAudits(oid))
	}
	if n := env.count(`SELECT count(*) FROM payment_transactions WHERE reference = 'FT-BOTH'`); n != 1 {
		t.Fatalf("transactions = %d", n)
	}
}

func TestDBPayOSReconcile(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	uid := env.user("recon", "learner")
	// A paid order nobody polls (tab closed): the job grants it.
	paid, pc := env.order(uid, "premium_1m")
	env.fake.Pay(pc, 149000, "FT-RECON")
	// A pending one stays pending.
	pend, _ := env.order(uid, "premium_3m")
	env.set(env.now.Add(2 * time.Minute))
	st, err := env.bill.Reconcile(ctx)
	if err != nil || st.Paid != 1 || st.Checked < 2 {
		t.Fatalf("reconcile: %+v %v", st, err)
	}
	if env.blocks(uid) != 1 || env.paidAudits(paid) != 1 {
		t.Fatal("not granted by the job")
	}
	// Checked less than a minute ago: skipped by the next run.
	gets := env.fake.Gets.Load()
	if _, err := env.bill.Reconcile(ctx); err != nil || env.fake.Gets.Load() != gets {
		t.Fatalf("recheck within a minute: %d → %d", gets, env.fake.Gets.Load())
	}
	// Provider down: nothing changes, errors counted.
	env.set(env.now.Add(10 * time.Minute))
	env.fake.SetDown(true)
	st, _ = env.bill.Reconcile(ctx)
	var s string
	_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, pend).Scan(&s)
	if st.Errors == 0 || s != "pending" {
		t.Fatalf("down: %+v %s", st, s)
	}
	// A day later, still pending at payOS: one last check, then expired and the link canceled.
	env.fake.SetDown(false)
	env.set(env.now.Add(25 * time.Hour))
	cancels := env.fake.Cancels.Load()
	st, err = env.bill.Reconcile(ctx)
	_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, pend).Scan(&s)
	if err != nil || st.Expired != 1 || s != "expired" || env.fake.Cancels.Load() != cancels+1 {
		t.Fatalf("stale: %+v %v %s cancels=%d", st, err, s, env.fake.Cancels.Load())
	}
	if env.count(`SELECT count(*) FROM audit_log WHERE action = 'order.expire' AND target_id = $1`, pend.String()) != 1 {
		t.Fatal("expire audit")
	}
}

// ---------- renewal reminders ----------

type fakeMailer struct {
	mu   sync.Mutex
	sent []string // to|subject
	fail atomic.Bool
}

func (m *fakeMailer) Send(_ context.Context, to, subject, _ string) error {
	if m.fail.Load() {
		return errors.New("smtp down")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sent = append(m.sent, to+"|"+subject)
	return nil
}

func (m *fakeMailer) count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.sent)
}

// premiumBlock inserts a Premium block ending at end.
func (env *payEnv) premiumBlock(uid uuid.UUID, start, end time.Time) uuid.UUID {
	env.t.Helper()
	var id uuid.UUID
	if err := env.pool.QueryRow(context.Background(), `INSERT INTO subscriptions (user_id, plan_code, source, starts_at, ends_at, reason)
		VALUES ($1, 'premium', 'grant', $2, $3, 'test') RETURNING id`, uid, start, end).Scan(&id); err != nil {
		env.t.Fatal(err)
	}
	return id
}

func TestDBRenewalReminders(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	m := &fakeMailer{}
	rs := NewReminderService(repository.NewBilling(env.pool), m, true, "https://app.example")
	rs.SetClock(env.clock)
	uid := env.user("remind", "learner")
	end := env.now.Add(6*24*time.Hour + 12*time.Hour) // T-7 window
	sub := env.premiumBlock(uid, env.now.Add(-20*24*time.Hour), end)
	mine := func() int {
		return env.count(`SELECT count(*) FROM renewal_reminders WHERE user_id = $1 AND status = 'sent'`, uid)
	}
	sentTo := func() int {
		n := 0
		m.mu.Lock()
		defer m.mu.Unlock()
		for _, s := range m.sent {
			if len(s) > 0 && s[:len("remind@")] == "remind@" {
				n++
			}
		}
		return n
	}
	if _, err := rs.RunOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if sentTo() != 1 || mine() != 1 || env.count(`SELECT count(*) FROM renewal_reminders WHERE subscription_id = $1 AND kind = 't7'`, sub) != 1 {
		t.Fatalf("t7: sent=%d rows=%d", sentTo(), mine())
	}
	// Again in the same window, and from two "replicas" at once: nothing more.
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); _, _ = rs.RunOnce(ctx) }()
	}
	wg.Wait()
	if sentTo() != 1 {
		t.Fatalf("idempotency: sent %d", sentTo())
	}
	// T-3 with the SMTP server failing: failed row, retried by the next run (≤ 3 tries).
	env.set(end.Add(-2*24*time.Hour - 12*time.Hour))
	m.fail.Store(true)
	if st, _ := rs.RunOnce(ctx); st.Failed < 1 {
		t.Fatalf("failure not counted: %+v", st)
	}
	if env.count(`SELECT count(*) FROM renewal_reminders WHERE subscription_id = $1 AND kind = 't3' AND status = 'failed' AND attempts = 1`, sub) != 1 {
		t.Fatal("failed row")
	}
	m.fail.Store(false)
	_, _ = rs.RunOnce(ctx)
	if sentTo() != 2 || env.count(`SELECT count(*) FROM renewal_reminders WHERE subscription_id = $1 AND kind = 't3' AND status = 'sent' AND attempts = 2`, sub) != 1 {
		t.Fatalf("retry: sent=%d", sentTo())
	}
	// Renewed (a block stacked on the end): no T-1 for the old end.
	env.set(end.Add(-36 * time.Hour))
	env.premiumBlock(uid, end, end.Add(30*24*time.Hour))
	_, _ = rs.RunOnce(ctx)
	if sentTo() != 2 {
		t.Fatalf("reminder after renewal: %d", sentTo())
	}
	// Last day of grace of the new end.
	env.set(end.Add(30*24*time.Hour + 2*24*time.Hour + 12*time.Hour))
	_, _ = rs.RunOnce(ctx)
	if sentTo() != 3 || env.count(`SELECT count(*) FROM renewal_reminders WHERE user_id = $1 AND kind = 'grace'`, uid) != 1 {
		t.Fatalf("grace: %d", sentTo())
	}
	// Disabled accounts get nothing.
	uid2 := env.user("remind2", "learner")
	env.premiumBlock(uid2, env.now.Add(-24*time.Hour), env.now.Add(12*time.Hour))
	env.disable(uid2)
	_, _ = rs.RunOnce(ctx)
	if env.count(`SELECT count(*) FROM renewal_reminders WHERE user_id = $1`, uid2) != 0 {
		t.Fatal("disabled account reminded")
	}
	// SMTP not configured: nothing sent or recorded.
	uid3 := env.user("remind3", "learner")
	env.premiumBlock(uid3, env.now.Add(-24*time.Hour), env.now.Add(12*time.Hour))
	m2 := &fakeMailer{}
	off := NewReminderService(repository.NewBilling(env.pool), m2, false, "https://app.example")
	off.SetClock(env.clock)
	st, err := off.RunOnce(ctx)
	if err != nil || st.Due == 0 || st.Sent != 0 || m2.count() != 0 || env.count(`SELECT count(*) FROM renewal_reminders WHERE user_id = $1`, uid3) != 0 {
		t.Fatalf("smtp off: %+v %v", st, err)
	}
}
