package middleware

import (
	"errors"
	"log"
	"net/http"

	"github.com/labstack/echo/v4"
)

// ErrorHandler is the app's echo.HTTPErrorHandler. For a 5xx answer it logs the method,
// path, request id, status, message and the internal cause (echo.HTTPError.SetInternal, or
// the plain error a handler returned); then echo's default handler writes the same JSON
// body as before ({"message": "..."}), which lib/http.ts and lib/api-client.ts read.
// logger nil = the standard logger.
func ErrorHandler(e *echo.Echo, logger *log.Logger) echo.HTTPErrorHandler {
	if logger == nil {
		logger = log.Default()
	}
	return func(err error, c echo.Context) {
		code, msg, cause := http.StatusInternalServerError, any(http.StatusText(http.StatusInternalServerError)), err
		var he *echo.HTTPError
		if errors.As(err, &he) {
			code, msg, cause = he.Code, he.Message, he.Internal
		}
		if code >= 500 {
			req := c.Request()
			id := c.Response().Header().Get(echo.HeaderXRequestID)
			if id == "" {
				id = req.Header.Get(echo.HeaderXRequestID)
			}
			if cause != nil {
				logger.Printf("http %d %s %s id=%s: %v: %v", code, req.Method, req.URL.Path, id, msg, cause)
			} else {
				logger.Printf("http %d %s %s id=%s: %v", code, req.Method, req.URL.Path, id, msg)
			}
		}
		e.DefaultHTTPErrorHandler(err, c)
	}
}
