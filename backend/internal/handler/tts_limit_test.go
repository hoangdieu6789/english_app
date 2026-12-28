package handler

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/service"
)

// countingTTS is a fake Azure TTS: it counts calls and fails while fail is set.
type countingTTS struct {
	calls atomic.Int32
	fail  atomic.Bool
}

func (f *countingTTS) Synthesize(context.Context, string, string, bool) ([]byte, error) {
	f.calls.Add(1)
	if f.fail.Load() {
		return nil, fmt.Errorf("%w: azure down", service.ErrUpstream) // as service.AzureTTS reports it
	}
	return []byte("ID3fake-mp3"), nil
}

// memMeter is an in-memory middleware.Metering with one limit per metric for everyone (the
// real one is service.EntitlementService on Postgres; see the DB tests).
type memMeter struct {
	mu       sync.Mutex
	limit    int
	used     map[string]int
	recorded []service.UsageUnits
	disabled bool // Reserve answers ErrAccountDisabled
}

func newMemMeter(limit int) *memMeter { return &memMeter{limit: limit, used: map[string]int{}} }

func (m *memMeter) Reserve(_ context.Context, uid uuid.UUID, metric string) (*service.Reservation, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.disabled {
		return nil, service.ErrAccountDisabled
	}
	if m.used[uid.String()+metric] >= m.limit {
		return nil, &service.QuotaError{Metric: metric, Period: service.PeriodDay, Limit: m.limit, Plan: service.PlanFree}
	}
	m.used[uid.String()+metric]++
	return &service.Reservation{UserID: uid, Metric: metric}, nil
}

func (m *memMeter) Release(_ context.Context, r *service.Reservation) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.used[r.UserID.String()+r.Metric]--
}

func (m *memMeter) UseMock(context.Context, uuid.UUID, uuid.UUID) (bool, error) { return false, nil }
func (m *memMeter) ReleaseMock(context.Context, uuid.UUID, uuid.UUID)           {}
func (m *memMeter) RecordUsage(_ context.Context, _ uuid.UUID, _ string, u service.UsageUnits, _ string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.recorded = append(m.recorded, u)
}
func (m *memMeter) Event(context.Context, *uuid.UUID, string, map[string]any) error { return nil }

func getTTS(h *ListeningHandler, uid uuid.UUID, text string) *httptest.ResponseRecorder {
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/api/tts?text="+url.QueryEscape(text), nil)
	req.Header.Set("X-App-Lang", "en")
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.Set(middleware.ContextKeyUserID, uid)
	if err := h.TTS(c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	return rec
}

func TestTTSDailyMissLimit(t *testing.T) {
	azure := &countingTTS{}
	h := NewListeningHandler(nil, nil, service.NewTTSCache(azure, t.TempDir()), "/uploads")
	meter := newMemMeter(2)
	h.LimitTTSMisses(meter)
	alice, bob := uuid.New(), uuid.New()

	for _, text := range []string{"one", "two"} {
		if rec := getTTS(h, alice, text); rec.Code != http.StatusOK {
			t.Fatalf("%q: %d %s", text, rec.Code, rec.Body.String())
		}
	}
	rec := getTTS(h, alice, "three")
	body := rec.Body.String()
	if rec.Code != http.StatusTooManyRequests || !strings.Contains(body, "2 new Azure voice clips") ||
		!strings.Contains(body, `"code":"quota_exceeded"`) || !strings.Contains(body, `"upgrade":true`) {
		t.Fatalf("third miss: %d %s, want 429 quota_exceeded with the limit", rec.Code, body)
	}
	if got := azure.calls.Load(); got != 2 {
		t.Fatalf("azure calls = %d, want 2 (no call over the limit)", got)
	}
	if len(meter.recorded) != 2 || meter.recorded[0].Unit != "chars" || meter.recorded[0].Units != 3 {
		t.Fatalf("usage recorded = %+v, want 2 events in chars", meter.recorded)
	}
	// Cached clips are free, also over the limit.
	if rec := getTTS(h, alice, "one"); rec.Code != http.StatusOK {
		t.Fatalf("cached clip over the limit: %d", rec.Code)
	}
	// The limit is per learner; Bob's miss makes the clip, then it is cached for Alice too.
	if rec := getTTS(h, bob, "three"); rec.Code != http.StatusOK {
		t.Fatalf("other learner: %d", rec.Code)
	}
	if rec := getTTS(h, alice, "three"); rec.Code != http.StatusOK {
		t.Fatalf("clip cached by another learner: %d", rec.Code)
	}
	// A bad text is 400 and never counts.
	if rec := getTTS(h, bob, " "); rec.Code != http.StatusBadRequest {
		t.Fatalf("empty text: %d", rec.Code)
	}
}

func TestTTSDisabledAccountOnAMiss(t *testing.T) {
	azure := &countingTTS{}
	h := NewListeningHandler(nil, nil, service.NewTTSCache(azure, t.TempDir()), "/uploads")
	m := newMemMeter(10)
	m.disabled = true
	h.LimitTTSMisses(m)
	rec := getTTS(h, uuid.New(), "hello")
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"code":"account_disabled"`) || azure.calls.Load() != 0 {
		t.Fatalf("disabled miss: %d %s calls=%d", rec.Code, rec.Body.String(), azure.calls.Load())
	}
}

// A client that went away after Azure answered keeps its clip counted (Azure billed it).
func TestTTSCanceledAfterUpstreamKeepsTheUnit(t *testing.T) {
	if service.IsUpstreamFailure(context.Background(), fmt.Errorf("%w: %w", service.ErrUpstream, context.Canceled)) {
		t.Fatal("a canceled request is refunded")
	}
}

func TestTTSFailedMissDoesNotCount(t *testing.T) {
	azure := &countingTTS{}
	h := NewListeningHandler(nil, nil, service.NewTTSCache(azure, t.TempDir()), "/uploads")
	h.LimitTTSMisses(newMemMeter(1))
	uid := uuid.New()
	azure.fail.Store(true)
	if rec := getTTS(h, uid, "hello"); rec.Code != http.StatusBadGateway {
		t.Fatalf("azure down: %d, want 502", rec.Code)
	}
	azure.fail.Store(false)
	if rec := getTTS(h, uid, "hello"); rec.Code != http.StatusOK {
		t.Fatalf("after a failed miss: %d, want 200 (the failure must not use the limit)", rec.Code)
	}
}

func TestTTSNoLimit(t *testing.T) {
	h := NewListeningHandler(nil, nil, service.NewTTSCache(&countingTTS{}, t.TempDir()), "/uploads")
	uid := uuid.New()
	for i := 0; i < 5; i++ {
		if rec := getTTS(h, uid, strings.Repeat("a", i+1)); rec.Code != http.StatusOK {
			t.Fatalf("no limit set: %d", rec.Code)
		}
	}
}
