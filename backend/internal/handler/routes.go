package handler

import (
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
)

// Every route of the API is registered from here: each handler has a Routes method next
// to its handlers that adds its routes to a group, and RegisterRoutes calls them all.
// testdata/routes.golden lists every route with its guards (TestRouteTable).
//
// /readyz (DB readiness) has no auth and no rate limit, like /healthz.
// Today every /api route except the sign-in ones (/auth/register|login|refresh|logout|
// forgot-password|reset-password) has RequireAuth, every route that calls a paid AI service
// has AIQuota, and the stored audio needs a signed-in learner too. POST /api/client-errors
// (browser error reports) works signed out: OptionalAuth + its own per-IP rate limit.

// RouteMiddleware is the route middleware handlers put on their routes.
type RouteMiddleware struct {
	RequireAuth echo.MiddlewareFunc // a signed-in learner (access token)
	AIQuota     echo.MiddlewareFunc // the daily AI limit; after RequireAuth
	// AuthLimit guards the routes that take a password or an e-mail (per client IP);
	// nil = no limit.
	AuthLimit echo.MiddlewareFunc
	// OptionalAuth sets the learner's id when there is a valid access token, else lets the
	// request through.
	OptionalAuth echo.MiddlewareFunc
	// ClientErrorLimit is the per-IP limit of the browser error reports; nil = no limit.
	ClientErrorLimit echo.MiddlewareFunc
}

// authLimit is AuthLimit as a list for route registration (empty when there is none).
func (m RouteMiddleware) authLimit() []echo.MiddlewareFunc {
	if m.AuthLimit == nil {
		return nil
	}
	return []echo.MiddlewareFunc{m.AuthLimit}
}

// Handlers are the handlers that own routes.
type Handlers struct {
	Health        *HealthHandler  // /readyz, outside /api (/healthz stays in main.go)
	Uploads       *UploadsHandler // <AudioPublicURLPrefix>/*, outside /api
	Auth          *AuthHandler
	Pronunciation *PronunciationHandler
	Practice      *PracticeHandler
	Ielts         *IeltsHandler
	Progress      *ProgressHandler
	Review        *ReviewHandler
	Settings      *SettingsHandler
	Coach         *CoachHandler
	Games         *GameHandler
	Listening     *ListeningHandler
	ClientErrors  *ClientErrorHandler // POST /api/client-errors
}

// RegisterRoutes adds every route of the API to e. authLimit (may be nil) is the auth rate
// limit (middleware.NewAuthRateLimit).
func RegisterRoutes(e *echo.Echo, jwtAuth *middleware.JWTAuth, authLimit echo.MiddlewareFunc, h Handlers) {
	mw := RouteMiddleware{
		RequireAuth: jwtAuth.RequireAuth, AIQuota: jwtAuth.AIQuota, AuthLimit: authLimit,
		OptionalAuth:     jwtAuth.OptionalAuth,
		ClientErrorLimit: middleware.NewAuthRateLimit(ClientErrorsPerMinute),
	}
	h.Health.Routes(e)
	h.Uploads.Routes(e.Group(""), mw)
	api := e.Group("/api")
	h.Auth.Routes(api, mw)
	h.Pronunciation.Routes(api, mw)
	h.Practice.Routes(api, mw)
	h.Ielts.Routes(api, mw)
	h.Progress.Routes(api, mw)
	h.Review.Routes(api, mw)
	h.Settings.Routes(api, mw)
	h.Coach.Routes(api, mw)
	h.Games.Routes(api, mw)
	h.Listening.Routes(api, mw)
	h.ClientErrors.Routes(api, mw)
}
