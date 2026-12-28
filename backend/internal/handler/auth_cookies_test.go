package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/domain"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
	"englishapp/backend/pkg/config"
)

// CODE-21: the auth cookies (path, HttpOnly, Secure, SameSite, Domain, Max-Age with and
// without "remember me") and the expired access token -> /auth/refresh -> new cookie path,
// through the real router (RegisterRoutes) and the real AuthService with in-memory stores.

type authUsers struct {
	mu    sync.Mutex
	users map[string]*domain.User
}

func (m *authUsers) Create(_ context.Context, email, hash, _ string) (*domain.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u := &domain.User{ID: uuid.New(), Email: email, PasswordHash: hash}
	m.users[email] = u
	return u, nil
}

func (m *authUsers) GetByEmail(_ context.Context, email string) (*domain.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if u, ok := m.users[email]; ok {
		return u, nil
	}
	return nil, repository.ErrNotFound
}

func (m *authUsers) GetByID(_ context.Context, id uuid.UUID) (*domain.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, u := range m.users {
		if u.ID == id {
			return u, nil
		}
	}
	return nil, repository.ErrNotFound
}

func (m *authUsers) UpdatePassword(context.Context, uuid.UUID, string) error { return nil }
func (m *authUsers) UpdateGoals(context.Context, uuid.UUID, *float32, *float32) error {
	return nil
}
func (m *authUsers) UpdateLang(context.Context, uuid.UUID, string) error { return nil }

type authTokens struct {
	mu     sync.Mutex
	tokens map[string]*domain.RefreshToken
}

func (m *authTokens) Create(_ context.Context, uid uuid.UUID, hash string, exp time.Time, remember bool) (*domain.RefreshToken, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t := &domain.RefreshToken{ID: uuid.New(), UserID: uid, TokenHash: hash, ExpiresAt: exp, Remember: remember}
	m.tokens[hash] = t
	return t, nil
}

func (m *authTokens) GetByHash(_ context.Context, hash string) (*domain.RefreshToken, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if t, ok := m.tokens[hash]; ok {
		return t, nil
	}
	return nil, repository.ErrNotFound
}

func (m *authTokens) Revoke(_ context.Context, id uuid.UUID) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	for _, t := range m.tokens {
		if t.ID == id {
			t.RevokedAt = &now
		}
	}
	return nil
}

func (m *authTokens) Rotate(_ context.Context, hash string) (*domain.RefreshToken, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.tokens[hash]
	if !ok || t.RevokedAt != nil || !t.ExpiresAt.After(time.Now()) {
		return nil, repository.ErrNotFound
	}
	now := time.Now()
	t.RevokedAt, t.Rotated = &now, true
	return t, nil
}

func (m *authTokens) RevokeFamilyOnReuse(context.Context, string, time.Duration) (int64, error) {
	return 0, nil
}
func (m *authTokens) RevokeAllForUser(context.Context, uuid.UUID) error { return nil }

const authTestSecret = "auth-test-secret"

type authServer struct {
	e *echo.Echo
}

func newAuthServer(t *testing.T, cfg config.Config) authServer {
	t.Helper()
	cfg.JWTAccessSecret = authTestSecret
	cfg.AccessTokenTTL = 15 * time.Minute
	cfg.RefreshTokenTTL = 30 * 24 * time.Hour
	svc := service.NewAuthService(&authUsers{users: map[string]*domain.User{}}, &authTokens{tokens: map[string]*domain.RefreshToken{}}, &cfg)
	e := echo.New()
	jwtAuth := middleware.NewJWTAuth(&cfg)
	// Only the auth routes matter here; the other handlers have no services.
	RegisterRoutes(e, jwtAuth, nil, Handlers{
		Uploads: NewUploadsHandler("", "/uploads", nil), Auth: NewAuthHandler(svc, &cfg),
		Pronunciation: &PronunciationHandler{}, Practice: &PracticeHandler{}, Ielts: &IeltsHandler{},
		Progress: &ProgressHandler{}, Review: &ReviewHandler{}, Settings: &SettingsHandler{},
		Coach: &CoachHandler{}, Games: &GameHandler{}, Listening: &ListeningHandler{},
	})
	return authServer{e: e}
}

func (s authServer) do(method, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	}
	for _, c := range cookies {
		req.AddCookie(&http.Cookie{Name: c.Name, Value: c.Value})
	}
	rec := httptest.NewRecorder()
	s.e.ServeHTTP(rec, req)
	return rec
}

