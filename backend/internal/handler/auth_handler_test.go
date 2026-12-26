package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"golang.org/x/crypto/bcrypt"

	"englishapp/backend/internal/i18n"
)

// postAuth sends body to the auth handler fn (no service: the request must stop before it).
func postAuth(t *testing.T, fn func(*AuthHandler, echo.Context) error, body, lang string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/api/auth/x", strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	if lang != "" {
		req.Header.Set(i18n.Header, lang)
	}
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if err := fn(&AuthHandler{}, c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	return rec
}

func TestPasswordTooLongIs400(t *testing.T) {
	long := strings.Repeat("a", maxPasswordBytes+1)
	accented := strings.Repeat("ệ", 25) // 25 letters, 75 bytes
	register := func(h *AuthHandler, c echo.Context) error { return h.Register(c) }
	reset := func(h *AuthHandler, c echo.Context) error { return h.ResetPassword(c) }
	cases := []struct {
		name string
		fn   func(*AuthHandler, echo.Context) error
		body string
		lang string
	}{
		{"register en", register, `{"email":"a@b.co","password":"` + long + `"}`, "en"},
		{"register vi accented", register, `{"email":"a@b.co","password":"` + accented + `"}`, "vi"},
		{"reset en", reset, `{"token":"t","password":"` + long + `"}`, "en"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := postAuth(t, tc.fn, tc.body, tc.lang)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, body %s", rec.Code, rec.Body.String())
			}
			var body struct {
				Message string `json:"message"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			want := strings.Replace(i18n.T(tc.lang, i18n.MsgPasswordTooLong), "%d", "72", 1)
			if body.Message != want {
				t.Fatalf("message = %q, want %q", body.Message, want)
			}
		})
	}
}

func TestPasswordLimitMatchesBcrypt(t *testing.T) {
	ok := strings.Repeat("a", maxPasswordBytes)
	if passwordTooLong(nil, ok) != nil {
		t.Fatal("a 72-byte password must be allowed")
	}
	if _, err := bcrypt.GenerateFromPassword([]byte(ok), bcrypt.MinCost); err != nil {
		t.Fatalf("bcrypt refuses 72 bytes: %v", err)
	}
	if _, err := bcrypt.GenerateFromPassword([]byte(ok+"a"), bcrypt.MinCost); err == nil {
		t.Fatal("bcrypt accepts 73 bytes; the limit is no longer needed")
	}
}

func TestPasswordTooLongMessageInBothLanguages(t *testing.T) {
	vi, en := i18n.T("vi", i18n.MsgPasswordTooLong), i18n.T("en", i18n.MsgPasswordTooLong)
	if vi == en || !strings.Contains(vi, "%d") || !strings.Contains(en, "%d") {
		t.Fatalf("vi %q en %q", vi, en)
	}
}
