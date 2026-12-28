package handler

// SUB-001 P3 round-4 review fixes on the real router + Postgres with the fake payOS provider:
// on an order paid BY HAND, payOS money is the granting payment (silent) only when its bank
// reference is the one the owner typed. The reviewer's H2 case (a cash receipt typed, then the
// learner's full payOS transfer) raises a possible_double_payment alert; H1 (same reference)
// stays silent and extra money after it is late; the webhook path behaves the same.

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/service"
)

func TestDBPayOSPaidByHandRefMismatchAPI(t *testing.T) {
	env, fake, bill := newPayOSAPIEnvBill(t, true)
	ctx := context.Background()
	_, owner := env.user("owner", "owner")
	alerts := func(oid uuid.UUID, kind string) int {
		return env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = $2`, oid, kind)
	}
	rewatch := func(oid uuid.UUID) {
		if _, err := env.pool.Exec(ctx, `UPDATE order_provider_codes SET checked_at = now() - interval '2 minutes' WHERE order_id = $1`, oid); err != nil {
			t.Fatal(err)
		}
	}
	reconcile := func() {
		if _, err := bill.Reconcile(ctx); err != nil {
			t.Fatal(err)
		}
	}
	// markPaid: the owner marks the order paid while payOS is down (the link cancel fails, so
	// the link can still take money).
	markPaid := func(name, typedRef string) (uuid.UUID, int64) {
		uid, tok := env.user(name, "learner")
		oid, code := env.payOSOrder(tok, uid, "premium_1m")
		fake.SetDown(true)
		r := env.do(http.MethodPost, "/api/admin/orders/"+oid.String()+"/mark-paid", owner, `{"paymentRef":"`+typedRef+`","amountVnd":149000,"reason":"paid"}`)
		env.expect(r, http.StatusOK, name+": mark paid")
		fake.SetDown(false)
		return oid, code
	}

	// H2: a cash receipt typed, then the learner's full payOS transfer: a possible double
	// payment, the owner checks (not silent, not a late payment).
	o2, c2 := markPaid("r4h2", "CASH_RECEIPT_7")
	fake.Pay(c2, 149000, "FT-R4-H2")
	reconcile()
	if n := env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = 'possible_double_payment' AND reference = 'FT-R4-H2'
		AND amount_vnd = 149000 AND (detail->>'paidByHand')::bool AND (detail->>'refMismatch')::bool AND detail->>'manualPaymentRef' = 'CASH_RECEIPT_7'`, o2); n != 1 ||
		alerts(o2, "late_payment") != 0 {
		t.Fatalf("H2: possible double payment %d, late %d", n, alerts(o2, "late_payment"))
	}
	if env.audits("order.late_payment", o2.String(), nil) != 1 {
		t.Fatal("H2: no audit row")
	}
	// The list API shows it with its kind.
	r := env.do(http.MethodGet, "/api/admin/alerts", owner, "")
	env.expect(r, http.StatusOK, "alerts")
	if !strings.Contains(r.body, `"kind":"possible_double_payment"`) || !strings.Contains(r.body, `"reference":"FT-R4-H2"`) {
		t.Fatalf("alerts API: %s", r.body)
	}
	// More money on the same link after that: beyond the order amount, late.
	fake.Pay(c2, 20000, "FT-R4-H2-MORE")
	rewatch(o2)
	reconcile()
	if n := env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = 'late_payment' AND reference = 'FT-R4-H2-MORE' AND amount_vnd = 20000`, o2); n != 1 {
		t.Fatalf("H2 more money: late %d", n)
	}

	// H1: the learner's own transfer under the typed reference (case and spaces ignored):
	// silent; extra money after it is late.
	o1, c1 := markPaid("r4h1", " ft-r4-h1 ")
	fake.Pay(c1, 149000, "FT-R4-H1")
	reconcile()
	if n := env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1`, o1); n != 0 {
		t.Fatalf("H1: alerts %d", n)
	}
	fake.Pay(c1, 50000, "FT-R4-H1X")
	rewatch(o1)
	reconcile()
	if n := env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = 'late_payment' AND reference = 'FT-R4-H1X' AND amount_vnd = 50000
		AND (detail->>'paidByHand')::bool`, o1); n != 1 || alerts(o1, "possible_double_payment") != 0 {
		t.Fatalf("H1 extra: late %d, possible double %d", n, alerts(o1, "possible_double_payment"))
	}

	// H3: the webhook brings a transfer with another reference to an order paid by hand.
	uid, tok := env.user("r4h3", "learner")
	o3, c3 := env.payOSOrder(tok, uid, "premium_1m")
	env.expect(env.do(http.MethodPost, "/api/admin/orders/"+o3.String()+"/mark-paid", owner, `{"paymentRef":"CASH-H3","amountVnd":149000,"reason":"cash"}`),
		http.StatusOK, "H3 mark paid")
	if r := env.hook(service.WebhookBody(apiHookKey, c3, 149000, "FT-R4-H3", true)); !strings.Contains(r.body, `"outcome":"already_paid"`) {
		t.Fatalf("H3 hook: %d %s", r.code, r.body)
	}
	if alerts(o3, "possible_double_payment") != 1 || alerts(o3, "late_payment") != 0 {
		t.Fatalf("H3: possible double %d, late %d", alerts(o3, "possible_double_payment"), alerts(o3, "late_payment"))
	}
}
