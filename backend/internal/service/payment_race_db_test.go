package service

// SUB-001 P3 review fixes (DB): one payOS create call per order, takeover of a stale claim
// with a new orderCode, money on a replaced link, stale orders payOS does not know, owner
// alerts, and the grace / opt-out rules of the reminder e-mails.

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/repository/sqlcgen"
)

// pendingOrderID is the learner's only order.
func (env *payEnv) onlyOrder(uid uuid.UUID) uuid.UUID {
	env.t.Helper()
	var id uuid.UUID
	if err := env.pool.QueryRow(context.Background(), `SELECT id FROM payment_orders WHERE user_id = $1`, uid).Scan(&id); err != nil {
		env.t.Fatal(err)
	}
	return id
}

// 10 parallel "choose this price" requests while payOS is slow: exactly one payOS create
// call; every request gets the same order, either with the link or as pending (HTTP 202).
func TestDBPayOSParallelCreatesOneCall(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("race10", "learner")
	env.fake.SetCreateDelay(300 * time.Millisecond)
	var wg sync.WaitGroup
	var linked, pending, other atomic.Int32
	ids := make(chan uuid.UUID, 10)
	start := make(chan struct{})
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			o, _, err := env.bill.CreateOrder(ctx, uid, "premium_1m")
			switch {
			case err == nil && o.CheckoutUrl.Valid:
				linked.Add(1)
				ids <- o.ID
			case errors.Is(err, ErrLinkPending) && o != nil && !o.CheckoutUrl.Valid:
				pending.Add(1)
				ids <- o.ID
			default:
				other.Add(1)
				t.Errorf("create: %+v %v", o, err)
			}
		}()
	}
	close(start)
	wg.Wait()
	close(ids)
	if n := env.fake.Creates.Load(); n != 1 {
		t.Fatalf("payOS create calls = %d, want 1", n)
	}
	if linked.Load() < 1 || pending.Load() < 1 || other.Load() != 0 {
		t.Fatalf("linked=%d pending=%d other=%d", linked.Load(), pending.Load(), other.Load())
	}
	oid := env.onlyOrder(uid)
	for id := range ids {
		if id != oid {
			t.Fatalf("a request got another order %s", id)
		}
	}
	if n := env.count(`SELECT count(*) FROM order_provider_codes WHERE order_id = $1`, oid); n != 1 {
		t.Fatalf("orderCodes issued = %d", n)
	}
}

// Two parallel creates with a slow payOS: the loser polls (202) and then sees link A; paying
// link A grants Premium.
func TestDBPayOSTwoCreatesPayLinkA(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("race2", "learner")
	env.fake.SetCreateDelay(300 * time.Millisecond)
	type res struct {
		o   *sqlcgen.PaymentOrder
		err error
	}
	out := make(chan res, 2)
	for i := 0; i < 2; i++ {
		go func() {
			o, _, err := env.bill.CreateOrder(ctx, uid, "premium_1m")
			out <- res{o, err}
		}()
	}
	a, b := <-out, <-out
	if a.err != nil {
		a, b = b, a
	}
	if a.err != nil || !a.o.CheckoutUrl.Valid || !errors.Is(b.err, ErrLinkPending) || b.o == nil || b.o.ID != a.o.ID {
		t.Fatalf("winner %+v %v; loser %+v %v", a.o, a.err, b.o, b.err)
	}
	if env.fake.Creates.Load() != 1 {
		t.Fatalf("create calls = %d", env.fake.Creates.Load())
	}
	// The loser's page polls and gets link A.
	lo, err := env.bill.GetMyOrder(ctx, uid, b.o.ID)
	if err != nil || lo.LinkPending || lo.Order.CheckoutUrl.String != a.o.CheckoutUrl.String {
		t.Fatalf("loser poll: %+v %v", lo, err)
	}
	env.fake.Pay(a.o.ProviderOrderCode.Int64, 149000, "FT-RACE-A")
	env.set(env.now.Add(time.Second))
	lo, err = env.bill.GetMyOrder(ctx, uid, b.o.ID)
	if err != nil || lo.Order.Status != "paid" || lo.PremiumUntil == nil || env.blocks(uid) != 1 {
		t.Fatalf("paid on link A: %+v %v blocks=%d", lo, err, env.blocks(uid))
	}
}