func cookiesOf(t *testing.T, rec *httptest.ResponseRecorder) map[string]*http.Cookie {
	t.Helper()
	out := map[string]*http.Cookie{}
	for _, c := range rec.Result().Cookies() {
		if _, dup := out[c.Name]; dup {
			t.Fatalf("cookie %s set twice", c.Name)
		}
		out[c.Name] = c
	}
	return out
}

type wantCookie struct {
	path   string
	maxAge int // as parsed by net/http: 0 = no Max-Age, -1 = Max-Age=0 (delete)
	empty  bool
}

func checkCookie(t *testing.T, label string, c *http.Cookie, w wantCookie, secure bool, domain string) {
	t.Helper()
	if c == nil {
		t.Fatalf("%s: cookie missing", label)
	}
	if c.Path != w.path || c.MaxAge != w.maxAge || !c.HttpOnly || c.Secure != secure ||
		c.SameSite != http.SameSiteLaxMode || c.Domain != domain || (c.Value == "") != w.empty {
		t.Fatalf("%s: got %q (path %q maxAge %d httpOnly %v secure %v sameSite %v domain %q), want path %q maxAge %d secure %v domain %q empty %v",
			label, c.Raw, c.Path, c.MaxAge, c.HttpOnly, c.Secure, c.SameSite, c.Domain, w.path, w.maxAge, secure, domain, w.empty)
	}
}

const (
	accessMaxAge  = 15 * 60
	refreshMaxAge = 30 * 24 * 60 * 60
)

func TestAuthCookies(t *testing.T) {
	for _, tc := range []struct {
		name   string
		secure bool
		domain string
	}{
		{"local http", false, ""},
		{"https with a cookie domain", true, "english.example"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := newAuthServer(t, config.Config{CookieSecure: tc.secure, CookieDomain: tc.domain})
			check := func(label string, c *http.Cookie, w wantCookie) { checkCookie(t, label, c, w, tc.secure, tc.domain) }

			// Register signs in, remembered.
			rec := s.do(http.MethodPost, "/api/auth/register", `{"email":"Me@Example.com","password":"password1","acceptTerms":true}`)
			if rec.Code != http.StatusCreated {
				t.Fatalf("register: %d %s", rec.Code, rec.Body.String())
			}
			c := cookiesOf(t, rec)
			check("register access", c[accessCookieName], wantCookie{path: "/", maxAge: accessMaxAge})
			check("register refresh", c[refreshCookieName], wantCookie{path: "/api/auth", maxAge: refreshMaxAge})

			// Login: remember missing = remembered; remember=false = browser-session cookie.
			for _, lc := range []struct {
				body   string
				maxAge int
			}{
				{`{"email":"me@example.com","password":"password1"}`, refreshMaxAge},
				{`{"email":"me@example.com","password":"password1","remember":true}`, refreshMaxAge},
				{`{"email":"me@example.com","password":"password1","remember":false}`, 0},
			} {
				rec = s.do(http.MethodPost, "/api/auth/login", lc.body)
				if rec.Code != http.StatusOK {
					t.Fatalf("login %s: %d %s", lc.body, rec.Code, rec.Body.String())
				}
				c = cookiesOf(t, rec)
				check("login access "+lc.body, c[accessCookieName], wantCookie{path: "/", maxAge: accessMaxAge})
				check("login refresh "+lc.body, c[refreshCookieName], wantCookie{path: "/api/auth", maxAge: lc.maxAge})
				if lc.maxAge == 0 && strings.Contains(c[refreshCookieName].Raw, "Max-Age") {
					t.Fatalf("not remembered: no Max-Age at all, got %q", c[refreshCookieName].Raw)
				}

				// Refresh keeps "remember me" and rotates the token.
				old := c[refreshCookieName]
				rec = s.do(http.MethodPost, "/api/auth/refresh", "", old)
				if rec.Code != http.StatusNoContent {
					t.Fatalf("refresh: %d %s", rec.Code, rec.Body.String())
				}
				r := cookiesOf(t, rec)
				check("refresh access", r[accessCookieName], wantCookie{path: "/", maxAge: accessMaxAge})
				check("refresh refresh", r[refreshCookieName], wantCookie{path: "/api/auth", maxAge: lc.maxAge})
				if r[refreshCookieName].Value == old.Value {
					t.Fatal("the refresh token was not rotated")
				}
				if rec = s.do(http.MethodPost, "/api/auth/refresh", "", old); rec.Code != http.StatusUnauthorized {
					t.Fatalf("old refresh token reused: %d", rec.Code)
				}

				// Logout deletes both cookies (Max-Age=0) and the session.
				rec = s.do(http.MethodPost, "/api/auth/logout", "", r[refreshCookieName])
				if rec.Code != http.StatusNoContent {
					t.Fatalf("logout: %d", rec.Code)
				}
				d := cookiesOf(t, rec)
				check("logout access", d[accessCookieName], wantCookie{path: "/", maxAge: -1, empty: true})
				check("logout refresh", d[refreshCookieName], wantCookie{path: "/api/auth", maxAge: -1, empty: true})
				if rec = s.do(http.MethodPost, "/api/auth/refresh", "", r[refreshCookieName]); rec.Code != http.StatusUnauthorized {
					t.Fatalf("refresh after logout: %d", rec.Code)
				}
			}
		})
	}
}

