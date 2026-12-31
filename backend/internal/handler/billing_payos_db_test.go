package handler

// SUB-001 P3 API tests on the real router with a real Postgres and the fake payOS provider:
// the order page poll (DTO, IDOR), the public webhook (status codes, replay, bad signature,
// body limit, payOS off), the admin order detail and "check now" (owner only).

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

const apiHookKey = "api-hook-key"

const apiUnsubSecret = "api-unsubscribe-secret-api-unsubscribe-secret"

func newPayOSAPIEnv(t *testing.T, payos bool) (*adminEnv, *service.FakeProvider) {
	t.Helper()
	env, fake, _ := newPayOSAPIEnvBill(t, payos)
	return env, fake
}

// newPayOSAPIEnvBill also returns the billing service (tests that run the reconcile job).
func newPayOSAPIEnvBill(t *testing.T, payos bool) (*adminEnv, *service.FakeProvider, *service.BillingService) {
	t.Helper()
	env := newAdminEnv(t)
	pool := env.pool
	db := repository.NewBilling(pool)
	ent := service.NewEntitlementService(db, 0, 0)
	bill := service.NewBillingService(db, ent, service.BankConfig{}, service.DefaultCosts)
	var fake *service.FakeProvider
	if payos {
		fake = service.NewFakeProvider(apiHookKey)
		bill.UsePayments(fake, service.PaymentOptions{FrontendOrigin: "https://app.example", PollEvery: time.Nanosecond})
	}
	jwtAuth := middleware.NewJWTAuth(env.cfg)
	jwtAuth.SetAccessLookup(repository.NewAccessRepository(pool))
	jwtAuth.SetMetering(ent)
	h := handlersForTable()
	rs := service.NewReminderService(db, nil, false, "https://app.example")
	rs.UseOptOut([]byte(apiUnsubSecret), "")
	h.Billing = NewBillingHandler(ent, bill).WithReminders(rs)
	e := echo.New()
	e.HTTPErrorHandler = middleware.ErrorHandler(e, nil)
	RegisterRoutes(e, jwtAuth, nil, h)
	env.e = e
	t.Cleanup(func() {
		bg := context.Background()
		like := "%@" + env.tag
		_, _ = pool.Exec(bg, `DELETE FROM payment_webhook_events WHERE provider_order_code IN
			(SELECT provider_order_code FROM payment_orders WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1))`, like)
		_, _ = pool.Exec(bg, `DELETE FROM admin_alerts WHERE order_id IN (SELECT id FROM payment_orders WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1))`, like)
		_, _ = pool.Exec(bg, `DELETE FROM subscriptions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM payment_orders WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM app_events WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM admin_alerts WHERE kind = 'provider_unavailable'`)
	})
	t.Cleanup(bill.Wait) // runs first: background payOS cancels after webhooks (CODE-36)
	return env, fake, bill
}

func (env *adminEnv) acceptTerms(id uuid.UUID) {
	env.t.Helper()
	if _, err := env.pool.Exec(context.Background(), `UPDATE users SET terms_accepted_at = now(), terms_version = $2 WHERE id = $1`, id, service.TermsVersion); err != nil {
		env.t.Fatal(err)
	}
}

func (env *adminEnv) hook(body []byte) apiResp {
	env.t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/billing/payos/webhook", strings.NewReader(string(body)))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	env.e.ServeHTTP(rec, req)
	return apiResp{code: rec.Code, body: rec.Body.String()}
}

func jsonKeys(t *testing.T, raw json.RawMessage) string {
	t.Helper()
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return strings.Join(keys, ",")
}