// staleTakeover makes an order whose first payOS call (code A) hangs past the stale-claim
// time: a poll meanwhile takes over with code B and stores link B; A's late link is not
// stored (kept as a replaced code and canceled at payOS).
func (env *payEnv) staleTakeover(uid uuid.UUID) (oid uuid.UUID, codeA, codeB int64) {
	env.t.Helper()
	ctx := context.Background()
	var calls atomic.Int32
	env.fake.OnCreate = func(code int64) {
		if calls.Add(1) != 1 {
			return
		}
		codeA = code
		env.set(env.now.Add(env.bill.linkStaleAfter() + time.Second))
		id := env.onlyOrder(uid)
		lo, err := env.bill.GetMyOrder(ctx, uid, id)
		if err != nil || !lo.Order.CheckoutUrl.Valid || lo.Order.ProviderOrderCode.Int64 == code {
			env.t.Errorf("takeover poll: %+v %v", lo, err)
			return
		}
		codeB = lo.Order.ProviderOrderCode.Int64
	}
	defer func() { env.fake.OnCreate = nil }()
	o, created, err := env.bill.CreateOrder(ctx, uid, "premium_1m")
	if err != nil || !created || o.ProviderOrderCode.Int64 != codeB || codeA == 0 || codeA == codeB {
		env.t.Fatalf("create after takeover: %+v %v %v (A %d, B %d)", o, created, err, codeA, codeB)
	}
	if env.fake.Creates.Load() != 2 {
		env.t.Fatalf("create calls = %d", env.fake.Creates.Load())
	}
	if n := env.count(`SELECT count(*) FROM order_provider_codes WHERE order_id = $1 AND provider_order_code = $2 AND replaced_at IS NOT NULL`, o.ID, codeA); n != 1 {
		env.t.Fatal("code A not kept as replaced")
	}
	if n := env.count(`SELECT count(*) FROM order_provider_codes WHERE order_id = $1 AND provider_order_code = $2 AND replaced_at IS NULL`, o.ID, codeB); n != 1 {
		env.t.Fatal("code B not the current code")
	}
	return o.ID, codeA, codeB
}

// Money paid on the replaced link A is granted: by the order page's poll, by the reconcile
// job, and by the webhook (any orderCode ever issued maps to the order).
func TestDBPayOSPaidOnReplacedLink(t *testing.T) {
	ctx := context.Background()
	t.Run("poll", func(t *testing.T) {
		env := newPayEnv(t, time.Nanosecond)
		uid := env.user("oldpoll", "learner")
		oid, codeA, codeB := env.staleTakeover(uid)
		env.fake.Pay(codeA, 149000, "FT-OLD-POLL")
		env.set(env.now.Add(time.Second))
		cancels := env.fake.Cancels.Load()
		lo, err := env.bill.GetMyOrder(ctx, uid, oid)
		if err != nil || lo.Order.Status != "paid" || lo.PremiumUntil == nil || env.blocks(uid) != 1 || env.paidAudits(oid) != 1 {
			t.Fatalf("poll: %+v %v blocks=%d", lo, err, env.blocks(uid))
		}
		// The current link B is closed so it is not paid a second time.
		if env.fake.Cancels.Load() != cancels+1 {
			t.Fatalf("link B not canceled (code %d)", codeB)
		}
	})
	t.Run("reconcile", func(t *testing.T) {
		env := newPayEnv(t, 5*time.Second)
		uid := env.user("oldrecon", "learner")
		oid, codeA, _ := env.staleTakeover(uid)
		env.fake.Pay(codeA, 149000, "FT-OLD-RECON")
		env.set(env.now.Add(2 * time.Minute))
		if _, err := env.bill.Reconcile(ctx); err != nil {
			t.Fatal(err)
		}
		var st string
		_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, oid).Scan(&st)
		if st != "paid" || env.blocks(uid) != 1 {
			t.Fatalf("reconcile: %s blocks=%d", st, env.blocks(uid))
		}
	})
	t.Run("webhook", func(t *testing.T) {
		env := newPayEnv(t, 5*time.Second)
		uid := env.user("oldhook", "learner")
		oid, codeA, codeB := env.staleTakeover(uid)
		res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeA, 149000, "FT-OLD-HOOK", true), "")
		if err != nil || res.Outcome != "paid" || env.blocks(uid) != 1 || env.paidAudits(oid) != 1 {
			t.Fatalf("webhook on code A: %+v %v", res, err)
		}
		env.bill.Wait() // the cancels run after the answer (CODE-36)
		// Granted on the replaced code: the current link B is closed at payOS.
		if st, err := env.fake.GetStatus(ctx, codeB); err != nil || st.Status != PayOSCancelled {
			t.Fatalf("current link B after a grant on code A: %+v %v", st, err)
		}
	})
}

