package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/service"
)

type fakeDailyGoals struct{ saved []int }

func (f *fakeDailyGoals) UpdateDailyGoal(_ context.Context, _ uuid.UUID, goal int) error {
	f.saved = append(f.saved, goal)
	return nil
}

func putDailyGoal(t *testing.T, repo *fakeDailyGoals, body string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	h := NewSettingsHandler(service.NewDailyGoalService(repo), nil, nil)
	req := httptest.NewRequest(http.MethodPut, "/api/settings/daily-goal", strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.Set(middleware.ContextKeyUserID, uuid.New())
	if err := h.SetDailyGoal(c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	return rec
}

func TestSetDailyGoal(t *testing.T) {
	repo := &fakeDailyGoals{}
	rec := putDailyGoal(t, repo, `{"dailyGoal":20}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"dailyGoal":20`) {
		t.Fatalf("got %d %s, want 200 with dailyGoal 20", rec.Code, rec.Body.String())
	}
	for _, body := range []string{`{"dailyGoal":4}`, `{"dailyGoal":51}`, `{}`, `{"dailyGoal":"ten"}`, `not json`} {
		if rec := putDailyGoal(t, repo, body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d, want 400", body, rec.Code)
		}
	}
	if len(repo.saved) != 1 || repo.saved[0] != 20 {
		t.Fatalf("saved %v, want only [20]", repo.saved)
	}
}

type fakeSampleVoices struct{ saved []string }

func (f *fakeSampleVoices) UpdateSampleVoice(_ context.Context, _ uuid.UUID, voice string) error {
	f.saved = append(f.saved, voice)
	return nil
}

func putSampleVoice(t *testing.T, repo *fakeSampleVoices, body string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	h := NewSettingsHandler(nil, service.NewSampleVoiceService(repo), nil)
	req := httptest.NewRequest(http.MethodPut, "/api/settings/sample-voice", strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.Set(middleware.ContextKeyUserID, uuid.New())
	if err := h.SetSampleVoice(c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	return rec
}

func TestSetSampleVoice(t *testing.T) {
	repo := &fakeSampleVoices{}
	rec := putSampleVoice(t, repo, `{"sampleVoice":"en-GB-RyanNeural"}`)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"sampleVoice":"en-GB-RyanNeural"`) {
		t.Fatalf("got %d %s, want 200 with Ryan", rec.Code, rec.Body.String())
	}
	for _, body := range []string{`{"sampleVoice":"en-US-GuyNeural"}`, `{"sampleVoice":"ryan"}`, `{}`, `{"sampleVoice":""}`, `{"sampleVoice":3}`, `not json`} {
		if rec := putSampleVoice(t, repo, body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d, want 400", body, rec.Code)
		}
	}
	if len(repo.saved) != 1 || repo.saved[0] != "en-GB-RyanNeural" {
		t.Fatalf("saved %v, want only [en-GB-RyanNeural]", repo.saved)
	}
}
