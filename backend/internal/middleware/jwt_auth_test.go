package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/pkg/config"
)

// CODE-21: RequireAuth accepts a valid access token (Bearer header or cookie) and refuses a
// missing, expired, wrongly signed or malformed one with a 401.

const jwtTestSecret = "jwt-test-secret"

func signed(t *testing.T, method jwt.SigningMethod, key any, claims jwt.MapClaims) string {
	t.Helper()
	s, err := jwt.NewWithClaims(method, claims).SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

type authResult struct {
	code int
	msg  string
	user uuid.UUID
}

func runRequireAuth(t *testing.T, setup func(*http.Request)) authResult {
	t.Helper()
	e := echo.New()
	a := NewJWTAuth(&config.Config{JWTAccessSecret: jwtTestSecret})
	var user uuid.UUID
	e.GET("/x", func(c echo.Context) error {
		user, _ = c.Get(ContextKeyUserID).(uuid.UUID)
		return c.NoContent(http.StatusNoContent)
	}, a.RequireAuth)
	req := httptest.NewRequest(http.MethodGet, "/x", nil)
	setup(req)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	var b struct {
		Message string `json:"message"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &b)
	return authResult{rec.Code, b.Message, user}
}

func TestRequireAuth(t *testing.T) {
	uid := uuid.New()
	hour := time.Now().Add(time.Hour).Unix()
	valid := signed(t, jwt.SigningMethodHS256, []byte(jwtTestSecret), jwt.MapClaims{"sub": uid.String(), "exp": hour})
	other := signed(t, jwt.SigningMethodHS256, []byte(jwtTestSecret), jwt.MapClaims{"sub": uuid.NewString(), "exp": hour})
	none := signed(t, jwt.SigningMethodNone, jwt.UnsafeAllowNoneSignatureType, jwt.MapClaims{"sub": uid.String(), "exp": hour})
	bearer := func(tok string) func(*http.Request) {
		return func(r *http.Request) { r.Header.Set("Authorization", "Bearer "+tok) }
	}
	cookie := func(tok string) func(*http.Request) {
		return func(r *http.Request) { r.AddCookie(&http.Cookie{Name: AccessTokenCookieName, Value: tok}) }
	}
	const invalid = "invalid or expired access token"
	cases := []struct {
		name  string
		setup func(*http.Request)
		code  int
		msg   string
	}{
		{"bearer", bearer(valid), 204, ""},
		{"bearer, any case", func(r *http.Request) { r.Header.Set("Authorization", "bearer "+valid) }, 204, ""},
		{"cookie", cookie(valid), 204, ""},
		{"bearer wins over cookie", func(r *http.Request) { bearer(valid)(r); cookie(other)(r) }, 204, ""},
		{"missing", func(*http.Request) {}, 401, "missing access token"},
		{"empty cookie", cookie(""), 401, "missing access token"},
		{"not a bearer header, no cookie", func(r *http.Request) { r.Header.Set("Authorization", "Basic abc") }, 401, "missing access token"},
		{"expired", bearer(signed(t, jwt.SigningMethodHS256, []byte(jwtTestSecret), jwt.MapClaims{"sub": uid.String(), "exp": time.Now().Add(-time.Second).Unix()})), 401, invalid},
		{"wrong secret", bearer(signed(t, jwt.SigningMethodHS256, []byte("another-secret"), jwt.MapClaims{"sub": uid.String(), "exp": hour})), 401, invalid},
		{"tampered signature", bearer(valid[:len(valid)-2] + "xx"), 401, invalid},
		{"alg none", bearer(none), 401, invalid},
		{"garbage", bearer("not.a.jwt"), 401, invalid},
		{"not before in the future", bearer(signed(t, jwt.SigningMethodHS256, []byte(jwtTestSecret), jwt.MapClaims{"sub": uid.String(), "nbf": hour})), 401, invalid},
		{"subject not a uuid", bearer(signed(t, jwt.SigningMethodHS256, []byte(jwtTestSecret), jwt.MapClaims{"sub": "me", "exp": hour})), 401, "invalid subject claim"},
		{"no subject", bearer(signed(t, jwt.SigningMethodHS256, []byte(jwtTestSecret), jwt.MapClaims{"exp": hour})), 401, "invalid subject claim"},
	}
	for _, tc := range cases {
		got := runRequireAuth(t, tc.setup)
		if got.code != tc.code || got.msg != tc.msg {
			t.Errorf("%s: got %d %q, want %d %q", tc.name, got.code, got.msg, tc.code, tc.msg)
		}
		if tc.code == 204 && got.user != uid {
			t.Errorf("%s: user %s, want %s", tc.name, got.user, uid)
		}
	}
}

// OptionalAuth sets the learner's id for a valid token and lets every other request through
// (no token, a bad one) without an id.
func TestOptionalAuth(t *testing.T) {
	a := NewJWTAuth(&config.Config{JWTAccessSecret: jwtTestSecret})
	uid := uuid.New()
	good := signed(t, jwt.SigningMethodHS256, []byte(jwtTestSecret), jwt.MapClaims{"sub": uid.String(), "exp": time.Now().Add(time.Hour).Unix()})
	expired := signed(t, jwt.SigningMethodHS256, []byte(jwtTestSecret), jwt.MapClaims{"sub": uid.String(), "exp": time.Now().Add(-time.Hour).Unix()})
	for name, tc := range map[string]struct {
		token string
		want  uuid.UUID
	}{
		"valid": {good, uid}, "none": {"", uuid.Nil}, "expired": {expired, uuid.Nil}, "garbage": {"x.y.z", uuid.Nil},
	} {
		e := echo.New()
		var got uuid.UUID
		e.GET("/x", func(c echo.Context) error {
			got, _ = c.Get(ContextKeyUserID).(uuid.UUID)
			return c.NoContent(http.StatusNoContent)
		}, a.OptionalAuth)
		req := httptest.NewRequest(http.MethodGet, "/x", nil)
		if tc.token != "" {
			req.Header.Set("Authorization", "Bearer "+tc.token)
		}
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent || got != tc.want {
			t.Errorf("%s: status %d user %v, want 204 %v", name, rec.Code, got, tc.want)
		}
	}
}