// The order was paid on link B; money then arrives on the replaced link A: the reconcile job
// finds it and raises a late-payment alert for the owner (refund), with no second grant.
func TestDBPayOSReplacedLinkAfterPaid(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("double", "learner")
	oid, codeA, codeB := env.staleTakeover(uid)
	env.fake.Pay(codeB, 149000, "FT-DBL-B")
	env.set(env.now.Add(time.Second))
	if lo, err := env.bill.GetMyOrder(ctx, uid, oid); err != nil || lo.Order.Status != "paid" {
		t.Fatalf("paid on B: %+v %v", lo, err)
	}
	env.fake.Pay(codeA, 149000, "FT-DBL-A")
	env.set(env.now.Add(2 * time.Minute))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if env.blocks(uid) != 1 {
		t.Fatalf("second grant: %d blocks", env.blocks(uid))
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'late_payment' AND order_id = $1 AND reference = 'FT-DBL-A'
		AND provider_order_code = $2 AND amount_vnd = 149000 AND resolved_at IS NULL`, oid, codeA); n != 1 {
		t.Fatalf("late payment alert rows = %d", n)
	}
	if n := env.count(`SELECT count(*) FROM audit_log WHERE action = 'order.late_payment' AND target_id = $1`, oid.String()); n != 1 {
		t.Fatalf("late payment audit rows = %d", n)
	}
	// The order is paid, so its codes are watched (a further transfer would be seen) until the
	// link expiry + grace, with one last check after that; then nothing is asked any more.
	env.set(env.now.Add(env.bill.pay.LinkTTL + env.bill.pay.PaidWatchGrace))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	gets := env.fake.Gets.Load()
	env.set(env.now.Add(2 * time.Minute))
	if _, err := env.bill.Reconcile(ctx); err != nil || env.fake.Gets.Load() != gets {
		t.Fatalf("codes asked after the watch ended: %d → %d %v", gets, env.fake.Gets.Load(), err)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE order_id = $1`, oid); n != 1 {
		t.Fatalf("alerts after the watch = %d, want the one late payment", n)
	}
	alerts, _, err := env.bill.OpenAlerts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, a := range alerts {
		if a.OrderID.Valid && uuid.UUID(a.OrderID.Bytes) == oid && a.Kind == AlertLatePayment && strings.HasPrefix(a.Email.String, "double@") {
			found = true
		}
	}
	if !found {
		t.Fatal("alert not in the open list")
	}
	// Resolving needs the owner role in the DB (an admin row is refused).
	admin := env.user("alertadmin", "admin")
	var aid int64
	_ = env.pool.QueryRow(ctx, `SELECT id FROM admin_alerts WHERE order_id = $1`, oid).Scan(&aid)
	if err := env.bill.ResolveAlert(ctx, Actor{ID: admin, Role: rbac.Owner}, aid); !errors.Is(err, ErrOutranked) {
		t.Fatalf("admin resolved an alert: %v", err)
	}
}

// Mismatch and unknown-order money raise owner alerts (once per bank reference).
func TestDBPayOSAlerts(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("alerts", "learner")
	oid, code := env.order(uid, "premium_1m")
	env.fake.Pay(code, 100000, "FT-ALERT-UNDER")
	for i := 0; i < 3; i++ {
		env.set(env.now.Add(time.Second))
		_, _ = env.bill.GetMyOrder(ctx, uid, oid)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'mismatch' AND order_id = $1 AND amount_vnd = 100000`, oid); n != 1 {
		t.Fatalf("mismatch alerts = %d", n)
	}
	ref := "FT-TEST-" + uuid.NewString()[:8]
	for i := 0; i < 2; i++ {
		if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, 987654321098, 50000, ref, true), ""); err != nil || res.Outcome != "unknown_order" {
			t.Fatalf("unknown: %+v %v", res, err)
		}
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'unknown_order' AND reference = $1 AND order_id IS NULL AND amount_vnd = 50000`, ref); n != 1 {
		t.Fatalf("unknown order alerts = %d", n)
	}
	_, _ = env.pool.Exec(ctx, `DELETE FROM payment_webhook_events WHERE provider_order_code = 987654321098`)
}

