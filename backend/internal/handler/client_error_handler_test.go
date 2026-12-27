package handler

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/pkg/config"
)

// CODE-30: POST /api/client-errors logs one structured line per browser error report, signed
// in or out, without the page's query string; 8 KB body limit; 10 reports per minute per IP.

type clientErrorServer struct {
	e   *echo.Echo
	log *bytes.Buffer
}

func newClientErrorServer(t *testing.T) clientErrorServer {
	t.Helper()
	var buf bytes.Buffer
	h := NewClientErrorHandler(slog.New(slog.NewJSONHandler(&buf, nil)))
	jwtAuth := middleware.NewJWTAuth(&config.Config{JWTAccessSecret: routeTableSecret})
	e := echo.New()
	h.Routes(e.Group("/api"), RouteMiddleware{
		OptionalAuth:     jwtAuth.OptionalAuth,
		ClientErrorLimit: middleware.NewAuthRateLimit(ClientErrorsPerMinute),
	})
	return clientErrorServer{e: e, log: &buf}
}

func (s clientErrorServer) post(body, token, ip string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/client-errors", strings.NewReader(body))
	req.Header.Set("Content-Type", "text/plain;charset=UTF-8") // what sendBeacon sends
	req.Header.Set("User-Agent", "TestBrowser/1.0")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if ip != "" {
		req.RemoteAddr = ip + ":1234"
	}
	rec := httptest.NewRecorder()
	s.e.ServeHTTP(rec, req)
	return rec
}

// lines are the logged reports, decoded.
func (s clientErrorServer) lines(t *testing.T) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(s.log.String()), "\n") {
		if l == "" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			t.Fatalf("log line is not JSON: %q", l)
		}
		out = append(out, m)
	}
	return out
}

func TestClientErrorSignedOutLogsWithoutQuery(t *testing.T) {
	s := newClientErrorServer(t)
	body := `{"message":"TypeError: x is undefined","stack":"at f (https://app.example/_next/a.js?dpl=secret:1:2)","url":"https://app.example/reset-password?token=SECRET#frag","release":"abc123","source":"error"}`
	rec := s.post(body, "", "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	lines := s.lines(t)
	if len(lines) != 1 {
		t.Fatalf("want 1 log line, got %d", len(lines))
	}
	l := lines[0]
	want := map[string]string{
		"msg": "client error", "level": "WARN", "message": "TypeError: x is undefined",
		"path": "/reset-password", "release": "abc123", "source": "error", "user_id": "",
		"user_agent": "TestBrowser/1.0", "stack": "at f (https://app.example/_next/a.js",
	}
	for k, v := range want {
		if l[k] != v {
			t.Errorf("%s = %q, want %q", k, l[k], v)
		}
	}
	if strings.Contains(s.log.String(), "SECRET") || strings.Contains(s.log.String(), "secret") {
		t.Fatalf("the query string reached the log: %s", s.log)
	}
}

func TestClientErrorSignedInLogsUserID(t *testing.T) {
	s := newClientErrorServer(t)
	uid := uuid.New()
	rec := s.post(`{"message":"boom","url":"/practice"}`, routeTableToken(t, uid), "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status %d", rec.Code)
	}
	if got := s.lines(t)[0]["user_id"]; got != uid.String() {
		t.Fatalf("user_id = %v, want %s", got, uid)
	}
	// A bad token is not a 401 here: the report is logged signed out.
	rec = s.post(`{"message":"boom"}`, "not-a-jwt", "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("bad token: status %d", rec.Code)
	}
	if got := s.lines(t)[1]["user_id"]; got != "" {
		t.Fatalf("bad token: user_id = %v", got)
	}
}

func TestClientErrorBodyLimit(t *testing.T) {
	s := newClientErrorServer(t)
	big := `{"message":"` + strings.Repeat("a", clientErrorBodyLimit) + `"}`
	if rec := s.post(big, "", ""); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("over 8 KB: status %d", rec.Code)
	}
	// Exactly at the limit is accepted; the message is cut in the log.
	pad := clientErrorBodyLimit - len(`{"message":""}`)
	ok := `{"message":"` + strings.Repeat("b", pad) + `"}`
	if rec := s.post(ok, "", ""); rec.Code != http.StatusNoContent {
		t.Fatalf("8 KB: status %d", rec.Code)
	}
	lines := s.lines(t)
	if len(lines) != 1 || len(lines[0]["message"].(string)) != maxClientErrorMessage {
		t.Fatalf("want one line with a %d-char message, got %v", maxClientErrorMessage, len(lines))
	}
}

func TestClientErrorBadBodies(t *testing.T) {
	s := newClientErrorServer(t)
	for _, body := range []string{"", "not json", `{"message":"  "}`, `{"stack":"x"}`} {
		if rec := s.post(body, "", ""); rec.Code != http.StatusBadRequest {
			t.Errorf("%q: status %d, want 400", body, rec.Code)
		}
	}
	if s.log.Len() != 0 {
		t.Fatalf("bad bodies were logged: %s", s.log)
	}
}

func TestClientErrorRateLimitPerIP(t *testing.T) {
	s := newClientErrorServer(t)
	for i := 0; i < ClientErrorsPerMinute; i++ {
		if rec := s.post(`{"message":"m"}`, "", "203.0.113.7"); rec.Code != http.StatusNoContent {
			t.Fatalf("report %d: status %d", i+1, rec.Code)
		}
	}
	if rec := s.post(`{"message":"m"}`, "", "203.0.113.7"); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("report %d: status %d, want 429", ClientErrorsPerMinute+1, rec.Code)
	}
	// Another IP has its own budget.
	if rec := s.post(`{"message":"m"}`, "", "203.0.113.8"); rec.Code != http.StatusNoContent {
		t.Fatalf("other IP: status %d", rec.Code)
	}
}

