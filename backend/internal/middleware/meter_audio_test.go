package middleware

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/service"
)

// A recording refused for its length (400, optimize H2) never reached Azure: the unit is
// given back, unlike other 400s.
func TestMeterGivesBackAudioTooLong(t *testing.T) {
	m := newFakeMetering(5)
	a := &JWTAuth{metering: m}
	uid := uuid.New()
	tooLong := func(echo.Context) error {
		return echo.NewHTTPError(http.StatusBadRequest, "too long").SetInternal(&service.AudioTooLongError{Seconds: 12, Max: 8})
	}
	if rec := serveMeter(t, a.Meter(service.MetricSpeech), tooLong, uid, nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("code = %d", rec.Code)
	}
	if m.released != 1 || m.used[uid.String()+service.MetricSpeech] != 0 || len(m.recorded) != 0 {
		t.Fatalf("released=%d used=%d recorded=%v", m.released, m.used[uid.String()+service.MetricSpeech], m.recorded)
	}
}