// An order whose link was never made (payOS down, then the learner left): after the window
// payOS does not know the code (rejected) and the order is expired, not left pending forever.
func TestDBPayOSStaleOrderRejectedExpires(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	uid := env.user("nolink", "learner")
	env.fake.SetDown(true)
	if _, _, err := env.bill.CreateOrder(ctx, uid, "premium_1m"); !errors.Is(err, ErrProviderUnavailable) {
		t.Fatalf("down: %v", err)
	}
	env.fake.SetDown(false)
	oid := env.onlyOrder(uid)
	env.set(env.now.Add(25 * time.Hour))
	st, err := env.bill.Reconcile(ctx)
	var s string
	_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, oid).Scan(&s)
	if err != nil || s != "expired" || st.Expired != 1 {
		t.Fatalf("stale rejected: %+v %v %s", st, err, s)
	}
	if n := env.count(`SELECT count(*) FROM audit_log WHERE action = 'order.expire' AND target_id = $1 AND detail->>'providerRejected' = 'true'`, oid.String()); n != 1 {
		t.Fatalf("expire audit = %d", n)
	}
	// Expired as "unknown to payOS": the owner is told.
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'expired_unknown' AND order_id = $1 AND resolved_at IS NULL`, oid); n != 1 {
		t.Fatalf("expired_unknown alerts = %d", n)
	}
}

// Renewed during grace (the new block starts after the old end): no "last day of grace" mail.
// Opted-out learners get no reminders; every mail has the unsubscribe link.
func TestDBRemindersGraceRenewalAndOptOut(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	m := &bodyMailer{}
	rs := NewReminderService(repository.NewBilling(env.pool), m, true, "https://app.example")
	rs.SetClock(env.clock)
	rs.UseOptOut([]byte("reminder-test-secret-reminder-test-secret"), "SpeakUp <no-reply@app.example>")

	// Ended 2.5 days ago (grace 3 days); renewed yesterday: a new block runs now.
	uid := env.user("gracerenew", "learner")
	end := env.now.Add(-60 * time.Hour)
	env.premiumBlock(uid, end.Add(-30*24*time.Hour), end)
	env.premiumBlock(uid, env.now.Add(-24*time.Hour), env.now.Add(29*24*time.Hour))
	// Same timing without a renewal: gets the grace mail.
	uid2 := env.user("gracenone", "learner")
	env.premiumBlock(uid2, end.Add(-30*24*time.Hour), end)
	if _, err := rs.RunOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.count(`SELECT count(*) FROM renewal_reminders WHERE user_id = $1`, uid); n != 0 {
		t.Fatalf("grace mail after renewing in grace: %d", n)
	}
	body := m.bodyTo("gracenone@")
	if body == "" || !strings.Contains(body, "https://app.example/unsubscribe?u="+uid2.String()+"&t="+rs.UnsubscribeToken(uid2)) ||
		!strings.Contains(body, "SpeakUp <no-reply@app.example>") {
		t.Fatalf("grace mail / footer: %q", body)
	}
	// Opt out with the link: no more reminders.
	uid3 := env.user("optout", "learner")
	env.premiumBlock(uid3, env.now.Add(-20*24*time.Hour), env.now.Add(12*time.Hour))
	if err := rs.Unsubscribe(ctx, uid3, "wrong"); !errors.Is(err, ErrBadUnsubscribe) {
		t.Fatalf("bad token: %v", err)
	}
	if err := rs.Unsubscribe(ctx, uid3, rs.UnsubscribeToken(uid3)); err != nil {
		t.Fatal(err)
	}
	if err := rs.Unsubscribe(ctx, uid3, rs.UnsubscribeToken(uid3)); err != nil {
		t.Fatalf("idempotent: %v", err)
	}
	if _, err := rs.RunOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.count(`SELECT count(*) FROM renewal_reminders WHERE user_id = $1`, uid3); n != 0 || m.bodyTo("optout@") != "" {
		t.Fatalf("opted-out learner reminded: %d", n)
	}
}

type bodyMailer struct {
	mu     sync.Mutex
	bodies map[string]string
}

func (m *bodyMailer) Send(_ context.Context, to, _, body string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.bodies == nil {
		m.bodies = map[string]string{}
	}
	m.bodies[to] = body
	return nil
}

func (m *bodyMailer) bodyTo(prefix string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	for to, b := range m.bodies {
		if strings.HasPrefix(to, prefix) {
			return b
		}
	}
	return ""
}
