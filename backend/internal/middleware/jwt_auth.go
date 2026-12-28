package middleware

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/pkg/config"
)

const ContextKeyUserID = "user_id"

const AccessTokenCookieName = "access_token"

type JWTAuth struct {
	cfg *config.Config
	// metering counts the paid AI calls per plan in Postgres (Meter, SUB-001 P2); nil = no
	// limit. It replaced the in-memory AIQuota (CODE-29).
	metering Metering
	// access reads the role and status for RequirePermission; nil = every check refused.
	access AccessLookup
	// homework checks and bills homework answers (CLS-002, MeterHomework); nil = homework
	// answers are refused (404 assignment_not_found).
	homework Homework
}

func NewJWTAuth(cfg *config.Config) *JWTAuth {
	return &JWTAuth{cfg: cfg}
}

// RequireAuth reads the access token from the Authorization: Bearer ***
// first (mobile clients), falling back to the httpOnly cookie (web clients).
func (a *JWTAuth) RequireAuth(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		userID, err := a.userID(c)
		if err != nil {
			return err
		}
		c.Set(ContextKeyUserID, userID)
		return next(c)
	}
}

// OptionalAuth sets the learner's id like RequireAuth when the request has a valid access
// token, and lets the request through without one (or with a bad one): for routes that also
// work signed out (POST /api/client-errors).
func (a *JWTAuth) OptionalAuth(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		if userID, err := a.userID(c); err == nil {
			c.Set(ContextKeyUserID, userID)
		}
		return next(c)
	}
}

// userID is the subject of the request's access token, or the 401 RequireAuth answers.
func (a *JWTAuth) userID(c echo.Context) (uuid.UUID, error) {
	raw := a.extractToken(c)
	if raw == "" {
		return uuid.UUID{}, echo.NewHTTPError(http.StatusUnauthorized, "missing access token")
	}

	token, err := jwt.Parse(raw, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
		}
		return []byte(a.cfg.JWTAccessSecret), nil
	})
	if err != nil || !token.Valid {
		return uuid.UUID{}, echo.NewHTTPError(http.StatusUnauthorized, "invalid or expired access token")
	}

	claims, ok := token.Claims.(jwt.MapClaims)
	if !ok {
		return uuid.UUID{}, echo.NewHTTPError(http.StatusUnauthorized, "invalid token claims")
	}

	sub, _ := claims["sub"].(string)
	userID, err := uuid.Parse(sub)
	if err != nil {
		return uuid.UUID{}, echo.NewHTTPError(http.StatusUnauthorized, "invalid subject claim")
	}
	return userID, nil
}

func (a *JWTAuth) extractToken(c echo.Context) string {
	if h := c.Request().Header.Get("Authorization"); h != "" {
		parts := strings.SplitN(h, " ", 2)
		if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
			return parts[1]
		}
	}
	if cookie, err := c.Cookie(AccessTokenCookieName); err == nil {
		return cookie.Value
	}
	return ""
}
