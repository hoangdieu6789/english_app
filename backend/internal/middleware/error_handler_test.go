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
	echomw "github.com/labstack/echo/v4/middleware"
)

// serveErr runs one GET through an Echo whose route returns err. custom = use ErrorHandler.
func serveErr(t *testing.T, err error, custom bool, logger *log.Logger) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	if custom {
		e.HTTPErrorHandler = ErrorHandler(e, logger)
	}
	e.Use(echomw.RequestID())
	e.GET("/x", func(c echo.Context) error { return err })
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/x", nil))
	return rec
}

func TestErrorHandlerKeepsBodyAndLogs5xx(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		code   int
		logged bool
		inLog  []string
	}{
		{"500 with cause", echo.NewHTTPError(http.StatusInternalServerError, "failed to login").SetInternal(errors.New("db down")),
			500, true, []string{"http 500 GET /x", "failed to login", "db down"}},
		{"502 without cause", echo.NewHTTPError(http.StatusBadGateway, "text to speech failed"),
			502, true, []string{"http 502 GET /x", "text to speech failed"}},
		{"plain error", errors.New("boom"),
			500, true, []string{"http 500 GET /x", "Internal Server Error", "boom"}},
		{"400 not logged", echo.NewHTTPError(http.StatusBadRequest, "invalid request body"),
			400, false, nil},
		{"404 not logged", echo.ErrNotFound, 404, false, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var out bytes.Buffer
			got := serveErr(t, tc.err, true, log.New(&out, "", 0))
			want := serveErr(t, tc.err, false, nil)
			if got.Code != tc.code || want.Code != tc.code {
				t.Fatalf("status got %d want %d (default %d)", got.Code, tc.code, want.Code)
			}
			if got.Body.String() != want.Body.String() {
				t.Fatalf("body changed: got %q, default handler %q", got.Body.String(), want.Body.String())
			}
			logLine := out.String()
			if !tc.logged {
				if logLine != "" {
					t.Fatalf("unexpected log %q", logLine)
				}
				return
			}
			for _, s := range tc.inLog {
				if !strings.Contains(logLine, s) {
					t.Fatalf("log %q lacks %q", logLine, s)
				}
			}
			id := got.Header().Get(echo.HeaderXRequestID)
			if id == "" || !strings.Contains(logLine, "id="+id) {
				t.Fatalf("log %q lacks request id %q", logLine, id)
			}
		})
	}
}

func TestErrorHandlerBodyShape(t *testing.T) {
	rec := serveErr(t, echo.NewHTTPError(http.StatusInternalServerError, "failed to register").SetInternal(errors.New("secret detail")), true, log.New(&bytes.Buffer{}, "", 0))
	body := strings.TrimSpace(rec.Body.String())
	if body != `{"message":"failed to register"}` {
		t.Fatalf("body = %s", body)
	}
}
