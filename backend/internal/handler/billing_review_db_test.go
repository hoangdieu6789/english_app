package handler

// SUB-001 P2 review, live on the real router + Postgres: a disabled learner whose access
// token is still valid gets 403 account_disabled on every metered route (read from the route
// golden, so a new metered route is covered by itself), on the in-handler TTS meter, on
// orders and on product events; 20 parallel order requests keep one pending order per price.

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

func (env *adminEnv) doHTTP(req *http.Request, token string) apiResp {
	env.t.Helper()
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	env.e.ServeHTTP(rec, req)
	return apiResp{code: rec.Code, body: rec.Body.String()}
}

func meteredRoutesFromGolden(t *testing.T) [][2]string {
	t.Helper()
	f, err := os.Open("testdata/routes.golden")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out [][2]string
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		parts := strings.Fields(sc.Text())
		if len(parts) < 4 || !strings.HasPrefix(parts[3], "meter=") || parts[3] == "meter=-" {
			continue
		}
		out = append(out, [2]string{parts[0], strings.ReplaceAll(parts[1], ":id", uuid.NewString())})
	}
	if len(out) < 12 {
		t.Fatalf("only %d metered routes in the golden", len(out))
	}
	return out
}

func TestDBDisabledLearnerGets403OnEveryMeteredRoute(t *testing.T) {
	env := newBillingAPIEnv(t, testBank)
	uid, tok := env.user("disabled", "learner")
	ctx := context.Background()
	if _, err := env.pool.Exec(ctx, `UPDATE users SET terms_accepted_at = now(), terms_version = $2 WHERE id = $1`, uid, service.TermsVersion); err != nil {
		t.Fatal(err)
	}
	ent := service.NewEntitlementService(repository.NewBilling(env.pool), 0, 0)
	sid, _, err := ent.StartMock(ctx, uid) // a running mock test must not help either
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `UPDATE users SET disabled_at = now() WHERE id = $1`, uid); err != nil {
		t.Fatal(err)
	}
	check := func(name string, r apiResp) {
		t.Helper()
		if r.code != http.StatusForbidden || r.errCode() != "account_disabled" {
			t.Errorf("%s: %d %s, want 403 account_disabled", name, r.code, r.body)
		}
	}
	for _, rt := range meteredRoutesFromGolden(t) {
		req, _ := http.NewRequest(rt[0], rt[1], strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Mock-Test-Id", sid.String())
		check(rt[0]+" "+rt[1], env.doHTTP(req, tok))
	}
	check("POST /api/billing/orders", env.do(http.MethodPost, "/api/billing/orders", tok, `{"priceId":"premium_1m"}`))
	check("POST /api/events", env.do(http.MethodPost, "/api/events", tok, `{"name":"paywall_shown"}`))
	check("POST /api/me/accept-terms", env.do(http.MethodPost, "/api/me/accept-terms", tok, `{"version":"`+service.TermsVersion+`"}`))
	var n int
	_ = env.pool.QueryRow(ctx, `SELECT coalesce(sum(used), 0) FROM usage_counters WHERE user_id = $1`, uid).Scan(&n)
	var uses int
	_ = env.pool.QueryRow(ctx, `SELECT uses FROM mock_test_sessions WHERE id = $1`, sid).Scan(&uses)
	if n != 0 || uses != 0 {
		t.Fatalf("disabled learner used units=%d mock uses=%d", n, uses)
	}
}

func TestDBParallelOrderRequests(t *testing.T) {
	env := newBillingAPIEnv(t, testBank)
	uid, tok := env.user("parallel", "learner")
	if _, err := env.pool.Exec(context.Background(), `UPDATE users SET terms_accepted_at = now(), terms_version = $2 WHERE id = $1`, uid, service.TermsVersion); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	codes := make([]int, 20)
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			price := []string{"premium_1m", "premium_3m"}[i%2]
			codes[i] = env.do(http.MethodPost, "/api/billing/orders", tok, `{"priceId":"`+price+`"}`).code
		}(i)
	}
	wg.Wait()
	created, ok := 0, 0
	for _, c := range codes {
		switch c {
		case http.StatusCreated:
			created++
		case http.StatusOK:
			ok++
		default:
			t.Errorf("order answer %d", c)
		}
	}
	var pending int
	_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM payment_orders WHERE user_id = $1 AND status = 'pending'`, uid).Scan(&pending)
	if created != 2 || ok != 18 || pending != 2 {
		t.Fatalf("created=%d reused=%d pending=%d, want 2/18/2", created, ok, pending)
	}
}
