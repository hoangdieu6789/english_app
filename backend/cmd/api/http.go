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

// immutableCache lets browsers and proxies keep a successful answer for a year without
// asking again. Errors (a deleted recording's 404) are not marked.
func immutableCache(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		res := c.Response()
		res.Before(func() {
			if res.Status == http.StatusOK || res.Status == http.StatusPartialContent || res.Status == http.StatusNotModified {
				res.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
			}
		})
		return next(c)
	}
}