func TestDBPayOSOrderAPI(t *testing.T) {
	env, fake := newPayOSAPIEnv(t, true)
	uid, tok := env.user("payer", "learner")
	env.acceptTerms(uid)
	r := env.do(http.MethodGet, "/api/billing/plans", tok, "")
	env.expect(r, http.StatusOK, "plans")
	if !strings.Contains(r.body, `"paymentMode":"payos"`) || !strings.Contains(r.body, `"paymentsEnabled":true`) || !strings.Contains(r.body, `"bank":null`) {
		t.Fatalf("plans = %s", r.body)
	}
	r = env.do(http.MethodPost, "/api/billing/orders", tok, `{"priceId":"premium_3m"}`)
	env.expect(r, http.StatusCreated, "create order")
	var created struct {
		Order struct {
			ID       uuid.UUID          `json:"id"`
			Provider string             `json:"provider"`
			PayOS    *payOSCheckoutJSON `json:"payos"`
			VietQR   *vietQRJSON        `json:"vietqr"`
		} `json:"order"`
	}
	_ = json.Unmarshal([]byte(r.body), &created)
	o := created.Order
	if o.Provider != "payos" || o.VietQR != nil || o.PayOS == nil || !strings.HasPrefix(o.PayOS.CheckoutURL, "https://pay.payos.vn/web/") ||
		!strings.HasPrefix(o.PayOS.QRImageURL, "https://img.vietqr.io/image/970422-VQRQFAKE") || o.PayOS.Amount != 379000 || len(o.PayOS.Description) != 9 {
		t.Fatalf("created = %s", r.body)
	}
	// Poll: the DTO keys, pending, pollAfterMs.
	r = env.do(http.MethodGet, "/api/billing/orders/"+o.ID.String(), tok, "")
	env.expect(r, http.StatusOK, "poll")
	var raw map[string]json.RawMessage
	_ = json.Unmarshal([]byte(r.body), &raw)
	if got := jsonKeys(t, []byte(r.body)); got != "linkPending,order,pollAfterMs,premiumUntil" {
		t.Fatalf("poll keys = %s", got)
	}
	if got := jsonKeys(t, raw["order"]); got != "amountVnd,code,createdAt,expired,expiresAt,id,months,paidAt,paymentRef,payos,plan,priceId,provider,status" {
		t.Fatalf("order keys = %s", got)
	}
	if !strings.Contains(r.body, `"pollAfterMs":3000`) || !strings.Contains(r.body, `"status":"pending"`) {
		t.Fatalf("poll = %s", r.body)
	}
	// Another learner: 404. Not a uuid: 404. No token: 401.
	_, tok2 := env.user("snoop", "learner")
	env.expect(env.do(http.MethodGet, "/api/billing/orders/"+o.ID.String(), tok2, ""), http.StatusNotFound, "IDOR")
	env.expect(env.do(http.MethodGet, "/api/billing/orders/nope", tok, ""), http.StatusNotFound, "bad id")
	env.expect(env.do(http.MethodGet, "/api/billing/orders/"+o.ID.String(), "", ""), http.StatusUnauthorized, "no token")
	// Paid at payOS: the next poll shows paid, premiumUntil, pollAfterMs 0, no checkout.
	var code int64
	_ = env.pool.QueryRow(context.Background(), `SELECT provider_order_code FROM payment_orders WHERE id = $1`, o.ID).Scan(&code)
	fake.Pay(code, 379000, "FT-API-1")
	r = env.do(http.MethodGet, "/api/billing/orders/"+o.ID.String(), tok, "")
	env.expect(r, http.StatusOK, "poll paid")
	if !strings.Contains(r.body, `"status":"paid"`) || !strings.Contains(r.body, `"pollAfterMs":0`) || strings.Contains(r.body, `"payos":{`) ||
		strings.Contains(r.body, `"premiumUntil":null`) {
		t.Fatalf("paid poll = %s", r.body)
	}
	// payOS down when a link is needed: 503 provider_unavailable (vi message).
	fake.SetDown(true)
	r = env.doReq(http.MethodPost, "/api/billing/orders", tok, "vi", `{"priceId":"premium_6m"}`)
	if r.code != http.StatusServiceUnavailable || r.errCode() != "provider_unavailable" || !strings.Contains(r.body, "payOS") {
		t.Fatalf("provider down: %d %s", r.code, r.body)
	}
}

