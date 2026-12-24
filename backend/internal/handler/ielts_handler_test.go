package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/service"
)

type fakeLLM struct {
	reply string
	err   error
	calls int
}

func (f *fakeLLM) Complete(context.Context, string, string) (string, error) {
	f.calls++
	return f.reply, f.err
}

// postFollowup runs the handler like Echo does (errors go through the HTTP error handler).
func postFollowup(t *testing.T, llm service.LLMCompleter, body string, auth bool) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	h := NewIeltsHandler(nil, service.NewExaminerService(llm))
	req := httptest.NewRequest(http.MethodPost, "/api/ielts/followup", strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	req.Header.Set(i18n.Header, "en")
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if auth {
		c.Set(middleware.ContextKeyUserID, uuid.New())
	}
	if err := h.Followup(c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	return rec
}

const followupBody = `{"taskType":"part3","topic":"Describe a website you often use","turns":[{"question":"Do you think people spend too much time online?","answer":"Yes, especially teenagers on TikTok."}]}`

func TestFollowupHandlerOK(t *testing.T) {
	llm := &fakeLLM{reply: `{"question":"Why do you think teenagers find TikTok so hard to put down?","why":"You mentioned TikTok; the examiner asks for reasons."}`}
	rec := postFollowup(t, llm, followupBody, true)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var out struct{ Question, Why, Lang string }
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(out.Question, "?") || out.Why == "" || out.Lang != "en" {
		t.Fatalf("unexpected body %+v", out)
	}
}

func TestFollowupHandlerErrors(t *testing.T) {
	ok := `{"question":"Why do you think teenagers like it?","why":"x"}`
	tooMany := `{"taskType":"part3","topic":"t","turns":[` + strings.Repeat(`{"question":"q?","answer":"a"},`, 6) + `{"question":"q?","answer":"a"}]}`
	longAnswer := `{"taskType":"part1","topic":"t","turns":[{"question":"q?","answer":"` + strings.Repeat("a", 2001) + `"}]}`
	cases := []struct {
		name string
		llm  service.LLMCompleter
		body string
		auth bool
		want int
	}{
		{"no auth", &fakeLLM{reply: ok}, followupBody, false, http.StatusUnauthorized},
		{"bad json", &fakeLLM{reply: ok}, `{"taskType":`, true, http.StatusBadRequest},
		{"part2", &fakeLLM{reply: ok}, strings.Replace(followupBody, "part3", "part2", 1), true, http.StatusBadRequest},
		{"7 turns", &fakeLLM{reply: ok}, tooMany, true, http.StatusBadRequest},
		{"answer > 2000", &fakeLLM{reply: ok}, longAnswer, true, http.StatusBadRequest},
		{"llm fails", &fakeLLM{err: errors.New("429")}, followupBody, true, http.StatusServiceUnavailable},
		{"llm garbage", &fakeLLM{reply: "no json"}, followupBody, true, http.StatusServiceUnavailable},
		{"llm off", nil, followupBody, true, http.StatusServiceUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if rec := postFollowup(t, tc.llm, tc.body, tc.auth); rec.Code != tc.want {
				t.Fatalf("status %d, want %d: %s", rec.Code, tc.want, rec.Body)
			}
		})
	}
}

// The UI shows error messages as they are: they come in the learner's language (body lang
// first, else the request language).
func TestFollowupHandlerErrorsAreTranslated(t *testing.T) {
	vi := strings.Replace(followupBody, `"turns"`, `"lang":"vi","turns"`, 1)
	cases := []struct {
		name, body string
		llm        service.LLMCompleter
		want       string
	}{
		{"503 vi", vi, &fakeLLM{err: errors.New("429")}, i18n.T("vi", i18n.MsgExaminerBusy)},
		{"503 en", followupBody, nil, i18n.T("en", i18n.MsgExaminerBusy)},
		{"400 vi", strings.Replace(vi, "part3", "part2", 1), nil, i18n.T("vi", i18n.MsgFollowupInvalid)},
		{"400 bad json", `{"taskType":`, nil, i18n.T("en", i18n.MsgFollowupInvalid)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := postFollowup(t, tc.llm, tc.body, true)
			var out struct{ Message string }
			if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
			if out.Message != tc.want {
				t.Fatalf("message %q, want %q", out.Message, tc.want)
			}
		})
	}
}
