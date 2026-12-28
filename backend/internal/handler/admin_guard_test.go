package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
	"englishapp/backend/pkg/config"
)

// fakeAccess is RequirePermission's DB read: the role and status per user id.
type fakeAccess map[uuid.UUID]repository.UserAccess

func (f fakeAccess) GetAccess(_ context.Context, id uuid.UUID) (repository.UserAccess, error) {
	a, ok := f[id]
	if !ok {
		return repository.UserAccess{}, repository.ErrNotFound
	}
	return a, nil
}

// TestAdminRoutesRealGuard is the privilege-escalation matrix on the real router
// (RegisterRoutes, the real RequirePermission): every /api/admin route × every kind of
// caller. "pass" means the guard let the request reach the handler (which has no service
// here, so it panics into a 500).
func TestAdminRoutesRealGuard(t *testing.T) {
	ids := map[string]uuid.UUID{}
	access := fakeAccess{}
	for name, a := range map[string]repository.UserAccess{
		"learner":        {Role: string(rbac.Learner)},
		"teacher":        {Role: string(rbac.Teacher)},
		"admin":          {Role: string(rbac.Admin)},
		"owner":          {Role: string(rbac.Owner)},
		"disabled admin": {Role: string(rbac.Admin), Disabled: true},
		"disabled owner": {Role: string(rbac.Owner), Disabled: true},
		"bogus role":     {Role: "superuser"},
	} {
		ids[name] = uuid.New()
		access[ids[name]] = a
	}
	ids["deleted user"] = uuid.New() // valid token, no row

	jwtAuth := middleware.NewJWTAuth(&config.Config{JWTAccessSecret: routeTableSecret})
	jwtAuth.SetAccessLookup(access)
	e := echo.New()
	e.Use(echomw.Recover())
	RegisterRoutes(e, jwtAuth, nil, handlersForTable())

	n := 0
	for _, r := range e.Routes() {
		if !strings.HasPrefix(r.Path, "/api/admin") || strings.HasPrefix(r.Method, "echo_") {
			continue
		}
		n++
		path := strings.ReplaceAll(r.Path, ":id", uuid.NewString())
		// Owner-only: roles (P1); plans & limits, mark paid, cancel order (P2); check now and
		// resolve an owner alert (P3).
		ownerOnly := (r.Method == http.MethodPut && strings.HasSuffix(r.Path, "/role")) ||
			(r.Method == http.MethodPut && r.Path == "/api/admin/plans") ||
			strings.HasSuffix(r.Path, "/mark-paid") || strings.HasPrefix(r.Path, "/api/admin/orders/:id/cancel") ||
			strings.HasSuffix(r.Path, "/revoke") || r.Path == "/api/admin/orders/:id/check" ||
			r.Path == "/api/admin/alerts/:id/resolve" || r.Path == "/api/admin/seats/:id/cancel" // CLS-002 A2
		for caller, id := range ids {
			want := "forbidden"
			switch caller {
			case "owner":
				want = "pass"
			case "admin":
				if !ownerOnly {
					want = "pass"
				}
			case "disabled admin", "disabled owner":
				want = "account_disabled"
			case "deleted user":
				want = "401"
			}
			req := httptest.NewRequest(r.Method, path, strings.NewReader(`{"role":"owner"}`))
			req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
			req.Header.Set("Authorization", "Bearer "+routeTableToken(t, id))
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			var body struct {
				Code string `json:"code"`
			}
			_ = json.Unmarshal(rec.Body.Bytes(), &body)
			got := "pass"
			switch {
			case rec.Code == http.StatusUnauthorized:
				got = "401"
			case rec.Code == http.StatusForbidden:
				got = body.Code
			}
			if got != want {
				t.Errorf("%s %s as %s: got %s (%d %s), want %s", r.Method, r.Path, caller, got, rec.Code, rec.Body.String(), want)
			}
		}
		// No token at all: 401 before any DB read.
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, httptest.NewRequest(r.Method, path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s without a token: %d", r.Method, r.Path, rec.Code)
		}
	}
	if n != 30 { // 11 (P1) + 11 (P2 billing) + 4 (P3 order detail, check now, alerts, resolve) + 1 (P4 classes) + 3 (CLS-002 seats)
		t.Fatalf("%d admin routes, want 30", n)
	}
}

// Without SetAccessLookup every permission check is refused (deny by default).
func TestRequirePermissionDeniesWithoutLookup(t *testing.T) {
	jwtAuth := middleware.NewJWTAuth(&config.Config{JWTAccessSecret: routeTableSecret})
	e := echo.New()
	RegisterRoutes(e, jwtAuth, nil, handlersForTable())
	req := httptest.NewRequest(http.MethodGet, "/api/admin/users", nil)
	req.Header.Set("Authorization", "Bearer "+routeTableToken(t, uuid.New()))
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"code":"forbidden"`) {
		t.Fatalf("got %d %s", rec.Code, rec.Body.String())
	}
}
