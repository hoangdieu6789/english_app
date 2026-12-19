package handler

import (
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
)

// RegisterAuthRoutes adds the auth routes. limit (may be nil) guards the routes that take a
// password or an e-mail, against password guessing and sign-up / reset spam.
func RegisterAuthRoutes(api *echo.Group, h *AuthHandler, jwtAuth *middleware.JWTAuth, limit echo.MiddlewareFunc) {
	var guard []echo.MiddlewareFunc
	if limit != nil {
		guard = append(guard, limit)
	}
	auth := api.Group("/auth")
	auth.POST("/register", h.Register, guard...)
	auth.POST("/login", h.Login, guard...)
	auth.POST("/refresh", h.Refresh)
	auth.POST("/logout", h.Logout)
	auth.POST("/forgot-password", h.ForgotPassword, guard...)
	auth.POST("/reset-password", h.ResetPassword, guard...)
	auth.GET("/me", h.Me, jwtAuth.RequireAuth)
}
