package middleware

import (
	"bytes"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
)

const tok = "3f9c1d2e7a4b5c6d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d"

func TestRedact(t *testing.T) {
	cases := map[string]string{
		"/api/auth/invite/" + tok:                        "/api/auth/invite/[redacted]",
		"/api/auth/invite/" + tok + "?x=1":               "/api/auth/invite/[redacted]?x=1",
		"/api/auth/invite/check":                         "/api/auth/invite/check", // the real route stays readable
		"/api/auth/invite/abc/def":                       "/api/auth/invite/[redacted]/def",
		"http 500 POST /api/auth/invite/xyz id=r1: boom": "http 500 POST /api/auth/invite/[redacted] id=r1: boom",
		"/register?invite=" + tok:                        "/register?invite=[redacted]",
		"/reset-password?token=abc&lang=vi":              "/reset-password?token=[redacted]&lang=vi",
		"/api/x/" + strings.ToUpper(tok) + "/y":          "/api/x/[redacted]/y",
		"/api/lessons/0b7e2f1c-1d2e-4f00-9a1b-aa":        "/api/lessons/0b7e2f1c-1d2e-4f00-9a1b-aa", // UUIDs stay
		"/api/history?page=2":                            "/api/history?page=2",
	}
	for in, want := range cases {
		if got := Redact(in); got != want {
			t.Errorf("Redact(%q) = %q, want %q", in, got, want)
		}
	}
}

// The access log and the error log never contain an invite token, whatever URL carries it.
func TestLogsNeverContainTokens(t *testing.T) {
	var access, errLog bytes.Buffer
	e := echo.New()
	e.HTTPErrorHandler = ErrorHandler(e, log.New(&errLog, "", 0))
	e.Use(AccessLog(&access))
	boom := func(echo.Context) error { return errors.New("db down while checking " + tok) }
	e.GET("/api/auth/invite/:token", boom)
	e.POST("/api/auth/invite/check", boom)
	e.GET("/register", func(c echo.Context) error { return c.NoContent(http.StatusOK) })

	for _, r := range []*http.Request{
		httptest.NewRequest(http.MethodGet, "/api/auth/invite/"+tok, nil),
		httptest.NewRequest(http.MethodPost, "/api/auth/invite/check", strings.NewReader(`{"token":"`+tok+`"}`)),
		httptest.NewRequest(http.MethodGet, "/register?invite="+tok, nil),
		httptest.NewRequest(http.MethodGet, "/nope/"+tok, nil), // 404, still logged
	} {
		e.ServeHTTP(httptest.NewRecorder(), r)
	}
	for name, out := range map[string]string{"access": access.String(), "error": errLog.String()} {
		if strings.Contains(strings.ToLower(out), tok) {
			t.Fatalf("%s log contains the token:\n%s", name, out)
		}
		if !strings.Contains(out, redacted) {
			t.Fatalf("%s log has no redaction marker:\n%s", name, out)
		}
	}
	if n := strings.Count(access.String(), "\n"); n != 4 {
		t.Fatalf("%d access lines, want 4:\n%s", n, access.String())
	}
	// The redaction keeps the rest of the line: request id and message survive, only the token goes.
	el := errLog.String()
	for _, want := range []string{
		"http 500 GET /api/auth/invite/[redacted] id=",
		"http 500 POST /api/auth/invite/check id=",
		"db down while checking [redacted]",
	} {
		if !strings.Contains(el, want) {
			t.Fatalf("error log lacks %q:\n%s", want, el)
		}
	}
}
