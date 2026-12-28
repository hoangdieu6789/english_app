package service

// SUB-001 P3 round-2 review fixes (DB tests): one bank transfer never pays two orders, money
// arriving after a grant is seen without the webhook, payOS errors other than "payment link
// not found" never expire an order (real PayOS client against an HTTP stand-in that answers
// 401 while the API key is wrong), and the link claim replaces the code the row really has.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

// ---------- one transfer, one grant ----------

// The reviewer's case end to end: a bank reference already recorded (and granted) for order A
// is reported again for order B — by B's own status (poll) and by a webhook for B. B is never
// granted; an owner alert names both orders. The other way round too (seen on B first).
func TestDBPayOSOneTransferNeverPaysTwoOrders(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	ua, ub := env.user("dupa", "learner"), env.user("dupb", "learner")
	oa, codeA := env.order(ua, "premium_1m")
	ob, codeB := env.order(ub, "premium_1m")
	ref := "FT-DUP-" + uuid.NewString()[:8]
	if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeA, 149000, ref, true), ""); err != nil || res.Outcome != "paid" {
		t.Fatalf("A paid: %+v %v", res, err)
	}
	// payOS (or a forged answer) now reports the same transfer on B's link.
	env.fake.Pay(codeB, 149000, ref)
	env.set(env.now.Add(time.Second))
	lo, err := env.bill.GetMyOrder(ctx, ub, ob)
	if err != nil || lo.Order.Status != "pending" || env.blocks(ub) != 0 {
		t.Fatalf("B after the poll: %+v %v blocks=%d", lo, err, env.blocks(ub))
	}
	res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeB, 149000, ref, true), "")
	if err != nil || res.Outcome != AlertDuplicateRef || env.blocks(ub) != 0 {
		t.Fatalf("B webhook: %+v %v blocks=%d", res, err, env.blocks(ub))
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'duplicate_reference' AND reference = $1 AND order_id = $2
		AND detail->>'recordedForOrder' = $3`, ref, ob, oa.String()); n != 1 {
		t.Fatalf("duplicate alerts = %d", n)
	}
	if env.blocks(ua) != 1 || env.paidAudits(oa) != 1 || env.paidAudits(ob) != 0 {
		t.Fatalf("grants: A %d B %d", env.blocks(ua), env.blocks(ub))
	}

	// Seen on C first (poll grants C), then a webhook for D carries it: D gets nothing.
	uc, ud := env.user("dupc", "learner"), env.user("dupd", "learner")
	oc, codeC := env.order(uc, "premium_1m")
	_, codeD := env.order(ud, "premium_1m")
	ref2 := "FT-DUP2-" + uuid.NewString()[:8]
	env.fake.Pay(codeC, 149000, ref2)
	env.set(env.now.Add(time.Second))
	if lo, err := env.bill.GetMyOrder(ctx, uc, oc); err != nil || lo.Order.Status != "paid" {
		t.Fatalf("C paid: %+v %v", lo, err)
	}
	if res, err := env.bill.HandleWebhook(ctx, WebhookBody(testHookKey, codeD, 149000, ref2, true), ""); err != nil || res.Outcome != AlertDuplicateRef {
		t.Fatalf("D webhook: %+v %v", res, err)
	}
	if env.blocks(uc) != 1 || env.blocks(ud) != 0 {
		t.Fatalf("grants: C %d D %d", env.blocks(uc), env.blocks(ud))
	}
}

// ---------- money after the grant, polling only ----------

// No webhook: a second (and third) transfer on the paid link is seen by the reconcile job and
// raises one late-payment alert per NEW bank transaction, keyed by that transaction's own
// reference; no second grant.
func TestDBPayOSSecondTransferAfterGrantPollingOnly(t *testing.T) {
	env := newPayEnv(t, time.Nanosecond)
	ctx := context.Background()
	uid := env.user("second", "learner")
	oid, code := env.order(uid, "premium_1m")
	env.fake.Pay(code, 149000, "FT-2X-1ST")
	env.set(env.now.Add(time.Second))
	if lo, err := env.bill.GetMyOrder(ctx, uid, oid); err != nil || lo.Order.Status != "paid" {
		t.Fatalf("paid: %+v %v", lo, err)
	}
	env.fake.Pay(code, 149000, "FT-2X-2ND")
	env.set(env.now.Add(2 * time.Minute))
	if st, err := env.bill.Reconcile(ctx); err != nil || st.Watched < 1 {
		t.Fatalf("reconcile: %+v %v", st, err)
	}
	env.fake.Pay(code, 50000, "FT-2X-3RD")
	env.set(env.now.Add(2 * time.Minute))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	for ref, amount := range map[string]int64{"FT-2X-2ND": 149000, "FT-2X-3RD": 50000} {
		if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'late_payment' AND order_id = $1 AND reference = $2 AND amount_vnd = $3`,
			oid, ref, amount); n != 1 {
			t.Fatalf("late alert for %s = %d", ref, n)
		}
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE order_id = $1`, oid); n != 2 || env.blocks(uid) != 1 {
		t.Fatalf("alerts %d blocks %d", n, env.blocks(uid))
	}
}

// ---------- the link claim takes the previous code from the row ----------

// A caller holding an old copy of the order (code A, two takeovers ago) claims the link: the
// code that is replaced (and canceled at payOS) is the row's current code B, not A.
func TestDBPayOSEnsureLinkUsesTheRowsCode(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	uid := env.user("stalecopy", "learner")
	oid, codeA, codeB := env.staleTakeover(uid)
	stale, err := env.bill.db.GetOrder(ctx, oid)
	if err != nil {
		t.Fatal(err)
	}
	stale.ProviderOrderCode.Int64 = codeA // the caller's copy from before the takeover
	// Link B failed later (e.g. payOS lost it): the order can be claimed again.
	if _, err := env.pool.Exec(ctx, `UPDATE payment_orders SET checkout_url = NULL, link_state = 'failed' WHERE id = $1`, oid); err != nil {
		t.Fatal(err)
	}
	env.set(env.now.Add(time.Second))
	linked, err := env.bill.ensureLink(ctx, stale)
	if err != nil || !linked.CheckoutUrl.Valid {
		t.Fatalf("claim: %+v %v", linked, err)
	}
	codeC := linked.ProviderOrderCode.Int64
	if codeC == codeA || codeC == codeB {
		t.Fatalf("new code %d (A %d, B %d)", codeC, codeA, codeB)
	}
	if n := env.count(`SELECT count(*) FROM order_provider_codes WHERE provider_order_code = $1 AND replaced_at IS NOT NULL`, codeB); n != 1 {
		t.Fatal("code B was not marked replaced (the stale copy's code A was used)")
	}
	if n := env.count(`SELECT count(*) FROM order_provider_codes WHERE order_id = $1 AND replaced_at IS NULL`, oid); n != 1 {
		t.Fatalf("current codes = %d", n)
	}
	if st, err := env.fake.GetStatus(ctx, codeB); err != nil || st.Status != PayOSCancelled {
		t.Fatalf("link B not canceled: %+v %v", st, err)
	}
}

// ---------- payOS errors: only code 101 is "unknown" ----------

// payOSStandIn is a minimal payOS merchant API over HTTP (signed answers, code 101 for an
// unknown link, 401 while the API key is "wrong"), so the real PayOS client runs.
type payOSStandIn struct {
	mu       sync.Mutex
	key      string
	denyAuth bool
	links    map[int64]*standInLink
	srv      *httptest.Server
	// Round 4: flap answers every other status call (GET) with 401; failCodes answers 500 for
	// those orderCodes only.
	flap      bool
	gets      int
	failCodes map[int64]bool
}

type standInLink struct {
	amount int64
	status string
	txns   []map[string]any
}

func newPayOSStandIn(t *testing.T, key string) *payOSStandIn {
	s := &payOSStandIn{key: key, links: map[int64]*standInLink{}, failCodes: map[int64]bool{}}
	s.srv = httptest.NewServer(http.HandlerFunc(s.serve))
	t.Cleanup(s.srv.Close)
	return s
}

func (s *payOSStandIn) setDeny(v bool) { s.mu.Lock(); s.denyAuth = v; s.mu.Unlock() }

func (s *payOSStandIn) pay(code, amount int64, ref string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	l := s.links[code]
	l.txns = append(l.txns, map[string]any{"reference": ref, "amount": amount, "accountNumber": "VQRQ1", "description": "SPK",
		"transactionDateTime": "2027-03-10 19:01:00", "virtualAccountName": nil, "virtualAccountNumber": nil, "counterAccountBankId": "970436",
		"counterAccountBankName": nil, "counterAccountName": "TRAN THI B", "counterAccountNumber": "0011223344556789"})
	paid := int64(0)
	for _, x := range l.txns {
		paid += x["amount"].(int64)
	}
	if paid >= l.amount {
		l.status = PayOSPaid
	}
}

func (s *payOSStandIn) write(w http.ResponseWriter, data map[string]any) {
	raw, _ := json.Marshal(data)
	sig, _ := PayOSSign(s.key, raw)
	b, _ := json.Marshal(map[string]any{"code": "00", "desc": "success", "data": json.RawMessage(raw), "signature": sig})
	_, _ = w.Write(b)
}

func (s *payOSStandIn) linkData(code int64, l *standInLink) map[string]any {
	paid := int64(0)
	for _, x := range l.txns {
		paid += x["amount"].(int64)
	}
	txns := make([]any, 0, len(l.txns))
	for _, x := range l.txns {
		txns = append(txns, x)
	}
	return map[string]any{"id": "pl" + strconv.FormatInt(code, 10), "orderCode": code, "amount": l.amount, "amountPaid": paid,
		"amountRemaining": l.amount - paid, "status": l.status, "createdAt": "2027-03-10T19:00:00+07:00", "transactions": txns,
		"canceledAt": nil, "cancellationReason": nil}
}

func (s *payOSStandIn) serve(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.denyAuth || r.Header.Get("x-api-key") != "akey" {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"code":"401","desc":"Unauthorized"}`))
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/v2/payment-requests")
	if r.Method == http.MethodGet {
		s.gets++
		if s.flap && s.gets%2 == 1 {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"code":"401","desc":"Unauthorized"}`))
			return
		}
		if c, err := strconv.ParseInt(strings.Trim(path, "/"), 10, 64); err == nil && s.failCodes[c] {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"code":"500","desc":"Internal error"}`))
			return
		}
	}
	if r.Method == http.MethodPost && path == "" {
		var req struct {
			OrderCode   int64  `json:"orderCode"`
			Amount      int64  `json:"amount"`
			Description string `json:"description"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		s.links[req.OrderCode] = &standInLink{amount: req.Amount, status: PayOSPending}
		s.write(w, map[string]any{"bin": "970422", "accountNumber": "VQRQ1", "accountName": "SPEAKUP", "amount": req.Amount,
			"description": req.Description, "orderCode": req.OrderCode, "currency": "VND", "paymentLinkId": "pl" + strconv.FormatInt(req.OrderCode, 10),
			"status": PayOSPending, "checkoutUrl": "https://pay.payos.vn/web/pl" + strconv.FormatInt(req.OrderCode, 10), "qrCode": "000201"})
		return
	}
	parts := strings.Split(strings.Trim(path, "/"), "/")
	code, _ := strconv.ParseInt(parts[0], 10, 64)
	l := s.links[code]
	if l == nil {
		_, _ = w.Write([]byte(`{"code":"101","desc":"Không tìm thấy thông tin link thanh toán","data":null}`))
		return
	}
	if r.Method == http.MethodPost && len(parts) == 2 && parts[1] == "cancel" && l.status == PayOSPending {
		l.status = PayOSCancelled
	}
	s.write(w, s.linkData(code, l))
}

// L1 live scenario: the learner paid at payOS, then the API key went wrong (every call 401)
// and a day passed. The order is NOT expired (an owner alert says payOS does not answer);
// once the key works again the next run grants it.
func TestDBPayOSWrongKeyNeverExpiresAPaidOrder(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	si := newPayOSStandIn(t, testHookKey)
	env.bill.UsePayments(NewPayOS(PayOSConfig{ClientID: "cid", APIKey: "akey", ChecksumKey: testHookKey, BaseURL: si.srv.URL}),
		PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: 5 * time.Second, CallTimeout: 5 * time.Second})
	uid := env.user("wrongkey", "learner")
	oid, code := env.order(uid, "premium_1m")
	si.pay(code, 149000, "FT-L1-PAID")
	si.setDeny(true)
	env.set(env.now.Add(25 * time.Hour))
	st, err := env.bill.Reconcile(ctx)
	if err != nil || st.Expired != 0 {
		t.Fatalf("reconcile with 401: %+v %v", st, err)
	}
	var status string
	_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, oid).Scan(&status)
	if status != "pending" || env.blocks(uid) != 0 {
		t.Fatalf("after 401 + 25 h: %s blocks=%d", status, env.blocks(uid))
	}
	// One provider-level outage alert (no order on it), not one per order.
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable' AND resolved_at IS NULL AND order_id IS NULL
		AND detail->>'lastError' LIKE '%HTTP 401%'`); n != 1 {
		t.Fatalf("provider_unavailable alerts = %d", n)
	}
	// A second run counts on the same alert.
	env.set(env.now.Add(10 * time.Minute))
	_, _ = env.bill.Reconcile(ctx)
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable' AND resolved_at IS NULL AND occurrences = 2
		AND last_seen_at > created_at`); n != 1 {
		t.Fatalf("provider_unavailable alerts after 2 runs = %d", n)
	}
	// The key is fixed: granted.
	si.setDeny(false)
	env.set(env.now.Add(10 * time.Minute))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	_ = env.pool.QueryRow(ctx, `SELECT status FROM payment_orders WHERE id = $1`, oid).Scan(&status)
	if status != "paid" || env.blocks(uid) != 1 || env.paidAudits(oid) != 1 {
		t.Fatalf("after the key is fixed: %s blocks=%d", status, env.blocks(uid))
	}
	// payOS answers again and nothing failed for the quiet period: the outage alert resolved
	// itself at the end of the next run.
	env.set(env.now.Add(OutageQuietPeriod))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if n := env.count(`SELECT count(*) FROM admin_alerts WHERE kind = 'provider_unavailable' AND resolved_at IS NULL`); n != 0 {
		t.Fatalf("open outage alerts after the key is fixed = %d", n)
	}
}

// Replaced codes follow the same rule: a 401 leaves the code unchecked (asked again); only
// code 101, once no link can still appear for it, marks it NOT_FOUND.
func TestDBPayOSReplacedCodeOnlyNotFoundIsFinal(t *testing.T) {
	env := newPayEnv(t, 5*time.Second)
	ctx := context.Background()
	si := newPayOSStandIn(t, testHookKey)
	env.bill.UsePayments(NewPayOS(PayOSConfig{ClientID: "cid", APIKey: "akey", ChecksumKey: testHookKey, BaseURL: si.srv.URL}),
		PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: 5 * time.Second, CallTimeout: 5 * time.Second})
	uid := env.user("replaced401", "learner")
	oid, _ := env.order(uid, "premium_1m")
	const ghost = int64(555555555555) // a replaced code payOS never made a link for
	if _, err := env.pool.Exec(ctx, `INSERT INTO order_provider_codes (provider_order_code, order_id, provider, created_at, replaced_at)
		VALUES ($1, $2, 'payos', $3, $3)`, ghost, oid, env.now); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = env.pool.Exec(context.Background(), `DELETE FROM order_provider_codes WHERE provider_order_code = $1`, ghost)
	})
	lastStatus := func() string {
		var s *string
		_ = env.pool.QueryRow(ctx, `SELECT last_status FROM order_provider_codes WHERE provider_order_code = $1`, ghost).Scan(&s)
		if s == nil {
			return ""
		}
		return *s
	}
	si.setDeny(true)
	env.set(env.now.Add(time.Hour))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := lastStatus(); got != "" {
		t.Fatalf("after 401: last_status = %q, want unchecked", got)
	}
	si.setDeny(false)
	env.set(env.now.Add(2 * time.Minute))
	if _, err := env.bill.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := lastStatus(); got != codeNotFound {
		t.Fatalf("after code 101: last_status = %q", got)
	}
}

// The error classes reach the service as the reconcile job needs them.
func TestProviderErrorClasses(t *testing.T) {
	if !errors.Is(ErrProviderNotFound, ErrProviderRejected) || errors.Is(ErrProviderUnavailable, ErrProviderRejected) {
		t.Fatal("error tree")
	}
}
