package service

import (
	"errors"
	"strings"
)

// ErrSignupClosed: the e-mail is not on the sign-up allowlist (config SIGNUP_ALLOWED_EMAILS).
var ErrSignupClosed = errors.New("sign-up is closed for this e-mail")

// SignupAllowed reports whether email may create an account under allowlist:
//   - "" (empty): anyone (local use, the default);
//   - "none": nobody;
//   - otherwise a comma list of e-mails ("me@x.com") and domain patterns ("*@x.com").
//
// Matching ignores case and spaces, like NormalizeEmail.
func SignupAllowed(allowlist, email string) bool {
	allowlist = strings.TrimSpace(allowlist)
	if allowlist == "" {
		return true
	}
	email = NormalizeEmail(email)
	at := strings.LastIndex(email, "@")
	if at <= 0 {
		return false
	}
	for _, entry := range strings.Split(allowlist, ",") {
		entry = NormalizeEmail(entry)
		switch {
		case entry == "" || entry == "none":
			continue
		case strings.HasPrefix(entry, "*@"):
			if email[at:] == entry[1:] {
				return true
			}
		case entry == email:
			return true
		}
	}
	return false
}
