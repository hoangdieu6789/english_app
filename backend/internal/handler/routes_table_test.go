package handler

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/pkg/config"
)

// The route table test: every route (method + path) with the middleware that guards it,
// found by probing the real router. testdata/routes.golden was written from the route
// registration before it moved into routes.go, so a route that is added, dropped or loses
// RequireAuth / AIQuota / the auth rate limit / the 32 MB body limit / its permission check
// (perm=, SUB-001: every /api/admin route must have one) fails this test.
// Regenerate on purpose with: go test ./internal/handler -run TestRouteTable -update-routes

var updateRoutes = flag.Bool("update-routes", false, "rewrite testdata/routes.golden")

const routeTableSecret = "route-table-secret"

// teapotLimit stands in for the auth rate limit: it answers 418 before the handler.
func teapotLimit(echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error { return c.NoContent(http.StatusTeapot) }
}

func routeTableToken(t *testing.T, uid uuid.UUID) string {
	t.Helper()
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": uid.String(), "exp": time.Now().Add(time.Hour).Unix(),
	}).SignedString([]byte(routeTableSecret))
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

type routeProbe struct {
	e          *echo.Echo
	fresh, out string // tokens: a learner with AI quota left, one without
}

func (p routeProbe) status(method, path, token string, contentLength int64) (int, string) {
	code, msg, _ := p.probe(method, path, token, contentLength)
	return code, msg
}

// probe is status plus the permission named by probePerm ("" = no permission check).
func (p routeProbe) probe(method, path, token string, contentLength int64) (int, string, string) {
	req := httptest.NewRequest(method, path, strings.NewReader(""))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if contentLength > 0 {
		req.ContentLength = contentLength
	}
	rec := httptest.NewRecorder()
	p.e.ServeHTTP(rec, req)
	var body struct {
		Message string `json:"message"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	return rec.Code, body.Message, rec.Header().Get(permProbeHeader)
}

func routeTable(t *testing.T) (table []string, names []string) {
	t.Helper()
	jwtAuth := middleware.NewJWTAuth(&config.Config{JWTAccessSecret: routeTableSecret})
	quota := middleware.NewDailyQuota(1000)
	jwtAuth.SetAIQuota(quota)
	out := uuid.New()
	for quota.Reserve(out) {
	}
	e := echo.New()
	e.Use(echomw.Recover()) // handlers have no services here: they panic -> 500
	registerRoutesForTable(e, jwtAuth, teapotLimit)
	p := routeProbe{e: e, fresh: routeTableToken(t, uuid.New()), out: routeTableToken(t, out)}

	for _, r := range e.Routes() {
		if strings.HasPrefix(r.Method, "echo_") { // RouteNotFound of groups with middleware
			table = append(table, fmt.Sprintf("%s %s", r.Method, r.Path))
			continue
		}
		path := strings.ReplaceAll(r.Path, ":id", uuid.NewString())
		path = strings.ReplaceAll(path, "*", "x")
		code, msg := p.status(r.Method, path, "", 0)
		auth := code == http.StatusUnauthorized && msg == "missing access token"
		limit := code == http.StatusTeapot
		if !limit {
			code, _ = p.status(r.Method, path, p.fresh, 0)
			limit = code == http.StatusTeapot
		}
		code, msg = p.status(r.Method, path, p.out, 0)
		ai := code == http.StatusTooManyRequests && strings.Contains(msg, "1000")
		code, _ = p.status(r.Method, path, p.fresh, 40<<20)
		body32 := code == http.StatusRequestEntityTooLarge
		_, _, perm := p.probe(r.Method, path, p.fresh, 0)
		if perm == "" {
			perm = "-"
		}
		if strings.HasPrefix(r.Path, "/api/admin") && (perm == "-" || !auth) {
			t.Errorf("%s %s: admin route without RequireAuth + Perm", r.Method, r.Path)
		}
		table = append(table, fmt.Sprintf("%s %s auth=%t aiQuota=%t authRateLimit=%t bodyLimit32M=%t perm=%s", r.Method, r.Path, auth, ai, limit, body32, perm))
		names = append(names, fmt.Sprintf("%s %s %s", r.Method, r.Path, r.Name))
	}
	sort.Strings(table)
	sort.Strings(names)
	return table, names
}

func TestRouteTable(t *testing.T) {
	table, names := routeTable(t)
	got := strings.Join(table, "\n") + "\n"
	const golden = "testdata/routes.golden"
	if *updateRoutes {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(golden, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if out := os.Getenv("ROUTE_NAMES_OUT"); out != "" {
		_ = os.WriteFile(out, []byte(strings.Join(names, "\n")+"\n"), 0o644)
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatal(err)
	}
	if got != string(want) {
		t.Fatalf("route table changed:\n--- got\n%s--- want\n%s", got, want)
	}
	if n := strings.Count(got, "\n"); n < 50 {
		t.Fatalf("only %d routes: the probe is broken", n)
	}
}
