package middleware

import (
	"context"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/rbac"
	"englishapp/backend/internal/repository"
)

// ContextKeyRole holds the signed-in user's rbac.Role after RequirePermission.
const ContextKeyRole = "user_role"

// Error codes of 403 answers (SUB-001 error contract): the body is {"code", "message"}, so
// clients that read only "message" keep working.
const (
	CodeForbidden       = "forbidden"
	CodeAccountDisabled = "account_disabled"
)

// ErrorBody is a JSON error with a machine-readable code.
type ErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// CodedError is an echo error whose body carries a code.
func CodedError(status int, code, message string) *echo.HTTPError {
	return echo.NewHTTPError(status, ErrorBody{Code: code, Message: message})
}

// AccessLookup reads the role and status of a user (repository.AccessRepository).
type AccessLookup interface {
	GetAccess(ctx context.Context, id uuid.UUID) (repository.UserAccess, error)
}

// SetAccessLookup turns on RequirePermission. Without it every permission check is refused
// (deny by default).
func (a *JWTAuth) SetAccessLookup(l AccessLookup) { a.access = l }

// RequirePermission is route middleware for admin routes; put it after RequireAuth. It reads
// the user's role and status from the database on every request (no role in the JWT), so a
// demotion or a disable works at once: disabled → 403 account_disabled, role without p →
// 403 forbidden, user gone → 401.
func (a *JWTAuth) RequirePermission(p rbac.Permission) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			lang := RequestLang(c)
			userID, ok := c.Get(ContextKeyUserID).(uuid.UUID)
			if !ok {
				return echo.NewHTTPError(http.StatusUnauthorized, "not authenticated")
			}
			if a.access == nil {
				return CodedError(http.StatusForbidden, CodeForbidden, i18n.T(lang, i18n.MsgForbidden))
			}
			acc, err := a.access.GetAccess(c.Request().Context(), userID)
			if errors.Is(err, repository.ErrNotFound) {
				return echo.NewHTTPError(http.StatusUnauthorized, "not authenticated")
			}
			if err != nil {
				return echo.NewHTTPError(http.StatusInternalServerError, "failed to check permission").SetInternal(err)
			}
			if acc.Disabled {
				return CodedError(http.StatusForbidden, CodeAccountDisabled, i18n.T(lang, i18n.MsgAccountDisabled))
			}
			if !rbac.Can(rbac.Role(acc.Role), p) {
				return CodedError(http.StatusForbidden, CodeForbidden, i18n.T(lang, i18n.MsgForbidden))
			}
			c.Set(ContextKeyRole, rbac.Role(acc.Role))
			return next(c)
		}
	}
}
