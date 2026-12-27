package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
)

func TestRequestLang(t *testing.T) {
	e := echo.New()
	for header, want := range map[string]string{"": i18n.Default, "en": "en", " EN ": "en", "vi": "vi", "fr": i18n.Default} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		if header != "" {
			req.Header.Set(i18n.Header, header)
		}
		if got := RequestLang(e.NewContext(req, httptest.NewRecorder())); got != want {
			t.Errorf("%q: got %q, want %q", header, got, want)
		}
	}
}
