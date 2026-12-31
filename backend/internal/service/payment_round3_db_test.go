package service

// SUB-001 P3 round-3 review fixes (DB tests): a payOS outage is ONE owner alert (count, last
// error, first/last seen) that resolves itself when payOS answers again, and never pushes
// money alerts out of the list; a top-up on a mismatch order is seen in polling-only mode; a
// grant also cancels replaced links whose earlier cancel failed; the duplicate-reference alert
// names both orders.

import (
	"context"
	"encoding/json"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The reviewer's flood: 55 abandoned checkouts while every payOS call answers 401, next to
// more than 50 open money alerts. One outage alert, every money alert listed; the key is
// fixed: the outage alert is resolved (by the system, audited).
func TestDBPayOSOutageIsOneAlert(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	si := newPayOSStandIn(t, testHookKey)
	env.bill.UsePayments(NewPayOS(PayOSConfig{ClientID: "cid", APIKey: "akey", ChecksumKey: testHookKey, BaseURL: si.srv.URL}),
		PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: 5 * time.Second, CallTimeout: 5 * time.Second})
	// Money alerts first: 3 real mismatches (underpaid) and 60 late payments on one order.
	var money []int64
	for i := 0; i < 3; i++ {
		uid := env.user("under"+strconv.Itoa(i), "learner")
		oid, code := env.order(uid, "premium_1m")
		si.pay(code, 100000, "FT-R3-UNDER-"+uuid.NewString()[:8])
		env.set(env.now.Add(6 * time.Second))
		if lo, err := env.bill.GetMyOrder(ctx, uid, oid); err != nil || lo.Order.Status != "mismatch" {
			t.Fatalf("mismatch %d: %+v %v", i, lo, err)
		}
	}
	host := env.user("latehost", "learner")
	hostOrder, _ := env.order(host, "premium_1m")
	for i := 0; i < 60; i++ {
		if _, err := env.pool.Exec(ctx, `INSERT INTO admin_alerts (kind, order_id, amount_vnd, reference, created_at) VALUES ('late_payment', $1, 1000, $2, $3)`,
			hostOrder, "FT-R3-LATE-"+uuid.NewString()[:12], env.now); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := env.pool.Query(ctx, `SELECT a.id FROM admin_alerts a JOIN payment_orders o ON o.id = a.order_id
		WHERE o.user_id IN (SELECT id FROM users WHERE email LIKE $1) AND a.resolved_at IS NULL`, "%@"+env.tag)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id int64
		_ = rows.Scan(&id)
		money = append(money, id)
	}
	rows.Close()
	if len(money) != 63 {
		t.Fatalf("money alerts = %d", len(money))
	}
	// 55 abandoned checkouts, then the API key goes wrong.
	for i := 0; i < 55; i++ {
		env.order(env.user("ab"+strconv.Itoa(i), "learner"), "premium_1m")
	}
	si.setDeny(true)
	env.set(env.now.Add(env.bill.pay.LinkTTL + 2*time.Hour))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable'`); n != 1 {
		t.Fatalf("outage alerts = %d, want 1", n)
	}
	var occ int
	var firstSeen, lastSeen time.Time
	var lastErr string
	if err := env.pool.QueryRow(ctx, `SELECT occurrences, created_at, last_seen_at, detail->>'lastError' FROM admin_alerts
		WHERE kind = 'provider_unavailable' AND resolved_at IS NULL`).Scan(&occ, &firstSeen, &lastSeen, &lastErr); err != nil {
		t.Fatal(err)
	}
	if occ < 55 || lastSeen.Before(firstSeen) || lastErr == "" {
		t.Fatalf("outage alert: occurrences %d first %v last %v err %q", occ, firstSeen, lastSeen, lastErr)
	}
	alerts, total, err := env.bill.OpenAlerts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(alerts) == 0 || alerts[0].Kind != AlertProviderUnavailable || total < 64 {
		t.Fatalf("list: %d items, total %d, first %q", len(alerts), total, alerts[0].Kind)
	}
	listed := map[int64]bool{}
	for _, a := range alerts {
		listed[a.ID] = true
	}
	for _, id := range money {
		if !listed[id] {
			t.Fatalf("money alert %d is not listed (%d items)", id, len(alerts))
		}
	}
	// The key is fixed: answered calls alone do not resolve it (round 4: sticky); a reconcile
	// run after the quiet period (no failure for 2 intervals) does.
	si.setDeny(false)
	env.set(env.now.Add(2 * time.Minute))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable' AND resolved_at IS NULL`); n != 1 {
		t.Fatalf("outage alert resolved before the quiet period: open %d", n)
	}
	env.set(env.now.Add(OutageQuietPeriod))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	var aid int64
	if err := env.pool.QueryRow(ctx, `SELECT id FROM admin_alerts WHERE kind = 'provider_unavailable' AND resolved_at IS NOT NULL
		AND resolved_by IS NULL AND (detail->>'autoResolved')::bool`).Scan(&aid); err != nil {
		t.Fatalf("outage alert not auto-resolved: %v", err)
	}
	if n := env.count(`SELECT count(*) FROM audit_log WHERE action = 'alert.resolve' AND target_id = $1 AND actor_id IS NULL
		AND (detail->>'auto')::bool`, strconv.FormatInt(aid, 10)); n != 1 {
		t.Fatalf("auto-resolve audits = %d", n)
	}
	// A new outage opens a new alert.
	si.setDeny(true)
	env.set(env.now.Add(2 * time.Minute))
	_, _ = env.bill.Reconcile(ctx)
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable' AND resolved_at IS NULL AND occurrences >= 1`); n != 1 {
		t.Fatalf("second outage: open alerts = %d", n)
	}
}

