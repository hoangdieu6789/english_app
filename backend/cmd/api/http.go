package main

import (
	"net/http"
	"strings"

	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"
)

// requestBodyLimit caps every request body at 12 MB (audio uploads are at most 10 MB). The
// lesson import (POST /api/lessons) has its own 32 MB limit on the route, so it is skipped
// here: a global limit runs before the route's own middleware and would win.
func requestBodyLimit() echo.MiddlewareFunc {
	return echomw.BodyLimitWithConfig(echomw.BodyLimitConfig{
		Limit: "12M",
		Skipper: func(c echo.Context) bool {
			return c.Request().Method == http.MethodPost && c.Path() == "/api/lessons"
		},
	})
}

// gzipResponses compresses answers of 1 KB and more (JSON lists, mostly). Audio is skipped:
// the uploaded files under audioPrefix and GET /api/tts are already compressed, and their
// handlers answer Range requests, which a gzip body would break.
func gzipResponses(audioPrefix string) echo.MiddlewareFunc {
	return echomw.GzipWithConfig(echomw.GzipConfig{
		Level:     5,
		MinLength: 1024,
		Skipper: func(c echo.Context) bool {
			p := c.Request().URL.Path
			return strings.HasPrefix(p, audioPrefix+"/") || p == "/api/tts"
		},
	})
}
