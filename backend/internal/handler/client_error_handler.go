package handler

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
)

// Browser error reports (CODE-30): the frontend (lib/error-report.ts) sends uncaught errors and
// unhandled promise rejections here with navigator.sendBeacon. They are only logged (one
// structured line each), never stored. Signed in or not; rate limited per client IP.
const (
	// ClientErrorsPerMinute is the per-IP limit of POST /api/client-errors.
	ClientErrorsPerMinute = 10
	// clientErrorBodyLimit: a report is a few hundred bytes; the stack is cut on the client.
	clientErrorBodyLimit = 8 << 10

	maxClientErrorMessage = 1000
	maxClientErrorStack   = 4000
	maxClientErrorPath    = 300
	maxClientErrorUA      = 300
	maxClientErrorRelease = 64
)

// ClientErrorHandler logs browser error reports.
type ClientErrorHandler struct {
	log *slog.Logger
}

// NewClientErrorHandler logs to l (nil = slog.Default()).
func NewClientErrorHandler(l *slog.Logger) *ClientErrorHandler {
	return &ClientErrorHandler{log: l}
}

// Routes adds POST /client-errors: no RequireAuth (errors happen signed out too), the
// learner's id when the request has a valid access token (OptionalAuth), and its own per-IP
// rate limit (ClientErrorLimit).
func (h *ClientErrorHandler) Routes(g *echo.Group, mw RouteMiddleware) {
	var m []echo.MiddlewareFunc
	if mw.ClientErrorLimit != nil {
		m = append(m, mw.ClientErrorLimit)
	}
	if mw.OptionalAuth != nil {
		m = append(m, mw.OptionalAuth)
	}
	g.POST("/client-errors", h.Report, m...)
}

// clientErrorRequest is the JSON body. The client sends it as text/plain (a sendBeacon string,
// no CORS preflight), so the body is decoded here whatever its Content-Type.
type clientErrorRequest struct {
	Message string `json:"message"`
	Stack   string `json:"stack"`
	URL     string `json:"url"`
	Release string `json:"release"`
	Source  string `json:"source"` // one of clientErrorSources, else logged as "other"
}

// clientErrorSources are the report sources lib/error-report.ts sends.
var clientErrorSources = map[string]bool{"error": true, "unhandledrejection": true, "boundary": true, "manual": true}

func reportSource(s string) string {
	if clientErrorSources[s] {
		return s
	}
	return "other"
}

// Report logs one error report: 204, 400 (not JSON, no message) or 413 (over 8 KB).
func (h *ClientErrorHandler) Report(c echo.Context) error {
	body, err := io.ReadAll(io.LimitReader(c.Request().Body, clientErrorBodyLimit+1))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	if len(body) > clientErrorBodyLimit {
		return echo.NewHTTPError(http.StatusRequestEntityTooLarge, "error report too large")
	}
	var req clientErrorRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid JSON body")
	}
	msg := clean(strings.TrimSpace(req.Message), maxClientErrorMessage)
	if msg == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "message is required")
	}
	userID := ""
	if id, ok := c.Get(middleware.ContextKeyUserID).(uuid.UUID); ok {
		userID = id.String()
	}
	logger := h.log
	if logger == nil {
		logger = slog.Default()
	}
	logger.Warn("client error",
		"message", msg,
		"source", reportSource(req.Source),
		"path", pagePath(req.URL),
		"release", clean(req.Release, maxClientErrorRelease),
		"user_id", userID,
		"user_agent", clean(c.Request().UserAgent(), maxClientErrorUA),
		"request_id", c.Response().Header().Get(echo.HeaderXRequestID),
		"stack", clean(req.Stack, maxClientErrorStack),
	)
	return c.NoContent(http.StatusNoContent)
}

// pagePath is the path of the page URL without the query string and fragment (they may hold
// secrets: the reset-password link carries its token in the query), redacted.
func pagePath(raw string) string {
	if i := strings.IndexAny(raw, "?#"); i >= 0 {
		raw = raw[:i]
	}
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return clip(redact(u.Path), maxClientErrorPath)
}

// clean is what reaches the log for a free-text field: URL queries removed, secrets redacted,
// then cut to n runes (redacted before the cut, so a cut never leaves part of a secret behind).
func clean(s string, n int) string { return clip(redact(stripURLQueries(s)), n) }

// urlQuery matches the query string / fragment of a URL inside free text (stack frames,
// messages): absolute http(s) URLs and path-like ones (/api/auth/reset-password?token=...).
// Everything after the ? or # is dropped up to whitespace or a quote, parentheses included.
var urlQuery = regexp.MustCompile("((?:https?://|/)[^\\s?#\"'`]*)[?#][^\\s\"'`]*")

func stripURLQueries(s string) string { return urlQuery.ReplaceAllString(s, "$1") }

var (
	jwtLike   = regexp.MustCompile(`\beyJ[\w-]+\.[\w-]+\.[\w-]+\b`)
	emailLike = regexp.MustCompile(`[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}`)
	// tokenLike: a run of hex / base64 / base64url characters that may be a token (an API key,
	// a reset token, a session id); redactToken decides which runs are redacted.
	tokenLike = regexp.MustCompile(`[A-Za-z0-9+/_-]{32,}={0,2}`)
)

// redact replaces JWTs with [jwt], e-mail addresses with [email] and long random-looking
// tokens with [token].
func redact(s string) string {
	s = jwtLike.ReplaceAllString(s, "[jwt]")
	s = emailLike.ReplaceAllString(s, "[email]")
	return tokenLike.ReplaceAllStringFunc(s, redactToken)
}

// redactToken: each /-separated part of 32+ characters with both a letter and a digit becomes
// [token]. Paths (/_next/static/chunks/...) match tokenLike as a whole, so the parts are judged
// on their own; long words and long numbers stay.
func redactToken(m string) string {
	parts := strings.Split(m, "/")
	for i, p := range parts {
		if len(strings.TrimRight(p, "=")) >= 32 && strings.ContainsAny(p, "0123456789") && strings.IndexFunc(p, isASCIILetter) >= 0 {
			parts[i] = "[token]"
		}
	}
	return strings.Join(parts, "/")
}

func isASCIILetter(r rune) bool { return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') }

// clip cuts s to at most n runes (invalid UTF-8 is replaced).
func clip(s string, n int) string {
	s = strings.ToValidUTF8(s, "\uFFFD")
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}
