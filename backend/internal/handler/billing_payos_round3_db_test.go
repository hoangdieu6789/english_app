package handler

// SUB-001 P3 round-3 review fixes on the real router + Postgres with the fake payOS provider:
// after a mark paid (owner, during a payOS outage) the learner's own payOS transfer is the
// granting payment (recorded, no late-payment alert); only money beyond the order amount is
// late. GET /api/admin/alerts lists the outage alert with its count and the total.

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/service"
)

func (env *adminEnv) alertCount(q string, args ...any) int {
	env.t.Helper()
	var n int
	if err := env.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		env.t.Fatal(err)
	}
	return n
}

// The reviewer's flow: the learner paid at payOS, the API key went wrong (every call fails),
// the owner marked the order paid with the learner's bank reference, the key was fixed and
// the reconcile job ran. No late-payment alert; the payOS transaction is recorded. Variants:
// the owner typed another reference (round 4: the payOS transfer may be a second payment, a
// possible_double_payment alert; extra money after it is late), the learner paid twice (the
// second transfer is late), and the webhook brings the transfer.
func TestDBPayOSMarkPaidDuringOutageNoLateAPI(t *testing.T) {
	env, fake, bill := newPayOSAPIEnvBill(t, true)
	ctx := context.Background()
	_, owner := env.user("owner", "owner")
	late := func(oid uuid.UUID) int {
		return env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = 'late_payment'`, oid)
	}
	recorded := func(oid uuid.UUID, ref string) int {
		return env.alertCount(`SELECT count(*) FROM payment_transactions WHERE order_id = $1 AND reference = $2 AND amount_vnd = 149000`, oid, ref)
	}
	rewatch := func(oid uuid.UUID) { // the watch asks a code again after a minute
		if _, err := env.pool.Exec(ctx, `UPDATE order_provider_codes SET checked_at = now() - interval '2 minutes' WHERE order_id = $1`, oid); err != nil {
			t.Fatal(err)
		}
	}
	markPaidInOutage := func(name, payRef, typedRef string, transfers int) (uuid.UUID, int64) {
		uid, tok := env.user(name, "learner")
		oid, code := env.payOSOrder(tok, uid, "premium_1m")
		for i := 0; i < transfers; i++ {
			ref := payRef
			if i > 0 {
				ref = payRef + "-2ND"
			}
			fake.Pay(code, 149000, ref)
		}
		fake.SetDown(true)
		r := env.do(http.MethodGet, "/api/billing/orders/"+oid.String(), tok, "")
		if !strings.Contains(r.body, `"status":"pending"`) {
			t.Fatalf("%s: poll during the outage: %s", name, r.body)
		}
		r = env.do(http.MethodPost, "/api/admin/orders/"+oid.String()+"/mark-paid", owner, `{"paymentRef":"`+typedRef+`","amountVnd":149000,"reason":"bank receipt"}`)
		env.expect(r, http.StatusOK, name+": mark paid")
		fake.SetDown(false)
		return oid, code
	}

	// (a) the owner typed the learner's bank reference.
	oa, _ := markPaidInOutage("mpoa", "FT-MPO-A", "FT-MPO-A", 1)
	if _, err := bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if late(oa) != 0 || recorded(oa, "FT-MPO-A") != 1 {
		t.Fatalf("(a) late alerts %d, recorded %d", late(oa), recorded(oa, "FT-MPO-A"))
	}

	// (b) the owner typed another reference (a cash receipt): the payOS transfer may be a
	// second payment, so the owner is asked to check (possible_double_payment, not silent);
	// a later extra transfer is late (for its amount).
	ob, codeB := markPaidInOutage("mpob", "FT-MPO-B", "receipt 7781", 1)
	if _, err := bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = 'possible_double_payment' AND reference = 'FT-MPO-B'
		AND amount_vnd = 149000 AND (detail->>'refMismatch')::bool AND detail->>'manualPaymentRef' = 'receipt 7781'`, ob); n != 1 || late(ob) != 0 || recorded(ob, "FT-MPO-B") != 1 {
		t.Fatalf("(b) possible double payment %d, late alerts %d, recorded %d", n, late(ob), recorded(ob, "FT-MPO-B"))
	}
	fake.Pay(codeB, 50000, "FT-MPO-B-EXTRA")
	rewatch(ob)
	if _, err := bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = 'late_payment' AND reference = 'FT-MPO-B-EXTRA'
		AND amount_vnd = 50000`, ob); n != 1 || late(ob) != 1 {
		t.Fatalf("(b) extra transfer: alerts %d (all late %d)", n, late(ob))
	}

	// (c) the learner paid twice before the outage: one transfer is the payment, the other
	// (149 000) is late — whichever order payOS lists them in, the typed reference wins.
	oc, _ := markPaidInOutage("mpoc", "FT-MPO-C", "FT-MPO-C-2ND", 2)
	if _, err := bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.alertCount(`SELECT count(*) FROM admin_alerts WHERE order_id = $1 AND kind = 'late_payment' AND reference = 'FT-MPO-C'
		AND amount_vnd = 149000 AND (detail->>'paidByHand')::bool`, oc); n != 1 || late(oc) != 1 {
		t.Fatalf("(c) late alerts %d (want FT-MPO-C)", late(oc))
	}

	// (d) the webhook brings the transfer of an order paid by hand: recorded, no alert.
	uid, tok := env.user("mpod", "learner")
	od, codeD := env.payOSOrder(tok, uid, "premium_1m")
	env.expect(env.do(http.MethodPost, "/api/admin/orders/"+od.String()+"/mark-paid", owner, `{"paymentRef":"FT-MPO-D","amountVnd":149000,"reason":"bank receipt"}`),
		http.StatusOK, "(d) mark paid")
	if r := env.hook(service.WebhookBody(apiHookKey, codeD, 149000, "FT-MPO-D", true)); !strings.Contains(r.body, `"outcome":"already_paid"`) {
		t.Fatalf("(d) hook: %d %s", r.code, r.body)
	}
	if late(od) != 0 || recorded(od, "FT-MPO-D") != 1 {
		t.Fatalf("(d) late %d recorded %d", late(od), recorded(od, "FT-MPO-D"))
	}
	if env.audits("order.late_payment", oa.String(), nil) != 0 || env.audits("order.late_payment", od.String(), nil) != 0 {
		t.Fatal("late-payment audits on orders paid by hand")
	}
}

// GET /api/admin/alerts: the outage alert comes first with its count and last seen time, and
// the answer has the total of open alerts.
func TestDBAdminAlertsOutageShapeAPI(t *testing.T) {
	env, _, _ := newPayOSAPIEnvBill(t, true)
	ctx := context.Background()
	_, admin := env.user("admin", "admin")
	if _, err := env.pool.Exec(ctx, `INSERT INTO admin_alerts (kind, detail, created_at, last_seen_at, occurrences)
		VALUES ('provider_unavailable', '{"lastError":"HTTP 401"}', now() - interval '1 hour', now(), 55)`); err != nil {
		t.Fatal(err)
	}
	r := env.do(http.MethodGet, "/api/admin/alerts", admin, "")
	env.expect(r, http.StatusOK, "alerts")
	var body struct {
		Items []struct {
			Kind       string          `json:"kind"`
			Count      int             `json:"count"`
			LastSeenAt *string         `json:"lastSeenAt"`
			Detail     json.RawMessage `json:"detail"`
		} `json:"items"`
		Total int `json:"total"`
	}
	if err := json.Unmarshal([]byte(r.body), &body); err != nil || len(body.Items) == 0 {
		t.Fatalf("alerts = %s %v", r.body, err)
	}
	a := body.Items[0]
	if a.Kind != "provider_unavailable" || a.Count != 55 || a.LastSeenAt == nil || !strings.Contains(string(a.Detail), "HTTP 401") || body.Total < 1 {
		t.Fatalf("alerts = %s", r.body)
	}
}