func TestDBPayOSWebhookAPI(t *testing.T) {
	env, _ := newPayOSAPIEnv(t, true)
	uid, tok := env.user("hooker", "learner")
	env.acceptTerms(uid)
	r := env.do(http.MethodPost, "/api/billing/orders", tok, `{"priceId":"premium_1m"}`)
	env.expect(r, http.StatusCreated, "order")
	var code int64
	_ = env.pool.QueryRow(context.Background(), `SELECT provider_order_code FROM payment_orders WHERE user_id = $1`, uid).Scan(&code)

	env.expect(env.hook(service.WebhookBody("wrong", code, 149000, "FT-W1", true)), http.StatusUnauthorized, "bad signature")
	env.expect(env.hook([]byte(`{"nope":1}`)), http.StatusBadRequest, "invalid")
	env.expect(env.hook([]byte(strings.Repeat("x", WebhookMaxBody+1))), http.StatusRequestEntityTooLarge, "too large")
	good := service.WebhookBody(apiHookKey, code, 149000, "FT-W1", true)
	r = env.hook(good)
	if r.code != http.StatusOK || !strings.Contains(r.body, `"outcome":"paid"`) {
		t.Fatalf("paid: %d %s", r.code, r.body)
	}
	r = env.hook(good)
	if r.code != http.StatusOK || !strings.Contains(r.body, `"outcome":"duplicate"`) {
		t.Fatalf("replay: %d %s", r.code, r.body)
	}
	var blocks int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM subscriptions WHERE user_id = $1 AND source = 'payment'`, uid).Scan(&blocks)
	if blocks != 1 {
		t.Fatalf("blocks = %d", blocks)
	}
	// payOS off: the webhook route answers 404.
	off, _ := newPayOSAPIEnv(t, false)
	env.expect(off.hook(good), http.StatusNotFound, "payOS off")
}

func TestDBPayOSAdminOrderAPI(t *testing.T) {
	env, fake := newPayOSAPIEnv(t, true)
	_, owner := env.user("owner", "owner")
	_, admin := env.user("admin", "admin")
	uid, tok := env.user("learner", "learner")
	env.acceptTerms(uid)
	r := env.do(http.MethodPost, "/api/billing/orders", tok, `{"priceId":"premium_6m"}`)
	env.expect(r, http.StatusCreated, "order")
	var oid uuid.UUID
	var code int64
	_ = env.pool.QueryRow(context.Background(), `SELECT id, provider_order_code FROM payment_orders WHERE user_id = $1`, uid).Scan(&oid, &code)
	_ = env.hook(service.WebhookBody("wrong", code, 649000, "FT-A0", true)) // a bad call shows in the detail

	// List: provider columns.
	r = env.do(http.MethodGet, "/api/admin/orders?status=pending", admin, "")
	env.expect(r, http.StatusOK, "list")
	if !strings.Contains(r.body, `"provider":"payos"`) || !strings.Contains(r.body, `"providerOrderCode":`) || strings.Contains(r.body, `"checkoutUrl"`) {
		t.Fatalf("list = %s", r.body)
	}
	// Check now: owner only.
	r = env.do(http.MethodPost, "/api/admin/orders/"+oid.String()+"/check", admin, `{}`)
	if r.code != http.StatusForbidden {
		t.Fatalf("admin check now: %d %s", r.code, r.body)
	}
	fake.Pay(code, 649000, "FT-A1")
	r = env.do(http.MethodPost, "/api/admin/orders/"+oid.String()+"/check", owner, `{}`)
	env.expect(r, http.StatusOK, "check now")
	if !strings.Contains(r.body, `"outcome":"paid"`) || !strings.Contains(r.body, `"providerStatus":"PAID"`) || !strings.Contains(r.body, `"checked":true`) {
		t.Fatalf("check now = %s", r.body)
	}
	if env.audits("order.check", oid.String(), nil) != 1 {
		t.Fatal("check now not audited")
	}
	// Detail: transactions and webhook calls.
	r = env.do(http.MethodGet, "/api/admin/orders/"+oid.String(), admin, "")
	env.expect(r, http.StatusOK, "detail")
	var d adminOrderDetailJSON
	_ = json.Unmarshal([]byte(r.body), &d)
	if d.Order.Status != "paid" || len(d.Transactions) != 1 || d.Transactions[0].Reference != "FT-A1" || d.Transactions[0].Source != "check" ||
		len(d.Webhooks) != 1 || d.Webhooks[0].SignatureOK || !d.PayOSEnabled || d.Order.Email == "" {
		t.Fatalf("detail = %s", r.body)
	}
	env.expect(env.do(http.MethodGet, "/api/admin/orders/"+uuid.NewString(), admin, ""), http.StatusNotFound, "unknown order")
	// A manual order cannot be checked at payOS.
	var manual uuid.UUID
	if err := env.pool.QueryRow(context.Background(), `INSERT INTO payment_orders (code, user_id, price_id, plan_code, months, amount_vnd, expires_at)
		VALUES ('SPKMANU01', $1, 'premium_1m', 'premium', 1, 149000, now() + interval '1 day') RETURNING id`, uid).Scan(&manual); err != nil {
		t.Fatal(err)
	}
	r = env.do(http.MethodPost, "/api/admin/orders/"+manual.String()+"/check", owner, `{}`)
	if r.code != http.StatusConflict {
		t.Fatalf("manual check: %d %s", r.code, r.body)
	}
}

// Two parallel "choose this price" calls while payOS is slow: one with the link (201/200), one
// 202 {pending:true} (the page polls); a single payOS create call.
func TestDBPayOSCreatePendingAPI(t *testing.T) {
	env, fake := newPayOSAPIEnv(t, true)
	uid, tok := env.user("twice", "learner")
	env.acceptTerms(uid)
	fake.SetCreateDelay(300 * time.Millisecond)
	var wg sync.WaitGroup
	got := make([]apiResp, 2)
	for i := range got {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			got[i] = env.do(http.MethodPost, "/api/billing/orders", tok, `{"priceId":"premium_1m"}`)
		}(i)
	}
	wg.Wait()
	codes := []int{got[0].code, got[1].code}
	sort.Ints(codes)
	// The request that made the order is not always the one that wins the link claim: the
	// link maker answers 201 or 200 (reused order), the other 202.
	if (codes[0] != http.StatusCreated && codes[0] != http.StatusOK) || codes[1] != http.StatusAccepted || fake.Creates.Load() != 1 {
		t.Fatalf("codes %v creates %d: %s | %s", codes, fake.Creates.Load(), got[0].body, got[1].body)
	}
	for _, r := range got {
		if r.code == http.StatusAccepted && (!strings.Contains(r.body, `"pending":true`) || strings.Contains(r.body, `"payos":{`)) {
			t.Fatalf("202 body = %s", r.body)
		}
	}
}

func TestDBPayOSAlertsAPI(t *testing.T) {
	env, _ := newPayOSAPIEnv(t, true)
	_, owner := env.user("owner", "owner")
	_, admin := env.user("admin", "admin")
	uid, tok := env.user("learner", "learner")
	env.acceptTerms(uid)
	env.expect(env.do(http.MethodPost, "/api/billing/orders", tok, `{"priceId":"premium_1m"}`), http.StatusCreated, "order")
	var code int64
	_ = env.pool.QueryRow(context.Background(), `SELECT provider_order_code FROM payment_orders WHERE user_id = $1`, uid).Scan(&code)
	if r := env.hook(service.WebhookBody(apiHookKey, code, 1000, "FT-ALERT-API", true)); !strings.Contains(r.body, `"outcome":"mismatch"`) {
		t.Fatalf("mismatch hook: %d %s", r.code, r.body)
	}
	env.expect(env.do(http.MethodGet, "/api/admin/alerts", tok, ""), http.StatusForbidden, "learner")
	r := env.do(http.MethodGet, "/api/admin/alerts", admin, "")
	env.expect(r, http.StatusOK, "alerts")
	var list struct {
		Items []struct {
			ID        int64   `json:"id"`
			Kind      string  `json:"kind"`
			OrderCode *string `json:"orderCode"`
			Email     *string `json:"email"`
			AmountVND *int64  `json:"amountVnd"`
			Reference *string `json:"reference"`
		} `json:"items"`
	}
	_ = json.Unmarshal([]byte(r.body), &list)
	var id int64
	for _, a := range list.Items {
		if a.Reference != nil && *a.Reference == "FT-ALERT-API" && a.Kind == "mismatch" && a.OrderCode != nil && a.Email != nil && *a.AmountVND == 1000 {
			id = a.ID
		}
	}
	if id == 0 {
		t.Fatalf("alerts = %s", r.body)
	}
	path := "/api/admin/alerts/" + strconv.FormatInt(id, 10) + "/resolve"
	env.expect(env.do(http.MethodPost, path, admin, `{}`), http.StatusForbidden, "admin resolve")
	env.expect(env.do(http.MethodPost, path, owner, `{}`), http.StatusNoContent, "owner resolve")
	env.expect(env.do(http.MethodPost, path, owner, `{}`), http.StatusNotFound, "resolve twice")
	env.expect(env.do(http.MethodPost, "/api/admin/alerts/x/resolve", owner, `{}`), http.StatusBadRequest, "bad id")
	if env.audits("alert.resolve", strconv.FormatInt(id, 10), nil) != 1 {
		t.Fatal("resolve not audited")
	}
	if r := env.do(http.MethodGet, "/api/admin/alerts", admin, ""); strings.Contains(r.body, "FT-ALERT-API") {
		t.Fatalf("resolved alert still open: %s", r.body)
	}
}

func TestDBRemindersUnsubscribeAPI(t *testing.T) {
	env, _ := newPayOSAPIEnv(t, false)
	uid, _ := env.user("unsub", "learner")
	rs := service.NewReminderService(nil, nil, false, "https://app.example")
	rs.UseOptOut([]byte(apiUnsubSecret), "")
	tok := rs.UnsubscribeToken(uid)
	env.expect(env.do(http.MethodPost, "/api/reminders/unsubscribe", "", `{"u":"`+uid.String()+`","t":"wrong"}`), http.StatusBadRequest, "bad token")
	env.expect(env.do(http.MethodPost, "/api/reminders/unsubscribe", "", `{"u":"nope","t":"`+tok+`"}`), http.StatusBadRequest, "bad uuid")
	for i := 0; i < 2; i++ {
		r := env.do(http.MethodPost, "/api/reminders/unsubscribe", "", `{"u":"`+uid.String()+`","t":"`+tok+`"}`)
		env.expect(r, http.StatusOK, "unsubscribe")
	}
	var opted bool
	_ = env.pool.QueryRow(context.Background(), `SELECT reminders_opt_out_at IS NOT NULL FROM users WHERE id = $1`, uid).Scan(&opted)
	if !opted {
		t.Fatal("not opted out")
	}
}
