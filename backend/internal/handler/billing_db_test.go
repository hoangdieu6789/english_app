package handler

// SUB-001 P2 API tests on the real router with a real Postgres (skipped without
// TEST_DATABASE_URL; a failure with CI_REQUIRE_DB=1).

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

func newBillingAPIEnv(t *testing.T, bank service.BankConfig) *adminEnv {
	return newBillingAPIEnvWith(t, bank, nil)
}

// newBillingAPIEnvWith lets a test plug real services into the router (with nil, the table
// handlers: routes that need a service are only reached up to their middleware).
func newBillingAPIEnvWith(t *testing.T, bank service.BankConfig, mutate func(h *Handlers, pool *pgxpool.Pool)) *adminEnv {
	t.Helper()
	env := newAdminEnv(t)
	env.cfg.SignupAllowedEmails = "" // anyone may sign up (to see the reverse trial)
	pool := env.pool
	users := repository.NewUserRepository(pool)
	authSvc := service.NewAuthService(users, repository.NewRefreshTokenRepository(pool), env.cfg)
	authSvc.UseTransactions(repository.NewAuthTxRunner(pool))
	adminRepo, adminTx := repository.NewAdminRepository(pool), repository.NewAdminTxRunner(pool)
	authSvc.EnableInvites(adminRepo, adminTx)
	db := repository.NewBilling(pool)
	ent := service.NewEntitlementService(db, 0, 0)
	bill := service.NewBillingService(db, ent, bank, service.DefaultCosts)
	jwtAuth := middleware.NewJWTAuth(env.cfg)
	jwtAuth.SetAccessLookup(repository.NewAccessRepository(pool))
	jwtAuth.SetMetering(ent)
	h := handlersForTable()
	h.Auth = NewAuthHandler(authSvc, env.cfg)
	h.Auth.SetSignupHook(func(ctx context.Context, id uuid.UUID) { _ = ent.StartTrial(ctx, id) })
	h.Admin = NewAdminHandler(service.NewAdminService(adminRepo, adminTx, env.cfg))
	h.Billing = NewBillingHandler(ent, bill)
	if mutate != nil {
		mutate(&h, pool)
	}
	e := echo.New()
	e.HTTPErrorHandler = middleware.ErrorHandler(e, nil)
	RegisterRoutes(e, jwtAuth, nil, h)
	env.e = e
	t.Cleanup(func() { // runs before newAdminEnv's clean-up (orders block the user delete)
		bg := context.Background()
		like := "%@" + env.tag
		// audit_log is append-only (P1 trigger): its rows stay.
		_, _ = pool.Exec(bg, `DELETE FROM subscriptions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM payment_orders WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM app_events WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
		_, _ = pool.Exec(bg, `DELETE FROM usage_events WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like)
	})
	return env
}

var testBank = service.BankConfig{BIN: "970436", AccountNo: "0123456789", AccountName: "NGUYEN VAN A", BankName: "Vietcombank"}

