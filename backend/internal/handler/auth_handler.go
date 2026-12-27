package handler

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/go-playground/validator/v10"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/service"
	"englishapp/backend/pkg/config"
)

const (
	accessCookieName  = "access_token"
	refreshCookieName = "refresh_token"
)

var validate = validator.New()

// maxPasswordBytes: bcrypt uses at most 72 bytes and Go's bcrypt refuses longer passwords
// (it would be a 500), so register and reset answer 400 above it.
const maxPasswordBytes = 72

// passwordTooLong returns the 400 for a password over maxPasswordBytes, or nil.
func passwordTooLong(c echo.Context, password string) error {
	if len(password) <= maxPasswordBytes {
		return nil
	}
	return echo.NewHTTPError(http.StatusBadRequest, fmt.Sprintf(i18n.T(middleware.RequestLang(c), i18n.MsgPasswordTooLong), maxPasswordBytes))
}

type AuthHandler struct {
	svc *service.AuthService
	cfg *config.Config
}

func NewAuthHandler(svc *service.AuthService, cfg *config.Config) *AuthHandler {
	return &AuthHandler{svc: svc, cfg: cfg}
}

// Routes adds the auth routes. The routes that take a password or an e-mail have the auth
// rate limit (password guessing, sign-up and reset spam).
func (h *AuthHandler) Routes(api *echo.Group, mw RouteMiddleware) {
	guard := mw.authLimit()
	auth := api.Group("/auth")
	auth.POST("/register", h.Register, guard...)
	auth.POST("/login", h.Login, guard...)
	auth.POST("/refresh", h.Refresh)
	auth.POST("/logout", h.Logout)
	auth.POST("/forgot-password", h.ForgotPassword, guard...)
	auth.POST("/reset-password", h.ResetPassword, guard...)
	auth.GET("/me", h.Me, mw.RequireAuth)
}

type registerRequest struct {
	Email    string `json:"email" validate:"required,email"`
	Password string `json:"password" validate:"required,min=8"`
}

func (h *AuthHandler) Register(c echo.Context) error {
	var req registerRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	req.Email = service.NormalizeEmail(req.Email)
	if err := passwordTooLong(c, req.Password); err != nil {
		return err
	}
	if err := validate.Struct(req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	}

	user, tokens, err := h.svc.Register(c.Request().Context(), req.Email, req.Password)
	if err != nil {
		if errors.Is(err, service.ErrEmailTaken) {
			return echo.NewHTTPError(http.StatusConflict, "email already registered")
		}
		if errors.Is(err, service.ErrSignupClosed) {
			return echo.NewHTTPError(http.StatusForbidden, i18n.T(middleware.RequestLang(c), i18n.MsgSignupClosed))
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to register").SetInternal(err)
	}

	h.setAuthCookies(c, tokens) // signed in right away
	return c.JSON(http.StatusCreated, map[string]any{
		"id":    user.ID,
		"email": user.Email,
	})
}

type loginRequest struct {
	Email    string `json:"email" validate:"required,email"`
	Password string `json:"password" validate:"required"`
	Remember *bool  `json:"remember"` // "remember me"; missing = true
}

func (h *AuthHandler) Login(c echo.Context) error {
	var req loginRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	req.Email = service.NormalizeEmail(req.Email)
	if err := validate.Struct(req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, err.Error())
	}

	remember := req.Remember == nil || *req.Remember
	user, tokens, err := h.svc.Login(c.Request().Context(), req.Email, req.Password, remember)
	if err != nil {
		if errors.Is(err, service.ErrInvalidCredentials) {
			return echo.NewHTTPError(http.StatusUnauthorized, "invalid email or password")
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to login").SetInternal(err)
	}

	h.setAuthCookies(c, tokens)
	return c.JSON(http.StatusOK, map[string]any{
		"id":    user.ID,
		"email": user.Email,
	})
}

func (h *AuthHandler) Refresh(c echo.Context) error {
	cookie, err := c.Cookie(refreshCookieName)
	if err != nil || cookie.Value == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "missing refresh token")
	}

	tokens, err := h.svc.Refresh(c.Request().Context(), cookie.Value)
	if err != nil {
		if errors.Is(err, service.ErrInvalidRefreshToken) {
			return echo.NewHTTPError(http.StatusUnauthorized, "invalid or expired refresh token")
		}
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to refresh").SetInternal(err)
	}

	h.setAuthCookies(c, tokens)
	return c.NoContent(http.StatusNoContent)
}

