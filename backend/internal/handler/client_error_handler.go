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
	maxClientErrorSource  = 32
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
	Source  string `json:"source"` // "error", "unhandledrejection", "boundary"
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
	msg := clip(stripURLQueries(strings.TrimSpace(req.Message)), maxClientErrorMessage)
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
		"source", clip(req.Source, maxClientErrorSource),
		"path", pagePath(req.URL),
		"release", clip(req.Release, maxClientErrorRelease),
		"user_id", userID,
		"user_agent", clip(c.Request().UserAgent(), maxClientErrorUA),
		"request_id", c.Response().Header().Get(echo.HeaderXRequestID),
		"stack", clip(stripURLQueries(req.Stack), maxClientErrorStack),
	)
	return c.NoContent(http.StatusNoContent)
}

// pagePath is the path of the page URL without the query string and fragment (they may hold
// secrets: the reset-password link carries its token in the query).
func pagePath(raw string) string {
	if i := strings.IndexAny(raw, "?#"); i >= 0 {
		raw = raw[:i]
	}
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return clip(u.Path, maxClientErrorPath)
}

// urlQuery matches the query string / fragment of an http(s) URL inside free text (stack
// frames, messages), so a token in a URL never reaches the log.
var urlQuery = regexp.MustCompile(`(https?://[^\s?#()]*)[?#][^\s()]*`)

func stripURLQueries(s string) string { return urlQuery.ReplaceAllString(s, "$1") }

// clip cuts s to at most n runes (invalid UTF-8 is replaced).
func clip(s string, n int) string {
	s = strings.ToValidUTF8(s, "\uFFFD")
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}
