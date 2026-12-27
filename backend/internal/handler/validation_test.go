package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/service"
)

// CODE-19: the request structs use validator tags now. Each table runs the old hand-written
// check (copied from the handlers before the change) and the new one on the same requests and
// wants the same status and message.

type result struct {
	code int
	msg  string
}

func runCheck(t *testing.T, body string, check func(echo.Context) error) result {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if err := check(c); err != nil {
		e.HTTPErrorHandler(err, c)
		var b struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &b)
		return result{rec.Code, b.Message}
	}
	return result{http.StatusOK, ""}
}

func compareChecks(t *testing.T, bodies []string, old, new func(echo.Context) error) {
	t.Helper()
	sawOK, saw400 := false, false
	for _, body := range bodies {
		o, n := runCheck(t, body, old), runCheck(t, body, new)
		if o != n {
			t.Errorf("%s: old %+v, new %+v", body, o, n)
		}
		sawOK = sawOK || n.code == http.StatusOK
		saw400 = saw400 || n.code == http.StatusBadRequest
	}
	if !sawOK || !saw400 {
		t.Fatalf("table needs valid and invalid requests (ok %v, 400 %v)", sawOK, saw400)
	}
}

func TestGradeRequestValidation(t *testing.T) {
	old := func(c echo.Context) error {
		var req gradeRequest
		if err := c.Bind(&req); err != nil || req.Quality < 0 || req.Quality > 5 {
			return echo.NewHTTPError(http.StatusBadRequest, "quality must be 0-5")
		}
		return nil
	}
	new := func(c echo.Context) error {
		var req gradeRequest
		return bindValid(c, &req, gradeRequestMsg, gradeRequestMsg)
	}
	compareChecks(t, []string{
		`{"quality":0}`, `{"quality":1}`, `{"quality":3}`, `{"quality":5}`, `{}`, ``,
		`{"quality":-1}`, `{"quality":6}`, `{"quality":100}`, `{"quality":3.5}`, `{"quality":"4"}`,
		`{"quality":null}`, `not json`, `[]`,
	}, old, new)
}

func TestSampleRequestValidation(t *testing.T) {
	old := func(c echo.Context) error {
		var req sampleRequest
		if err := c.Bind(&req); err != nil || req.Question == "" {
			return echo.NewHTTPError(http.StatusBadRequest, "taskType and question are required")
		}
		return nil
	}
	new := func(c echo.Context) error {
		var req sampleRequest
		return bindValid(c, &req, sampleRequestMsg, sampleRequestMsg)
	}
	compareChecks(t, []string{
		`{"taskType":"part1","question":"Do you like tea?"}`, `{"question":"Q"}`, `{"question":" "}`,
		`{"taskType":"part1"}`, `{"question":""}`, `{}`, ``, `{"question":5}`, `not json`,
	}, old, new)
}

func TestSampleVoiceRequestValidation(t *testing.T) {
	old := func(c echo.Context) error {
		var req struct {
			SampleVoice string `json:"sampleVoice"`
		}
		if err := c.Bind(&req); err != nil {
			return echo.NewHTTPError(http.StatusBadRequest, "invalid request body")
		}
		if !service.ValidSampleVoice(req.SampleVoice) {
			return echo.NewHTTPError(http.StatusBadRequest, service.ErrInvalidSampleVoice.Error())
		}
		return nil
	}
	new := func(c echo.Context) error {
		var req sampleVoiceRequest
		return bindValid(c, &req, "invalid request body", service.ErrInvalidSampleVoice.Error())
	}
	bodies := []string{`{"sampleVoice":""}`, `{}`, `{"sampleVoice":"robot"}`, `{"sampleVoice":3}`, `not json`}
	for _, v := range service.SampleVoices {
		bodies = append(bodies, `{"sampleVoice":"`+v+`"}`, `{"sampleVoice":"`+strings.ToUpper(v)+`"}`)
	}
	compareChecks(t, bodies, old, new)
}

func TestOneWordValidation(t *testing.T) {
	old := func(word string) bool {
		return !(word == "" || len(word) > 40 || strings.ContainsAny(word, " \t\n"))
	}
	for _, w := range []string{
		"", "a", "thought", "well-known", "don't", strings.Repeat("a", 40), strings.Repeat("a", 41),
		strings.Repeat("ệ", 13), strings.Repeat("ệ", 14), // 39 and 42 bytes
		"two words", "tab\tword", "new\nline", "nbsp\u00a0word", "\r",
	} {
		if got, want := validate.Var(w, "one_word") == nil, old(w); got != want {
			t.Errorf("%q: new %v, old %v", w, got, want)
		}
	}
}

// The auth handlers keep validator's own message for register and login (unchanged).
func TestAuthValidationMessagesUnchanged(t *testing.T) {
	rec := postAuth(t, func(h *AuthHandler, c echo.Context) error { return h.Register(c) }, `{"email":"nope","password":"12345678"}`, "en")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "Field validation for 'Email' failed on the 'email' tag") {
		t.Fatalf("register: %d %s", rec.Code, rec.Body.String())
	}
	rec = postAuth(t, func(h *AuthHandler, c echo.Context) error { return h.ResetPassword(c) }, `{"token":"","password":"12345678"}`, "en")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "token and a password of at least 8 characters are required") {
		t.Fatalf("reset: %d %s", rec.Code, rec.Body.String())
	}
	rec = postAuth(t, func(h *AuthHandler, c echo.Context) error { return h.ForgotPassword(c) }, `{"email":"x"}`, "en")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "invalid email") {
		t.Fatalf("forgot: %d %s", rec.Code, rec.Body.String())
	}
}
