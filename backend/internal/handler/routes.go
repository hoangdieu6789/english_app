package handler

import (
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/rbac"
)

// Every route of the API is registered from here: each handler has a Routes method next
// to its handlers that adds its routes to a group, and RegisterRoutes calls them all.
// testdata/routes.golden lists every route with its guards (TestRouteTable).
//
// /readyz (DB readiness) has no auth and no rate limit, like /healthz.
// Today every /api route except the sign-in ones (/auth/register|login|refresh|logout|
// forgot-password|reset-password, POST /auth/invite/check) has RequireAuth, every route that
// calls a paid AI service has Meter(metric) (SUB-001 P2: per-plan limits counted in
// Postgres), and the stored audio needs a signed-in learner too. Two metrics are taken inside
// handlers because only some requests use them: tts_clips (GET /api/tts cache misses) and
// ielts_grading (the LLM step of an IELTS answer in POST /api/pronunciation/attempts).
// POST /api/client-errors (browser error reports) works signed out: OptionalAuth + its own
// per-IP rate limit. POST /api/billing/payos/webhook (SUB-001 P3) is public too: payOS signs
// the body (checked in the service), 64 KB, its own per-IP limit, 404 while payOS is off.
// Every /api/admin route has RequireAuth + Perm(permission) (SUB-001 P1:
// the role is read from the database per request; the route table fails without it).
// Every /api/teacher route (SUB-001 P4) has RequireAuth + Perm(classes.manage or
// class.progress.read); the class service filters every query by teacher_id. The class
// join-code routes (POST /api/classes/preview, /join) have RequireAuth + a per-IP limit
// (authRateLimit=true in the table) + a per-learner limit of wrong codes in Postgres.
// CLS-002: POST /api/pronunciation/attempts and /word also take homework answers
// (MeterHomework: shown as meter=<metric>|class_pool in the table): the class pool is billed
// before the learner's plan. /api/assignments/* are the learner's homework (current members
// only); /api/teacher/... assignment routes follow the P4 guards.

// RouteMiddleware is the route middleware handlers put on their routes.
type RouteMiddleware struct {
	RequireAuth echo.MiddlewareFunc // a signed-in learner (access token)
	// Meter takes one unit of a plan metric (SUB-001 P2; Postgres counters, replaces the
	// in-memory AIQuota); after RequireAuth. MeterOrMock also accepts the uses of a running
	// mock test (X-Mock-Test-Id) instead of a unit.
	Meter       func(metric string) echo.MiddlewareFunc
	MeterOrMock func(metric string) echo.MiddlewareFunc
	// MeterHomework is Meter (mock: MeterOrMock) for routes that also take homework answers
	// (CLS-002: assignmentId + position checked first, the class pool billed first);
	// wordRoute: the item must be a word.
	MeterHomework func(metric string, mock, wordRoute bool) echo.MiddlewareFunc
	// AuthLimit guards the routes that take a password or an e-mail (per client IP);
	// nil = no limit.
	AuthLimit echo.MiddlewareFunc
	// OptionalAuth sets the learner's id when there is a valid access token, else lets the
	// request through.
	OptionalAuth echo.MiddlewareFunc
	// ClientErrorLimit is the per-IP limit of the browser error reports; nil = no limit.
	ClientErrorLimit echo.MiddlewareFunc
	// WebhookLimit is the per-IP limit of the payOS webhook (public); nil = no limit.
	WebhookLimit echo.MiddlewareFunc
	// Perm checks a permission of the signed-in user's role (read from the DB); after
	// RequireAuth.
	Perm func(p rbac.Permission) echo.MiddlewareFunc
	// ClassJoinLimit is the per-IP limit of the class join-code routes (SUB-001 P4); nil = no
	// limit. The per-learner limit of wrong codes is in Postgres (service.ClassJoinAttempts).
	ClassJoinLimit echo.MiddlewareFunc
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
	Admin         *AdminHandler       // /api/admin/* (SUB-001 P1)
	Billing       *BillingHandler     // /api/me/entitlements, /api/billing/*, /api/events, /api/admin billing (P2)
	Classes       *ClassHandler       // /api/teacher/*, /api/classes/*, /api/admin/classes (P4)
	Homework      *HomeworkHandler    // assignments, class seats and pools (CLS-002)
}

// newRouteMiddleware is the route middleware of the real API: jwtAuth's guards and the auth
// rate limit (may be nil).
func newRouteMiddleware(jwtAuth *middleware.JWTAuth, authLimit echo.MiddlewareFunc) RouteMiddleware {
	return RouteMiddleware{
		RequireAuth: jwtAuth.RequireAuth, Meter: jwtAuth.Meter, MeterOrMock: jwtAuth.MeterOrMock, MeterHomework: jwtAuth.MeterHomework, AuthLimit: authLimit,
		OptionalAuth:     jwtAuth.OptionalAuth,
		ClientErrorLimit: middleware.NewAuthRateLimit(ClientErrorsPerMinute),
		WebhookLimit:     middleware.NewAuthRateLimit(WebhooksPerMinute),
		Perm:             jwtAuth.RequirePermission,
		ClassJoinLimit:   middleware.NewAuthRateLimit(ClassJoinsPerMinute),
	}
}

// RegisterRoutes adds every route of the API to e. authLimit (may be nil) is the auth rate
// limit (middleware.NewAuthRateLimit).
func RegisterRoutes(e *echo.Echo, jwtAuth *middleware.JWTAuth, authLimit echo.MiddlewareFunc, h Handlers) {
	registerRoutes(e, newRouteMiddleware(jwtAuth, authLimit), h)
}

func registerRoutes(e *echo.Echo, mw RouteMiddleware, h Handlers) {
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
	h.Admin.Routes(api, mw)
	h.Billing.Routes(api, mw)
	h.Classes.Routes(api, mw)
	h.Homework.Routes(api, mw)
}
