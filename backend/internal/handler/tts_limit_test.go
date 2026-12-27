package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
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
		return nil, errors.New("azure down")
	}
	return []byte("ID3fake-mp3"), nil
}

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
	h.LimitTTSMisses(middleware.NewDailyQuota(2))
	alice, bob := uuid.New(), uuid.New()

	for _, text := range []string{"one", "two"} {
		if rec := getTTS(h, alice, text); rec.Code != http.StatusOK {
			t.Fatalf("%q: %d %s", text, rec.Code, rec.Body.String())
		}
	}
	rec := getTTS(h, alice, "three")
	if rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), "2 new Azure voice clips") {
		t.Fatalf("third miss: %d %s, want 429 with the limit", rec.Code, rec.Body.String())
	}
	if got := azure.calls.Load(); got != 2 {
		t.Fatalf("azure calls = %d, want 2 (no call over the limit)", got)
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

func TestTTSFailedMissDoesNotCount(t *testing.T) {
	azure := &countingTTS{}
	h := NewListeningHandler(nil, nil, service.NewTTSCache(azure, t.TempDir()), "/uploads")
	h.LimitTTSMisses(middleware.NewDailyQuota(1))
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
