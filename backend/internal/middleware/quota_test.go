package middleware

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
)

// serve runs one request through mw in front of h, as user (uuid.Nil = not signed in).
func serve(t *testing.T, mw echo.MiddlewareFunc, h echo.HandlerFunc, user uuid.UUID, lang string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/api/x", nil)
	if lang != "" {
		req.Header.Set(i18n.Header, lang)
	}
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if user != uuid.Nil {
		c.Set(ContextKeyUserID, user)
	}
	if err := mw(h)(c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	return rec
}

func ok(c echo.Context) error { return c.NoContent(http.StatusOK) }

func TestDailyQuotaLimitsEachLearnerPerDay(t *testing.T) {
	q := NewDailyQuota(2)
	now := time.Date(2026, 12, 18, 23, 59, 0, 0, time.UTC) // 06:59 in Vietnam
	q.now = func() time.Time { return now }
	alice, bob := uuid.New(), uuid.New()

	for i := 0; i < 2; i++ {
		if rec := serve(t, q.Limit, ok, alice, "en"); rec.Code != http.StatusOK {
			t.Fatalf("alice request %d: %d", i+1, rec.Code)
		}
	}
	rec := serve(t, q.Limit, ok, alice, "en")
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("alice over the limit: %d, want 429", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "all 2 AI requests") {
		t.Errorf("429 body should name the limit: %s", rec.Body.String())
	}
	if rec := serve(t, q.Limit, ok, alice, "vi"); !strings.Contains(rec.Body.String(), "2 lượt AI") {
		t.Errorf("Vietnamese message expected: %s", rec.Body.String())
	}
	if rec := serve(t, q.Limit, ok, bob, ""); rec.Code != http.StatusOK {
		t.Fatalf("bob has his own quota: %d", rec.Code)
	}

	now = now.Add(2 * time.Minute) // next UTC day (07:01 in Vietnam)
	if rec := serve(t, q.Limit, ok, alice, "en"); rec.Code != http.StatusOK {
		t.Fatalf("new day resets the quota: %d", rec.Code)
	}
}

func TestDailyQuotaDoesNotCountFailures(t *testing.T) {
	q := NewDailyQuota(1)
	user := uuid.New()
	failErr := func(echo.Context) error { return echo.NewHTTPError(http.StatusBadGateway, "azure down") }
	fail400 := func(c echo.Context) error {
		return c.JSON(http.StatusBadRequest, map[string]string{"message": "no speech"})
	}
	for _, h := range []echo.HandlerFunc{failErr, fail400, failErr} {
		serve(t, q.Limit, h, user, "en")
	}
	if rec := serve(t, q.Limit, ok, user, "en"); rec.Code != http.StatusOK {
		t.Fatalf("failed requests must not use the quota: %d", rec.Code)
	}
	if rec := serve(t, q.Limit, ok, user, "en"); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("second success is over a limit of 1: %d", rec.Code)
	}
}

func TestDailyQuotaOffAndUnauthenticated(t *testing.T) {
	var none *DailyQuota
	for _, q := range []*DailyQuota{none, NewDailyQuota(0)} {
		for i := 0; i < 5; i++ {
			if rec := serve(t, q.Limit, ok, uuid.New(), ""); rec.Code != http.StatusOK {
				t.Fatalf("no limit: %d", rec.Code)
			}
		}
	}
	if rec := serve(t, NewDailyQuota(3).Limit, ok, uuid.Nil, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("no user id: %d, want 401", rec.Code)
	}
}

func TestJWTAuthAIQuotaUsesTheQuotaSetLater(t *testing.T) {
	a := NewJWTAuth(nil)
	user := uuid.New()
	mw := a.AIQuota // taken before SetAIQuota, like route registration order in main
	if rec := serve(t, mw, ok, user, ""); rec.Code != http.StatusOK {
		t.Fatalf("without a quota: %d", rec.Code)
	}
	a.SetAIQuota(NewDailyQuota(1))
	serve(t, mw, ok, user, "")
	if rec := serve(t, mw, ok, user, ""); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("quota set after registration must apply: %d", rec.Code)
	}
}
