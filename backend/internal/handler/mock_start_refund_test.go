package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/service"
	"englishapp/backend/pkg/config"
)

type failingMockStarter struct{}

func (failingMockStarter) StartMock(context.Context, uuid.UUID) (uuid.UUID, time.Time, error) {
	return uuid.Nil, time.Time{}, errors.New("insert mock session: db down")
}

// S1: the mock_tests unit taken by the meter comes back when the session can't be started.
func TestStartMockFailureGivesTheUnitBack(t *testing.T) {
	m := newMemMeter(1)
	a := middleware.NewJWTAuth(&config.Config{})
	a.SetMetering(m)
	h := &IeltsHandler{}
	h.UseMockSessions(failingMockStarter{})
	uid := uuid.New()
	e := echo.New()
	e.HTTPErrorHandler = middleware.ErrorHandler(e, nil)
	rec := httptest.NewRecorder()
	c := e.NewContext(httptest.NewRequest(http.MethodPost, "/api/ielts/mock-tests", nil), rec)
	c.Set(middleware.ContextKeyUserID, uid)
	if err := a.Meter(service.MetricMock)(h.StartMock)(c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("start: %d", rec.Code)
	}
	if n := m.used[uid.String()+service.MetricMock]; n != 0 {
		t.Fatalf("mock_tests used = %d after a failed start, want 0", n)
	}
}