func (h *AuthHandler) Logout(c echo.Context) error {
	if cookie, err := c.Cookie(refreshCookieName); err == nil && cookie.Value != "" {
		if err := h.svc.Logout(c.Request().Context(), cookie.Value); err != nil {
			return echo.NewHTTPError(http.StatusInternalServerError, "failed to logout").SetInternal(err)
		}
	}
	h.clearAuthCookies(c)
	return c.NoContent(http.StatusNoContent)
}

func (h *AuthHandler) Me(c echo.Context) error {
	userID, err := requireUserID(c)
	if err != nil {
		return err
	}

	user, err := h.svc.Me(c.Request().Context(), userID)
	if err != nil {
		return echo.NewHTTPError(http.StatusUnauthorized, "not authenticated")
	}

	return c.JSON(http.StatusOK, map[string]any{
		"id":          user.ID,
		"email":       user.Email,
		"selfBand":    user.SelfBand,
		"targetBand":  user.TargetBand,
		"lang":        i18n.Normalize(user.Lang),
		"dailyGoal":   service.DailyGoalOrDefault(user.DailyGoal),
		"sampleVoice": service.SampleVoiceOrDefault(user.SampleVoice),
	})
}

func (h *AuthHandler) setAuthCookies(c echo.Context, tokens *service.AuthTokens) {
	c.SetCookie(&http.Cookie{
		Name:     accessCookieName,
		Value:    tokens.AccessToken,
		Path:     "/",
		Domain:   h.cfg.CookieDomain,
		MaxAge:   int(tokens.AccessTTL.Seconds()),
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
	refreshMaxAge := int(tokens.RefreshTTL.Seconds())
	if !tokens.Remember {
		refreshMaxAge = 0 // no Max-Age: the browser drops it when it closes
	}
	c.SetCookie(&http.Cookie{
		Name:     refreshCookieName,
		Value:    tokens.RefreshToken,
		Path:     "/api/auth",
		Domain:   h.cfg.CookieDomain,
		MaxAge:   refreshMaxAge,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *AuthHandler) clearAuthCookies(c echo.Context) {
	c.SetCookie(&http.Cookie{
		Name:     accessCookieName,
		Value:    "",
		Path:     "/",
		Domain:   h.cfg.CookieDomain,
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
	c.SetCookie(&http.Cookie{
		Name:     refreshCookieName,
		Value:    "",
		Path:     "/api/auth",
		Domain:   h.cfg.CookieDomain,
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

type forgotPasswordRequest struct {
	Email string `json:"email" validate:"required,email"`
}

// ForgotPassword always answers 202, so it does not tell whether an e-mail is registered.
func (h *AuthHandler) ForgotPassword(c echo.Context) error {
	var req forgotPasswordRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	req.Email = service.NormalizeEmail(req.Email)
	if err := validate.Struct(req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid email")
	}
	if err := h.svc.RequestPasswordReset(c.Request().Context(), req.Email); err != nil {
		c.Logger().Errorf("password reset request: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to request password reset").SetInternal(err)
	}
	return c.NoContent(http.StatusAccepted)
}

type resetPasswordRequest struct {
	Token    string `json:"token" validate:"required"`
	Password string `json:"password" validate:"required,min=8"`
}

func (h *AuthHandler) ResetPassword(c echo.Context) error {
	var req resetPasswordRequest
	if err := c.Bind(&req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
	}
	if err := passwordTooLong(c, req.Password); err != nil {
		return err
	}
	if err := validate.Struct(req); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "token and a password of at least 8 characters are required")
	}
	err := h.svc.ResetPassword(c.Request().Context(), req.Token, req.Password)
	if errors.Is(err, service.ErrInvalidResetToken) {
		return echo.NewHTTPError(http.StatusGone, "invalid or expired reset link")
	}
	if err != nil {
		c.Logger().Errorf("password reset: %v", err)
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to reset password").SetInternal(err)
	}
	h.clearAuthCookies(c)
	return c.NoContent(http.StatusNoContent)
}