// Polling only: a top-up on a MISMATCH order (the learner sends the rest) is recorded and
// raises one late-payment alert; the first (underpaid) transfer is not raised again.
func TestDBPayOSMismatchTopUpPollingOnly(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("topup", "learner")
	oid, code := env.order(uid, "premium_1m")
	env.fake.Pay(code, 100000, "FT-TOP-1")
	env.set(env.now.Add(time.Second))
	if lo, err := env.bill.GetMyOrder(ctx, uid, oid); err != nil || lo.Order.Status != "mismatch" {
		t.Fatalf("mismatch: %+v %v", lo, err)
	}
	env.fake.Pay(code, 49000, "FT-TOP-2")
	env.set(env.now.Add(2 * time.Minute))
	if st, err := env.bill.Reconcile(ctx); err != nil || st.Watched < 1 {
		t.Fatalf("reconcile: %+v %v", st, err)
	}
	if n := env.count(`SELECT count(*) FROM payment_transactions WHERE order_id = $1 AND reference = 'FT-TOP-2' AND amount_vnd = 49000`, oid); n != 1 {
		t.Fatalf("top-up recorded = %d", n)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'late_payment' AND order_id = $1 AND reference = 'FT-TOP-2' AND amount_vnd = 49000
		AND detail->>'status' = 'mismatch'`, oid); n != 1 {
		t.Fatalf("top-up alert = %d", n)
	}
	env.set(env.now.Add(2 * time.Minute))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = 'late_payment'`, oid); n != 1 {
		t.Fatalf("late alerts after a second run = %d", n)
	}
	if env.blocks(uid) != 0 {
		t.Fatal("a mismatch order was granted")
	}
}