func TestDBEntitlementsTrialAndDTO(t *testing.T) {
	env := newBillingAPIEnv(t, service.BankConfig{})
	r := env.do(http.MethodPost, "/api/auth/register", "",
		`{"email":"`+env.email("newbie")+`","password":"`+dbTestPassword+`","acceptTerms":true}`)
	env.expect(r, http.StatusCreated, "register")
	var access *http.Cookie
	for _, c := range r.cookies {
		if c.Name == middleware.AccessTokenCookieName {
			access = c
		}
	}
	if access == nil {
		t.Fatal("no access cookie")
	}
	r = env.do(http.MethodGet, "/api/me/entitlements", "", "", access)
	env.expect(r, http.StatusOK, "entitlements")
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(r.body), &raw); err != nil {
		t.Fatal(err)
	}
	keys := make([]string, 0, len(raw))
	for k := range raw {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	if got := strings.Join(keys, ","); got != "banner,endsAt,graceEndsAt,inGrace,lastPremiumEndedAt,now,plan,startedAt,trialUsed,usage" {
		t.Fatalf("entitlements keys = %s", got)
	}
	var e entitlementsJSON
	_ = json.Unmarshal([]byte(r.body), &e)
	if e.Plan != "trial" || e.EndsAt == nil || e.EndsAt.Sub(time.Now()) < 6*24*time.Hour || !e.TrialUsed {
		t.Fatalf("plan = %+v", e)
	}
	var mock *metricUsageJSON
	for i, u := range e.Usage {
		if u.Metric == "mock_tests" {
			mock = &e.Usage[i]
		}
	}
	if mock == nil || mock.Period != "total" || mock.Limit != 3 || mock.Used != 0 {
		t.Fatalf("trial mock tests = %+v", mock)
	}
	if len(e.Usage) != 6 {
		t.Fatalf("usage rows = %d, want 6", len(e.Usage))
	}
	// Plans: bank transfer off, no founding price for a new account.
	r = env.do(http.MethodGet, "/api/billing/plans", "", "", access)
	env.expect(r, http.StatusOK, "plans")
	if !strings.Contains(r.body, `"paymentsEnabled":false`) || strings.Contains(r.body, "founding_") || !strings.Contains(r.body, `"priceVnd":379000`) {
		t.Fatalf("plans = %s", r.body)
	}
	r = env.do(http.MethodPost, "/api/billing/orders", "", `{"priceId":"premium_1m"}`, access)
	if r.code != http.StatusServiceUnavailable || r.errCode() != "payments_off" {
		t.Fatalf("order with payments off: %d %s", r.code, r.body)
	}
	// Events: whitelisted names only.
	env.expect(env.do(http.MethodPost, "/api/events", "", `{"name":"paywall_shown","props":{"metric":"ielts_grading"}}`, access), http.StatusNoContent, "event")
	env.expect(env.do(http.MethodPost, "/api/events", "", `{"name":"order.paid"}`, access), http.StatusBadRequest, "bad event")
}

