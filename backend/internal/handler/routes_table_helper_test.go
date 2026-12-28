package handler

import (
	"net/http"

	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/rbac"
)

// permProbeHeader: the route table's stand-in for RequirePermission names the permission it
// guards in this header and answers 403 before the handler.
const permProbeHeader = "X-Route-Perm"

// meterProbeHeader: the stand-in for Meter / MeterOrMock names the metric (and "+mock") and
// lets the request go on.
const meterProbeHeader = "X-Route-Meter"

func probeMeter(suffix string) func(metric string) echo.MiddlewareFunc {
	return func(metric string) echo.MiddlewareFunc {
		return func(next echo.HandlerFunc) echo.HandlerFunc {
			return func(c echo.Context) error {
				c.Response().Header().Set(meterProbeHeader, metric+suffix)
				return next(c)
			}
		}
	}
}

func probePerm(p rbac.Permission) echo.MiddlewareFunc {
	return func(echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			c.Response().Header().Set(permProbeHeader, string(p))
			return c.NoContent(http.StatusForbidden)
		}
	}
}

// handlersForTable are the handlers with no services.
func handlersForTable() Handlers {
	return Handlers{
		Health:        NewHealthHandler(nil),
		Uploads:       NewUploadsHandler("", "/uploads", nil),
		Auth:          &AuthHandler{},
		Pronunciation: &PronunciationHandler{},
		Practice:      &PracticeHandler{},
		Ielts:         &IeltsHandler{},
		Progress:      &ProgressHandler{},
		Review:        &ReviewHandler{},
		Settings:      &SettingsHandler{},
		Coach:         &CoachHandler{},
		Games:         &GameHandler{},
		Listening:     &ListeningHandler{},
		ClientErrors:  NewClientErrorHandler(nil),
		Admin:         &AdminHandler{},
		Billing:       &BillingHandler{},
		Classes:       &ClassHandler{},
		Homework:      &HomeworkHandler{},
	}
}

// registerRoutesForTable registers the routes the way cmd/api/main.go does (RegisterRoutes:
// the same route middleware), with handlers that have no services and Perm replaced by
// probePerm so the table can name each route's permission. TestAdminRoutesRealGuard checks
// the real Perm (RequirePermission) on every admin route.
func registerRoutesForTable(e *echo.Echo, jwtAuth *middleware.JWTAuth, limit echo.MiddlewareFunc) {
	mw := newRouteMiddleware(jwtAuth, limit)
	mw.Perm = probePerm
	mw.Meter, mw.MeterOrMock = probeMeter(""), probeMeter("+mock")
	mw.MeterHomework = func(metric string, mock, _ bool) echo.MiddlewareFunc {
		if mock {
			return probeMeter("+mock|class_pool")(metric)
		}
		return probeMeter("|class_pool")(metric)
	}
	mw.ClassJoinLimit = limit // shows the per-IP join-code limit as authRateLimit=true
	registerRoutes(e, mw, handlersForTable())
}