// A replaced link whose cancel failed (still PENDING at payOS) is cancelled when the order is
// granted on its current link by the webhook (and by a poll).
func TestDBPayOSGrantCancelsOpenReplacedLinks(t *testing.T) {
	for _, via := range []string{"webhook", "poll"} {
		t.Run(via, func(t *testing.T) {
			env := newPayEnv(t, time.Nanosecond)
			ctx := context.Background()
			uid := env.user("cancelold"+via, "learner")
			oid, codeA, codeB := env.staleTakeover(uid)
			// The cancel of A at the takeover "failed": the link is still open at payOS.
			env.fake.SetStatus(codeA, PayOSPending)
			if _, err := env.pool.Exec(ctx, `UPDATE order_provider_codes SET last_status = NULL WHERE provider_order_code = $1`, codeA); err != nil {
				t.Fatal(err)
			}
			if via == "webhook" {
				if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeB, 149000, "FT-R3-CB-"+via, true), ""); err != nil || res.Outcome != "paid" {
					t.Fatalf("webhook: %+v %v", res, err)
				}
				env.bill.Wait() // the cancels run after the answer (CODE-36)
			} else {
				env.fake.Pay(codeB, 149000, "FT-R3-CB-"+via)
				env.set(env.now.Add(time.Second))
				if lo, err := env.bill.GetMyOrder(ctx, uid, oid); err != nil || lo.Order.Status != "paid" {
					t.Fatalf("poll: %+v %v", lo, err)
				}
			}
			if st, err := env.fake.GetStatus(ctx, codeA); err != nil || st.Status != PayOSCancelled {
				t.Fatalf("replaced link A after the grant: %+v %v", st, err)
			}
			// The link that paid is never cancelled (the webhook test's fake link B stays
			// PENDING: the fake does not see webhook money; a cancel would close it).
			if st, err := env.fake.GetStatus(ctx, codeB); err != nil || st.Status == PayOSCancelled {
				t.Fatalf("paid link B: %+v %v", st, err)
			}
		})
	}
}

// The duplicate-reference alert names the other order by its code, so the owner checks both.
func TestDBPayOSDuplicateRefNamesBothOrders(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	ua, ub := env.user("dupna", "learner"), env.user("dupnb", "learner")
	oa, codeA := env.order(ua, "premium_1m")
	ob, codeB := env.order(ub, "premium_1m")
	ref := "FT-R3-DUP-" + uuid.NewString()[:8]
	if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeA, 149000, ref, true), ""); err != nil || res.Outcome != "paid" {
		t.Fatalf("A: %+v %v", res, err)
	}
	if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeB, 149000, ref, true), ""); err != nil || res.Outcome != AlertDuplicateRef {
		t.Fatalf("B: %+v %v", res, err)
	}
	var codeOfA string
	_ = env.pool.QueryRow(ctx, `SELECT code FROM payment_orders WHERE id = $1`, oa).Scan(&codeOfA)
	var raw []byte
	if err := env.pool.QueryRow(ctx, `SELECT detail FROM admin_alerts WHERE kind = 'duplicate_reference' AND order_id = $1`, ob).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var d map[string]any
	_ = json.Unmarshal(raw, &d)
	if d["recordedForOrderCode"] != codeOfA || d["recordedForOrder"] != oa.String() {
		t.Fatalf("detail = %s (A is %s)", raw, codeOfA)
	}
}

// A payer memo with "&key=" makes every payOS answer for THAT order fail the data checks: the
// order stays pending (never paid or expired on a refused answer) and gets its own owner alert
// (answer_refused, once); it is not counted as a payOS outage.
func TestDBPayOSRefusedAnswerIsAnOrderAlert(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	si := newPayOSStandIn(t, testHookKey)
	env.bill.UsePayments(NewPayOS(PayOSConfig{ClientID: "cid", APIKey: "akey", ChecksumKey: testHookKey, BaseURL: si.srv.URL}),
		PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: 5 * time.Second, CallTimeout: 5 * time.Second})
	uid := env.user("ampmemo", "learner")
	oid, code := env.order(uid, "premium_1m")
	si.pay(code, 149000, "FT-R3-AMP")
	si.mu.Lock()
	si.links[code].txns[0]["description"] = "SPK chuyen tien&orderCode=1"
	si.mu.Unlock()
	for i := 0; i < 2; i++ {
		env.set(env.now.Add(env.bill.pay.LinkTTL + 2*time.Hour))
		if _, err := env.bill.Reconcile(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var status string
	_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, oid).Scan(&status)
	if status != "pending" || env.blocks(uid) != 0 {
		t.Fatalf("order after refused answers: %s blocks %d", status, env.blocks(uid))
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'answer_refused' AND order_id = $1 AND detail->>'error' LIKE '%refused%'`, oid); n != 1 {
		t.Fatalf("answer_refused alerts = %d", n)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable'`); n != 0 {
		t.Fatalf("outage alerts = %d (a refused answer is not an outage)", n)
	}
}