func TestDBMeterOnTheRealRouter(t *testing.T) {
	env := newBillingAPIEnv(t, service.BankConfig{})
	uid, tok := env.user("free", "learner")
	// Free ai_feedback = 3/day: fill the counter, then the 4th call is refused before the
	// handler (which has no service here and would panic).
	today := time.Now().UTC()
	if _, err := env.pool.Exec(context.Background(), `INSERT INTO usage_counters (user_id, metric, period, period_start, used)
		VALUES ($1, 'ai_feedback', 'day', $2, 3)`, uid, repository.Date(today)); err != nil {
		t.Fatal(err)
	}
	r := env.doReq(http.MethodPost, "/api/coach/sample", tok, "vi", `{}`)
	if r.code != http.StatusTooManyRequests {
		t.Fatalf("over the limit: %d %s", r.code, r.body)
	}
	var b middleware.QuotaBody
	_ = json.Unmarshal([]byte(r.body), &b)
	if b.Code != "quota_exceeded" || b.Metric != "ai_feedback" || b.Limit != 3 || b.Plan != "free" || !b.Upgrade || b.ResetsAt == nil ||
		!strings.Contains(b.Message, "góp ý AI") {
		t.Fatalf("429 body = %+v", b)
	}
	var events int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM app_events WHERE user_id = $1 AND name = 'quota_exceeded'`, uid).Scan(&events)
	if events != 1 {
		t.Fatalf("quota_exceeded events = %d", events)
	}
	// Mock test start: Free 1/month; the 2nd start of the month is a 429 (the paywall).
	r = env.do(http.MethodPost, "/api/ielts/mock-tests", tok, "")
	env.expect(r, http.StatusCreated, "first mock test")
	r = env.do(http.MethodPost, "/api/ielts/mock-tests", tok, "")
	if r.code != http.StatusTooManyRequests || !strings.Contains(r.body, `"metric":"mock_tests"`) || !strings.Contains(r.body, `"period":"month"`) {
		t.Fatalf("second mock test: %d %s", r.code, r.body)
	}
}

func TestDBBillingAdminAPI(t *testing.T) {
	env := newBillingAPIEnv(t, testBank)
	ownerID, owner := env.user("owner", "owner")
	adminID, admin := env.user("admin", "admin")
	learnerID, learner := env.user("learner", "learner")
	_ = ownerID

	// Plans & limits: read for admins, write for the owner only (audited).
	env.expect(env.do(http.MethodGet, "/api/admin/plans", admin, ""), http.StatusOK, "admin reads plans")
	env.expect(env.do(http.MethodGet, "/api/admin/plans", learner, ""), http.StatusForbidden, "learner reads plans")
	change := `{"limits":[{"plan":"free","metric":"tts_clips","period":"day","max":31}],"reason":"test"}`
	env.expect(env.do(http.MethodPut, "/api/admin/plans", admin, change), http.StatusForbidden, "admin writes plans")
	env.expect(env.do(http.MethodPut, "/api/admin/plans", learner, change), http.StatusForbidden, "learner writes plans")
	env.expect(env.do(http.MethodPut, "/api/admin/plans", owner, `{"limits":[{"plan":"free","metric":"x","period":"day","max":1}],"reason":"t"}`), http.StatusBadRequest, "bad metric")
	env.expect(env.do(http.MethodPut, "/api/admin/plans", owner, `{"limits":[{"plan":"free","metric":"tts_clips","period":"day","max":31}]}`), http.StatusBadRequest, "no reason")
	r := env.do(http.MethodPut, "/api/admin/plans", owner, change)
	env.expect(r, http.StatusOK, "owner writes plans")
	if !strings.Contains(r.body, `{"plan":"free","metric":"tts_clips","period":"day","max":31}`) {
		t.Fatalf("plans after write: %s", r.body)
	}
	t.Cleanup(func() {
		_, _ = env.pool.Exec(context.Background(), `UPDATE plan_limits SET max_units = 30 WHERE plan_code = 'free' AND metric = 'tts_clips' AND period = 'day'`)
	})
	if n := env.audits("plans.update", "catalog", nil); n < 1 {
		t.Fatalf("plans.update audits = %d", n)
	}

	// Grant: admin → learner ok; admin → self / owner 403; learner → anyone 403.
	path := "/api/admin/users/" + learnerID.String() + "/grant"
	r = env.do(http.MethodPost, path, admin, `{"plan":"premium","days":30,"reason":"pilot"}`)
	env.expect(r, http.StatusCreated, "admin grants")
	if !strings.Contains(r.body, `"source":"grant"`) {
		t.Fatalf("grant body: %s", r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+adminID.String()+"/grant", admin, `{"days":30,"reason":"me"}`), http.StatusForbidden, "admin grants self")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+ownerID.String()+"/grant", admin, `{"days":30,"reason":"x"}`), http.StatusForbidden, "admin grants owner")
	env.expect(env.do(http.MethodPost, path, learner, `{"days":30,"reason":"x"}`), http.StatusForbidden, "learner grants")
	env.expect(env.do(http.MethodPost, path, admin, `{"days":0,"reason":"x"}`), http.StatusBadRequest, "0 days")
	r = env.do(http.MethodGet, "/api/admin/users/"+learnerID.String()+"/billing", admin, "")
	env.expect(r, http.StatusOK, "user billing")
	if !strings.Contains(r.body, `"plan":"premium"`) {
		t.Fatalf("user billing: %s", r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+learnerID.String()+"/usage/reset", admin, `{"metric":"speech_scoring"}`), http.StatusOK, "reset")
	env.expect(env.do(http.MethodPost, "/api/admin/users/"+learnerID.String()+"/usage/reset", admin, `{"metric":"nope"}`), http.StatusBadRequest, "reset bad metric")

	// Orders: no order before the terms are accepted (403 terms_required); accept-terms then
	// create (VietQR data); owner marks paid (reference + exact amount), idempotent; admin can
	// read but not mark paid.
	r = env.do(http.MethodPost, "/api/billing/orders", learner, `{"priceId":"premium_1m"}`)
	if r.code != http.StatusForbidden || r.errCode() != "terms_required" {
		t.Fatalf("order without terms: %d %s", r.code, r.body)
	}
	r = env.do(http.MethodGet, "/api/billing/plans", learner, "")
	if !strings.Contains(r.body, `"termsAccepted":false`) || !strings.Contains(r.body, `"termsVersion":"`+service.TermsVersion+`"`) {
		t.Fatalf("plans terms fields: %s", r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/me/accept-terms", learner, `{"version":"old"}`), http.StatusBadRequest, "old terms version")
	env.expect(env.do(http.MethodPost, "/api/me/accept-terms", learner, `{"version":"`+service.TermsVersion+`"}`), http.StatusOK, "accept terms")
	if n := env.audits("terms.accept", learnerID.String(), &learnerID); n != 1 {
		t.Fatalf("terms.accept audits = %d", n)
	}
	r = env.do(http.MethodPost, "/api/billing/orders", learner, `{"priceId":"premium_1m"}`)
	env.expect(r, http.StatusCreated, "create order")
	var co createdOrderJSON
	_ = json.Unmarshal([]byte(r.body), &co)
	if co.Order.VietQR == nil || co.Order.VietQR.Amount != 149000 || co.Order.VietQR.Content != co.Order.Code || co.Order.VietQR.BankName != "Vietcombank" ||
		!strings.HasPrefix(co.Order.VietQR.ImageURL, "https://img.vietqr.io/image/970436-0123456789-compact2.png?") {
		t.Fatalf("order = %s", r.body)
	}
	env.expect(env.do(http.MethodPost, "/api/billing/orders", learner, `{"priceId":"founding_1m"}`), http.StatusBadRequest, "founding price without grant")
	r = env.do(http.MethodGet, "/api/admin/orders?status=pending&q="+co.Order.Code, admin, "")
	env.expect(r, http.StatusOK, "admin lists orders")
	if !strings.Contains(r.body, co.Order.Code) || !strings.Contains(r.body, env.email("learner")) {
		t.Fatalf("orders list: %s", r.body)
	}
	env.expect(env.do(http.MethodGet, "/api/admin/orders?status=bogus", admin, ""), http.StatusBadRequest, "bad status")
	mark := "/api/admin/orders/" + co.Order.ID.String() + "/mark-paid"
	env.expect(env.do(http.MethodPost, mark, admin, `{"paymentRef":"FT1","amountVnd":149000}`), http.StatusForbidden, "admin marks paid")
	// (d) no reference / wrong amount: 409 mismatch, audited, order unchanged.
	for _, body := range []string{`{"amountVnd":149000}`, `{"paymentRef":"FT1","amountVnd":140000}`} {
		r = env.do(http.MethodPost, mark, owner, body)
		if r.code != http.StatusConflict || r.errCode() != "mismatch" {
			t.Fatalf("mismatch %s: %d %s", body, r.code, r.body)
		}
	}
	if n := env.audits("order.mismatch", co.Order.ID.String(), nil); n != 2 {
		t.Fatalf("order.mismatch audits = %d", n)
	}
	r = env.do(http.MethodPost, mark, owner, `{"paymentRef":"FT1","amountVnd":149000,"reason":"VCB 10:02"}`)
	env.expect(r, http.StatusOK, "owner marks paid")
	if !strings.Contains(r.body, `"alreadyPaid":false`) || !strings.Contains(r.body, `"status":"paid"`) {
		t.Fatalf("mark paid: %s", r.body)
	}
	r = env.do(http.MethodPost, mark, owner, `{"paymentRef":"FT1","amountVnd":149000}`)
	if r.code != http.StatusOK || !strings.Contains(r.body, `"alreadyPaid":true`) {
		t.Fatalf("mark paid again: %d %s", r.code, r.body)
	}
	if n := env.audits("order.paid", co.Order.ID.String(), nil); n != 1 {
		t.Fatalf("order.paid audits = %d", n)
	}
	// (d) a canceled order cannot be marked paid (record a grant with the amount instead).
	r = env.do(http.MethodPost, "/api/billing/orders", learner, `{"priceId":"premium_3m"}`)
	env.expect(r, http.StatusCreated, "second order")
	var co2 createdOrderJSON
	_ = json.Unmarshal([]byte(r.body), &co2)
	env.expect(env.do(http.MethodPost, "/api/admin/orders/"+co2.Order.ID.String()+"/cancel", owner, `{"reason":"duplicate"}`), http.StatusOK, "cancel")
	r = env.do(http.MethodPost, "/api/admin/orders/"+co2.Order.ID.String()+"/mark-paid", owner, `{"paymentRef":"FT2","amountVnd":379000}`)
	if r.code != http.StatusConflict || r.errCode() != "order_closed" {
		t.Fatalf("mark a canceled order paid: %d %s", r.code, r.body)
	}
	// (c) a grant with an amount is a payment: owner only.
	env.expect(env.do(http.MethodPost, path, admin, `{"days":30,"reason":"transfer","amountVnd":379000,"paymentRef":"FT2"}`), http.StatusForbidden, "admin records money")
	r = env.do(http.MethodPost, path, owner, `{"days":90,"reason":"late transfer for SPK order","amountVnd":379000,"paymentRef":"FT2"}`)
	env.expect(r, http.StatusCreated, "owner records money")
	if !strings.Contains(r.body, `"source":"manual_payment"`) {
		t.Fatalf("paid grant: %s", r.body)
	}
	// (e) revoke a block: owner only, at once, audited.
	var sub subscriptionJSON
	_ = json.Unmarshal([]byte(r.body), &sub)
	rev := "/api/admin/users/" + learnerID.String() + "/subscriptions/" + sub.ID.String() + "/revoke"
	env.expect(env.do(http.MethodPost, rev, admin, `{"reason":"refund"}`), http.StatusForbidden, "admin revokes")
	env.expect(env.do(http.MethodPost, rev, owner, `{}`), http.StatusBadRequest, "revoke without reason")
	env.expect(env.do(http.MethodPost, rev, owner, `{"reason":"refund 7 days"}`), http.StatusOK, "owner revokes")
	env.expect(env.do(http.MethodPost, rev, owner, `{"reason":"again"}`), http.StatusNotFound, "revoke twice")
	if n := env.audits("subscription.revoke", learnerID.String(), nil); n != 1 {
		t.Fatalf("subscription.revoke audits = %d", n)
	}
	r = env.do(http.MethodGet, "/api/admin/users/"+learnerID.String()+"/billing", owner, "")
	if !strings.Contains(r.body, `"canceledAt":"`) {
		t.Fatalf("revoked block not shown: %s", r.body)
	}
	// Overview and usage for admins; not for learners.
	r = env.do(http.MethodGet, "/api/admin/overview", admin, "")
	env.expect(r, http.StatusOK, "overview")
	if !strings.Contains(r.body, `"revenue30dVnd"`) || !strings.Contains(r.body, `"d7"`) {
		t.Fatalf("overview: %s", r.body)
	}
	env.expect(env.do(http.MethodGet, "/api/admin/overview", learner, ""), http.StatusForbidden, "learner overview")
	env.expect(env.do(http.MethodGet, "/api/admin/usage?days=7", admin, ""), http.StatusOK, "usage")
}