func messageOf(rec *httptest.ResponseRecorder) string {
	var b struct {
		Message string `json:"message"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &b)
	return b.Message
}

func TestAuthErrorsSetNoCookies(t *testing.T) {
	s := newAuthServer(t, config.Config{})
	s.do(http.MethodPost, "/api/auth/register", `{"email":"a@b.co","password":"password1","acceptTerms":true}`)
	for _, tc := range []struct {
		method, path, body string
		cookie             *http.Cookie
		code               int
		msg                string
	}{
		{http.MethodPost, "/api/auth/login", `{"email":"a@b.co","password":"wrong-password"}`, nil, 401, "invalid email or password"},
		{http.MethodPost, "/api/auth/login", `{"email":"nobody@b.co","password":"password1"}`, nil, 401, "invalid email or password"},
		{http.MethodPost, "/api/auth/register", `{"email":"a@b.co","password":"password1","acceptTerms":true}`, nil, 409, "email already registered"},
		{http.MethodPost, "/api/auth/refresh", "", nil, 401, "missing refresh token"},
		{http.MethodPost, "/api/auth/refresh", "", &http.Cookie{Name: refreshCookieName, Value: "forged"}, 401, "invalid or expired refresh token"},
		{http.MethodGet, "/api/auth/me", "", nil, 401, "missing access token"},
	} {
		var cookies []*http.Cookie
		if tc.cookie != nil {
			cookies = append(cookies, tc.cookie)
		}
		rec := s.do(tc.method, tc.path, tc.body, cookies...)
		if rec.Code != tc.code || messageOf(rec) != tc.msg {
			t.Errorf("%s %s: got %d %q, want %d %q", tc.method, tc.path, rec.Code, messageOf(rec), tc.code, tc.msg)
		}
		if len(rec.Result().Cookies()) != 0 {
			t.Errorf("%s %s: error set cookies %v", tc.method, tc.path, rec.Result().Cookies())
		}
	}
}

// An expired access token is refused by RequireAuth; /auth/refresh (not behind RequireAuth)
// renews it with the refresh cookie and the new access cookie is accepted.
func TestExpiredAccessTokenRefreshPath(t *testing.T) {
	s := newAuthServer(t, config.Config{})
	rec := s.do(http.MethodPost, "/api/auth/register", `{"email":"a@b.co","password":"password1","acceptTerms":true}`)
	c := cookiesOf(t, rec)
	var sub string
	if rec := s.do(http.MethodGet, "/api/auth/me", "", c[accessCookieName]); rec.Code != http.StatusOK {
		t.Fatalf("me: %d", rec.Code)
	} else {
		var me struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &me)
		sub = me.ID
	}
	expired, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": sub, "exp": time.Now().Add(-time.Minute).Unix(),
	}).SignedString([]byte(authTestSecret))
	if err != nil {
		t.Fatal(err)
	}
	rec = s.do(http.MethodGet, "/api/auth/me", "", &http.Cookie{Name: accessCookieName, Value: expired})
	if rec.Code != http.StatusUnauthorized || messageOf(rec) != "invalid or expired access token" {
		t.Fatalf("expired: %d %q", rec.Code, messageOf(rec))
	}
	// The refresh needs no access token at all.
	rec = s.do(http.MethodPost, "/api/auth/refresh", "", c[refreshCookieName])
	if rec.Code != http.StatusNoContent {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body.String())
	}
	fresh := cookiesOf(t, rec)[accessCookieName]
	if rec = s.do(http.MethodGet, "/api/auth/me", "", fresh); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"email":"a@b.co"`) {
		t.Fatalf("me with the renewed cookie: %d %s", rec.Code, rec.Body.String())
	}
}
