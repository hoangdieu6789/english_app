package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/labstack/echo/v4"
)

type pingFunc func(ctx context.Context) error

func (f pingFunc) Ping(ctx context.Context) error { return f(ctx) }

func readyz(t *testing.T, db Pinger) (int, string, time.Duration) {
	t.Helper()
	e := echo.New()
	NewHealthHandler(db).Routes(e)
	rec := httptest.NewRecorder()
	start := time.Now()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	return rec.Code, strings.TrimSpace(rec.Body.String()), time.Since(start)
}

func TestReadyz(t *testing.T) {
	if code, body, _ := readyz(t, pingFunc(func(context.Context) error { return nil })); code != http.StatusOK || body != `{"status":"ok"}` {
		t.Errorf("db up: %d %s", code, body)
	}
	secret := errors.New("dial tcp 10.0.0.7:5432: password authentication failed for user english")
	if code, body, _ := readyz(t, pingFunc(func(context.Context) error { return secret })); code != http.StatusServiceUnavailable || body != `{"status":"db unavailable"}` {
		t.Errorf("db down: %d %s (no details may leak)", code, body)
	}
	if code, body, _ := readyz(t, nil); code != http.StatusServiceUnavailable || body != `{"status":"db unavailable"}` {
		t.Errorf("no db: %d %s", code, body)
	}
}

func TestReadyzTimesOut(t *testing.T) {
	hung := pingFunc(func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() })
	code, body, took := readyz(t, hung)
	if code != http.StatusServiceUnavailable || body != `{"status":"db unavailable"}` {
		t.Fatalf("hung db: %d %s", code, body)
	}
	if took < readyTimeout || took > readyTimeout+time.Second {
		t.Fatalf("answered after %v, want about %v", took, readyTimeout)
	}
}

// A real pool on a closed port (nothing listens on 127.0.0.1:1): 503 without details.
func TestReadyzClosedPort(t *testing.T) {
	pool, err := pgxpool.New(context.Background(), "postgres://u:secretpw@127.0.0.1:1/db?sslmode=disable&connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	code, body, took := readyz(t, pool)
	if code != http.StatusServiceUnavailable || body != `{"status":"db unavailable"}` || took > readyTimeout+time.Second {
		t.Fatalf("closed port: %d %s after %v", code, body, took)
	}
}

// The real router: /readyz has no auth (and, like /healthz, no rate limit).
func TestReadyzRouteHasNoAuth(t *testing.T) {
	table, _ := routeTable(t)
	want := "GET /readyz auth=false aiQuota=false authRateLimit=false bodyLimit32M=false perm=-"
	for _, line := range table {
		if line == want {
			return
		}
	}
	t.Fatalf("route table has no %q", want)
}

var _ Pinger = (*pgxpool.Pool)(nil)
