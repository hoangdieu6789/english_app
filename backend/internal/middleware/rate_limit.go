package middleware

import (
	"net/http"
	"time"

	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"
	"golang.org/x/time/rate"

	"englishapp/backend/internal/i18n"
)

// NewAuthRateLimit allows perMinute requests per client IP per minute (bursts up to perMinute)
// on the routes it guards; more get 429. perMinute <= 0 = no limit (nil). The client IP comes
// from Echo#IPExtractor, which main sets to trust X-Forwarded-For only from private proxies.
func NewAuthRateLimit(perMinute int) echo.MiddlewareFunc {
	if perMinute <= 0 {
		return nil
	}
	store := echomw.NewRateLimiterMemoryStoreWithConfig(echomw.RateLimiterMemoryStoreConfig{
		Rate:      rate.Limit(float64(perMinute) / 60),
		Burst:     perMinute,
		ExpiresIn: 10 * time.Minute,
	})
	tooMany := func(c echo.Context, _ string, _ error) error {
		return echo.NewHTTPError(http.StatusTooManyRequests, i18n.T(i18n.FromRequest(c), i18n.MsgTooManyRequests))
	}
	return echomw.RateLimiterWithConfig(echomw.RateLimiterConfig{
		Store: store,
		IdentifierExtractor: func(c echo.Context) (string, error) {
			return c.RealIP(), nil
		},
		ErrorHandler: func(c echo.Context, err error) error {
			return echo.NewHTTPError(http.StatusForbidden, "cannot identify the client")
		},
		DenyHandler: tooMany,
	})
}
