package handler

import (
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
)

// registerRoutesForTable registers the routes the way cmd/api/main.go does (RegisterRoutes),
// with handlers that have no services.
func registerRoutesForTable(e *echo.Echo, jwtAuth *middleware.JWTAuth, limit echo.MiddlewareFunc) {
	RegisterRoutes(e, jwtAuth, limit, Handlers{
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
	})
}
