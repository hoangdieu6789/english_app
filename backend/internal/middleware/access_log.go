package middleware

import (
	"bytes"
	"encoding/json"
	"io"
	"regexp"
	"strings"

	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"
)

// Secrets must never reach a log line. Invite, reset and refresh tokens are 32 random bytes
// in hex (64 characters); the invite check takes its token in the body, and invite links carry
// it in the URL fragment, which browsers never send. These rules are the second line: anything
// that still puts a token in a URL (an old link, a hand-made request, a future route) is
// redacted before the access log and the error log write it.
const redacted = "[redacted]"

var (
	// Any run of 64 or more hex digits (a token, or a token's SHA-256).
	hexRun = regexp.MustCompile(`(?i)[0-9a-f]{64,}`)
	// One path segment after /api/auth/invite/ (the old GET /api/auth/invite/:token). It stops at
	// '/', '?', '#', a space or a quote, so the rest of a log line (request id, message) is kept.
	invitePath = regexp.MustCompile(`(/api/auth/invite/)([^/?#\s"]+)`)
	// Query values of parameters that carry secrets (?token=, ?invite=, ...).
	secretParam = regexp.MustCompile(`(?i)([?&](?:token|invite|invite_token|inviteToken|code|password)=)[^&#]*`)
)

// Redact removes tokens from a URI, a path or a whole log line: the segments after
// /api/auth/invite/, the values of secret query parameters and any run of 64+ hex digits.
func Redact(s string) string {
	s = invitePath.ReplaceAllStringFunc(s, func(m string) string {
		sub := invitePath.FindStringSubmatch(m)
		if sub[2] == "check" { // the real route (token in the body): keep it readable
			return m
		}
		return sub[1] + redacted
	})
	s = secretParam.ReplaceAllString(s, "${1}"+redacted)
	return hexRun.ReplaceAllString(s, redacted)
}

// accessLogFormat is echo's default Logger format with ${custom} in place of ${uri} (the
// redacted request URI) and without ${error} (an error message can quote the request).
const accessLogFormat = `{"time":"${time_rfc3339_nano}","id":"${id}","remote_ip":"${remote_ip}",` +
	`"host":"${host}","method":"${method}","uri":${custom},"user_agent":"${user_agent}",` +
	`"status":${status},"latency":${latency},"latency_human":"${latency_human}"` +
	`,"bytes_in":${bytes_in},"bytes_out":${bytes_out}}` + "\n"

// AccessLog is the request log (one JSON line per request, like echo's default Logger) with
// the URI redacted. out nil = echo's default output (stdout).
func AccessLog(out io.Writer) echo.MiddlewareFunc {
	cfg := echomw.LoggerConfig{
		Format: accessLogFormat,
		CustomTagFunc: func(c echo.Context, buf *bytes.Buffer) (int, error) {
			uri, err := json.Marshal(Redact(c.Request().RequestURI))
			if err != nil {
				return 0, err
			}
			return buf.Write(uri)
		},
	}
	if out != nil {
		cfg.Output = out
	}
	return echomw.LoggerWithConfig(cfg)
}

// redactedPath is the request path for the error log.
func redactedPath(p string) string {
	if p == "" {
		return p
	}
	return Redact(strings.TrimSpace(p))
}
