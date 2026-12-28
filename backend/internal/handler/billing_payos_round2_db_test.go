package handler

// SUB-001 P3 round-2 review fixes on the real router + Postgres with the fake payOS provider:
// the reviewer's re-split webhook is refused, the stored/returned webhook payload has no
// signature, mark paid closes the payOS link, and "check now" on a mismatch order is a
// read-only provider check.

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/service"
)

func (env *adminEnv) payOSOrder(tok string, uid uuid.UUID, price string) (uuid.UUID, int64) {
	env.t.Helper()
	env.acceptTerms(uid)
	env.expect(env.do(http.MethodPost, "/api/billing/orders", tok, `{"priceId":"`+price+`"}`), http.StatusCreated, "order")
	var oid uuid.UUID
	var code int64
	if err := env.pool.QueryRow(context.Background(), `SELECT id, provider_order_code FROM payment_orders WHERE user_id = $1 AND status = 'pending'`, uid).
		Scan(&oid, &code); err != nil {
		env.t.Fatal(err)
	}
	return oid, code
}

func (env *adminEnv) premiumBlocks(uid uuid.UUID) int {
	var n int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM subscriptions WHERE user_id = $1`, uid).Scan(&n)
	return n
}

// S1 live scenario: payOS signs a real transfer to order A whose memo is
// "SPKX&orderCode=<B>&paymentLinkId=z". Re-cut into a body that names order B, it carries the
// same genuine signature. Both bodies are refused (400) before the signature check; nothing is
// granted to anyone, and the stored trace keeps no signature.
func TestDBPayOSResplitWebhookAPI(t *testing.T) {
	env, _ := newPayOSAPIEnv(t, true)
	ua, toka := env.user("resplita", "learner")
	ub, tokb := env.user("resplitb", "learner")
	_, codeA := env.payOSOrder(toka, ua, "premium_1m")
	_, codeB := env.payOSOrder(tokb, ub, "premium_1m")
	genuine := map[string]any{"orderCode": codeA, "amount": 149000, "description": "SPKX&orderCode=" + jsonInt(codeB) + "&paymentLinkId=z",
		"accountNumber": "12345678", "reference": "FT-RESPLIT-API", "transactionDateTime": "2027-03-10 19:00:00", "currency": "VND",
		"paymentLinkId": "plA", "code": "00", "desc": "success"}
	raw, _ := json.Marshal(genuine)
	sig, _ := service.PayOSSign(apiHookKey, raw)
	forged := map[string]any{"orderCode": codeB, "amount": 149000, "description": "SPKX",
		"accountNumber": "12345678", "reference": "FT-RESPLIT-API", "transactionDateTime": "2027-03-10 19:00:00", "currency": "VND",
		"paymentLinkId": "z&orderCode=" + jsonInt(codeA) + "&paymentLinkId=plA", "code": "00", "desc": "success"}
	fraw, _ := json.Marshal(forged)
	s1, _ := service.PayOSSignatureData(raw)
	s2, _ := service.PayOSSignatureData(fraw)
	if s1 != s2 || !service.PayOSVerify(apiHookKey, fraw, sig) {
		t.Fatal("setup: the re-cut body must carry a valid signature")
	}
	for name, d := range map[string][]byte{"genuine": raw, "re-cut": fraw} {
		body, _ := json.Marshal(map[string]any{"code": "00", "desc": "success", "success": true, "data": json.RawMessage(d), "signature": sig})
		if r := env.hook(body); r.code != http.StatusBadRequest {
			t.Fatalf("%s: %d %s", name, r.code, r.body)
		}
	}
	if env.premiumBlocks(ua) != 0 || env.premiumBlocks(ub) != 0 {
		t.Fatalf("granted: A %d B %d", env.premiumBlocks(ua), env.premiumBlocks(ub))
	}
	var n int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM payment_transactions WHERE reference = 'FT-RESPLIT-API'`).Scan(&n)
	if n != 0 {
		t.Fatalf("transactions recorded: %d", n)
	}
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM payment_webhook_events WHERE payload::text LIKE '%' || $1 || '%'`, sig).Scan(&n)
	if n != 0 {
		t.Fatalf("a stored trace keeps the signature (%d rows)", n)
	}
	_, _ = env.pool.Exec(context.Background(), `DELETE FROM payment_webhook_events WHERE NOT signature_ok AND payload->>'reason' = 'invalid'`)
}

func jsonInt(n int64) string { b, _ := json.Marshal(n); return string(b) }

// The verified webhook's payload is stored and returned by GET /api/admin/orders/:id without
// the signature.
func TestDBPayOSWebhookPayloadNoSignatureAPI(t *testing.T) {
	env, _ := newPayOSAPIEnv(t, true)
	_, admin := env.user("admin", "admin")
	uid, tok := env.user("nosig", "learner")
	oid, code := env.payOSOrder(tok, uid, "premium_1m")
	if r := env.hook(service.WebhookBody(apiHookKey, code, 149000, "FT-NOSIG", true)); !strings.Contains(r.body, `"outcome":"paid"`) {
		t.Fatalf("hook: %d %s", r.code, r.body)
	}
	var stored string
	_ = env.pool.QueryRow(context.Background(), `SELECT payload::text FROM payment_webhook_events WHERE provider_order_code = $1 AND signature_ok`, code).Scan(&stored)
	if stored == "" || strings.Contains(stored, "signature") {
		t.Fatalf("stored payload = %s", stored)
	}
	r := env.do(http.MethodGet, "/api/admin/orders/"+oid.String(), admin, "")
	env.expect(r, http.StatusOK, "detail")
	if strings.Contains(r.body, "signature\"") || !strings.Contains(r.body, "FT-NOSIG") {
		t.Fatalf("detail = %s", r.body)
	}
}

// Mark paid on a pending payOS order closes its payOS link (it cannot be paid a second time).
func TestDBPayOSMarkPaidCancelsLinkAPI(t *testing.T) {
	env, fake := newPayOSAPIEnv(t, true)
	_, owner := env.user("owner", "owner")
	uid, tok := env.user("markpaid", "learner")
	oid, code := env.payOSOrder(tok, uid, "premium_1m")
	cancels := fake.Cancels.Load()
	r := env.do(http.MethodPost, "/api/admin/orders/"+oid.String()+"/mark-paid", owner, `{"paymentRef":"FT-HAND-1","amountVnd":149000,"reason":"bank app"}`)
	env.expect(r, http.StatusOK, "mark paid")
	st, err := fake.GetStatus(context.Background(), code)
	if err != nil || st.Status != service.PayOSCancelled || fake.Cancels.Load() != cancels+1 {
		t.Fatalf("link after mark paid: %+v %v cancels %d→%d", st, err, cancels, fake.Cancels.Load())
	}
}

// Check now on a mismatch order asks payOS (read-only): status and amount paid are shown,
// nothing is recorded or changed.
func TestDBPayOSCheckNowMismatchAPI(t *testing.T) {
	env, fake := newPayOSAPIEnv(t, true)
	_, owner := env.user("owner", "owner")
	uid, tok := env.user("mism", "learner")
	oid, code := env.payOSOrder(tok, uid, "premium_1m")
	if r := env.hook(service.WebhookBody(apiHookKey, code, 100000, "FT-MISM-1", true)); !strings.Contains(r.body, `"outcome":"mismatch"`) {
		t.Fatalf("mismatch hook: %d %s", r.code, r.body)
	}
	fake.Pay(code, 100000, "FT-MISM-1")
	fake.Pay(code, 49000, "FT-MISM-2") // the learner sent the rest later
	r := env.do(http.MethodPost, "/api/admin/orders/"+oid.String()+"/check", owner, `{}`)
	env.expect(r, http.StatusOK, "check now")
	if !strings.Contains(r.body, `"outcome":"mismatch"`) || !strings.Contains(r.body, `"providerStatus":"PAID"`) || !strings.Contains(r.body, `"amountPaid":149000`) ||
		!strings.Contains(r.body, `"checked":true`) || !strings.Contains(r.body, `"status":"mismatch"`) {
		t.Fatalf("check now = %s", r.body)
	}
	var txns int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM payment_transactions WHERE order_id = $1`, oid).Scan(&txns)
	if txns != 1 || env.premiumBlocks(uid) != 0 {
		t.Fatalf("read-only check changed things: txns %d blocks %d", txns, env.premiumBlocks(uid))
	}
	if env.audits("order.check", oid.String(), nil) != 1 {
		t.Fatal("check not audited")
	}
}
