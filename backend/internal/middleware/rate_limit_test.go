package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestAuthRateLimitPerClientIP(t *testing.T) {
	if NewAuthRateLimit(0) != nil {
		t.Fatal("0 must turn the limit off (nil)")
	}
	e := echo.New()
	e.IPExtractor = echo.ExtractIPFromXFFHeader() // as in main
	e.POST("/login", ok, NewAuthRateLimit(3))

	send := func(peer, xff string) int {
		req := httptest.NewRequest(http.MethodPost, "/login", nil)
		req.RemoteAddr = peer
		if xff != "" {
			req.Header.Set(echo.HeaderXForwardedFor, xff)
		}
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec.Code
	}

	// Behind a private proxy (Traefik / Tailscale): the client is the X-Forwarded-For address.
	for i := 0; i < 3; i++ {
		if code := send("10.42.0.7:5000", "203.0.113.9"); code != http.StatusOK {
			t.Fatalf("request %d: %d", i+1, code)
		}
	}
	if code := send("10.42.0.7:5000", "203.0.113.9"); code != http.StatusTooManyRequests {
		t.Fatalf("4th request from the same client: %d, want 429", code)
	}
	if code := send("10.42.0.7:5000", "198.51.100.4"); code != http.StatusOK {
		t.Fatalf("another client behind the same proxy has its own limit: %d", code)
	}
	// A public peer cannot pick a fresh identity with a fake X-Forwarded-For.
	for i := 0; i < 3; i++ {
		send("192.0.2.50:4000", "")
	}
	if code := send("192.0.2.50:4000", "198.18.0.1"); code != http.StatusTooManyRequests {
		t.Fatalf("faked X-Forwarded-For from a public peer must not reset the limit: %d", code)
	}
}
