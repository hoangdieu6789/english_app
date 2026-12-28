package middleware

import (
	"fmt"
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
		// Same status rules as echo's DefaultHTTPErrorHandler (plain type check, an internal
		// *echo.HTTPError wins), so the log always matches what the client gets.
		code, msg, cause := http.StatusInternalServerError, any(http.StatusText(http.StatusInternalServerError)), err
		if he, ok := err.(*echo.HTTPError); ok {
			code, msg, cause = he.Code, he.Message, he.Internal
			if in, ok := he.Internal.(*echo.HTTPError); ok {
				code, msg = in.Code, in.Message
			}
		}
		if code >= 500 && !c.Response().Committed {
			req := c.Request()
			id := c.Response().Header().Get(echo.HeaderXRequestID)
			if id == "" {
				id = req.Header.Get(echo.HeaderXRequestID)
			}
			// The path and the whole line go through Redact: no token in the error log.
			if cause != nil {
				logger.Print(Redact(fmt.Sprintf("http %d %s %s id=%s: %v: %v", code, req.Method, redactedPath(req.URL.Path), id, msg, cause)))
			} else {
				logger.Print(Redact(fmt.Sprintf("http %d %s %s id=%s: %v", code, req.Method, redactedPath(req.URL.Path), id, msg)))
			}
		}
		e.DefaultHTTPErrorHandler(err, c)
	}
}