// The limit is wired by RegisterRoutes too (not only in this test's setup).
func TestClientErrorRegisteredWithLimit(t *testing.T) {
	jwtAuth := middleware.NewJWTAuth(&config.Config{JWTAccessSecret: routeTableSecret})
	e := echo.New()
	registerRoutesForTable(e, jwtAuth, nil)
	code := 0
	for i := 0; i <= ClientErrorsPerMinute; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/client-errors", strings.NewReader(`{"message":"m"}`))
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		code = rec.Code
	}
	if code != http.StatusTooManyRequests {
		t.Fatalf("report %d: status %d, want 429", ClientErrorsPerMinute+1, code)
	}
}

func TestPagePath(t *testing.T) {
	for in, want := range map[string]string{
		"https://x.example/reset-password?token=abc": "/reset-password",
		"/history?page=2#top":                        "/history",
		"http://x.example":                           "",
		"/a b":                                       "/a b",
		"%zz?token=1":                                "",
		"":                                           "",
		"/u/a@b.example/x":                           "/u/[email]/x",
		"/verify/9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddcc": "/verify/[token]",
	} {
		if got := pagePath(in); got != want {
			t.Errorf("pagePath(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestStripURLQueries(t *testing.T) {
	for in, want := range map[string]string{
		// absolute URLs, the query with parentheses inside
		"at f (https://x.example/a.js?v=1(2):3:4)": "at f (https://x.example/a.js",
		"GET https://x.example/a?token=abc failed": "GET https://x.example/a failed",
		// relative / path-like URLs
		"fetch /api/auth/reset-password?token=s3cr3t failed": "fetch /api/auth/reset-password failed",
		"at g (/_next/static/chunks/p.js?dpl=x:1:2)":         "at g (/_next/static/chunks/p.js",
		"open '/reset-password?token=abc' now":               "open '/reset-password' now",
		`"/a?b=c"`:                                           `"/a"`,
		"/page#frag-secret":                                  "/page",
		// not URLs: left alone
		"Is this ok? yes":    "Is this ok? yes",
		"item #3 is missing": "item #3 is missing",
	} {
		if got := stripURLQueries(in); got != want {
			t.Errorf("stripURLQueries(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRedact(t *testing.T) {
	jwt := "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlLXZhbHVl_x-y"
	for in, want := range map[string]string{
		"bad token " + jwt + " here":                                "bad token [jwt] here",
		"user dieu.ht+test@example.co.uk not found":                 "user [email] not found",
		"key 0123456789abcdef0123456789abcdef0123 leaked":           "key [token] leaked",
		"b64 QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTA= end":          "b64 [token] end",
		"at /_next/static/chunks/app/practice/page-0a1b2c3d.js:1:2": "at /_next/static/chunks/app/practice/page-0a1b2c3d.js:1:2",
		"/x/0123456789abcdef0123456789abcdef/y":                     "/x/[token]/y",
		// long words and long numbers stay
		"Maximum_update_depth_exceeded_in_componentDidUpdate": "Maximum_update_depth_exceeded_in_componentDidUpdate",
		"id 123456789012345678901234567890123456":             "id 123456789012345678901234567890123456",
		"@next/env and v1.2.3":                                "@next/env and v1.2.3",
	} {
		if got := redact(in); got != want {
			t.Errorf("redact(%q) = %q, want %q", in, got, want)
		}
	}
}

// Message, stack, page path and user agent are all cleaned; redaction runs before the cut, so
// a secret at the cut point is not half kept; unknown sources are logged as "other".
func TestClientErrorRedactsEveryField(t *testing.T) {
	s := newClientErrorServer(t)
	jwt := "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlLXZhbHVl"
	tok := "0123456789abcdef0123456789abcdef0123456789"
	msg := strings.Repeat("x ", (maxClientErrorMessage-10)/2) + tok // the token crosses the cut
	body, _ := json.Marshal(map[string]string{
		"message": msg,
		"stack":   "at f (/api/auth/reset-password?token=" + tok + ") for a@b.example " + jwt,
		"url":     "/verify/" + tok + "?token=" + tok,
		"source":  "evil\nsource",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/client-errors", bytes.NewReader(body))
	req.Header.Set("User-Agent", "Bot/1.0 (+mailto:ops@example.com) key="+tok)
	rec := httptest.NewRecorder()
	s.e.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status %d", rec.Code)
	}
	logged := s.log.String()
	for _, secret := range []string{tok, tok[:20], jwt, "a@b.example", "ops@example.com", "evil"} {
		if strings.Contains(logged, secret) {
			t.Errorf("%q reached the log: %s", secret, logged)
		}
	}
	l := s.lines(t)[0]
	if l["source"] != "other" {
		t.Errorf("source = %v, want other", l["source"])
	}
	if l["path"] != "/verify/[token]" {
		t.Errorf("path = %v", l["path"])
	}
	if l["stack"] != "at f (/api/auth/reset-password for [email] [jwt]" {
		t.Errorf("stack = %v", l["stack"])
	}
	if l["user_agent"] != "Bot/1.0 (+mailto:[email]) key=[token]" {
		t.Errorf("user_agent = %v", l["user_agent"])
	}
	if !strings.HasSuffix(l["message"].(string), "[token]") {
		t.Errorf("message does not end with [token]: %q", l["message"])
	}
}

func TestReportSource(t *testing.T) {
	for in, want := range map[string]string{
		"error": "error", "unhandledrejection": "unhandledrejection", "boundary": "boundary", "manual": "manual",
		"": "other", "Error": "other", "x": "other",
	} {
		if got := reportSource(in); got != want {
			t.Errorf("reportSource(%q) = %q, want %q", in, got, want)
		}
	}
}
