package middleware

import (
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
)

// RequestLang returns the request's language: the i18n.Header the frontend sends, else
// i18n.Default. It lives here, not in i18n, so services (which import i18n) do not depend on
// Echo; handlers read the language and pass it to services as a plain string.
func RequestLang(c echo.Context) string {
	return i18n.Normalize(c.Request().Header.Get(i18n.Header))
}
