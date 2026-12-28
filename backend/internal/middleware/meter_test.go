package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/i18n"
	"englishapp/backend/internal/service"
	"englishapp/backend/pkg/config"
)

func ok(c echo.Context) error { return c.NoContent(http.StatusOK) }

// fakeMetering is an in-memory Metering: one limit per metric for everyone.
type fakeMetering struct {
	mu       sync.Mutex
	limit    int
	used     map[string]int
	released int
	recorded []string
	events   []string
	mocks    map[uuid.UUID]int // uses left
	fail     error
}

func newFakeMetering(limit int) *fakeMetering {
	return &fakeMetering{limit: limit, used: map[string]int{}, mocks: map[uuid.UUID]int{}}
}

func (f *fakeMetering) Reserve(_ context.Context, uid uuid.UUID, metric string) (*service.Reservation, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return nil, f.fail
	}
	k := uid.String() + metric
	if f.used[k] >= f.limit {
		return nil, &service.QuotaError{Metric: metric, Period: service.PeriodDay, Limit: f.limit, Plan: service.PlanFree}
	}
	f.used[k]++
	return &service.Reservation{UserID: uid, Metric: metric}, nil
}

func (f *fakeMetering) Release(_ context.Context, r *service.Reservation) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.used[r.UserID.String()+r.Metric]--
	f.released++
}

func (f *fakeMetering) UseMock(_ context.Context, _ uuid.UUID, id uuid.UUID) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mocks[id] <= 0 {
		return false, nil
	}
	f.mocks[id]--
	return true, nil
}

func (f *fakeMetering) ReleaseMock(_ context.Context, _ uuid.UUID, id uuid.UUID) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.mocks[id]++
}

func (f *fakeMetering) RecordUsage(_ context.Context, _ uuid.UUID, metric string, u service.UsageUnits, covered string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.recorded = append(f.recorded, metric+"/"+u.Unit+"/"+covered)
}

func (f *fakeMetering) Event(_ context.Context, _ *uuid.UUID, name string, _ map[string]any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = append(f.events, name)
	return nil
}

func serveMeter(t *testing.T, mw echo.MiddlewareFunc, h echo.HandlerFunc, user uuid.UUID, header map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/api/x", nil)
	req.Header.Set(i18n.Header, "en")
	for k, v := range header {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.Set(ContextKeyUserID, user)
	if err := mw(h)(c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	return rec
}

func TestMeterLimitBodyAndRelease(t *testing.T) {
	m := newFakeMetering(2)
	a := NewJWTAuth(&config.Config{})
	a.SetMetering(m)
	mw := a.Meter(service.MetricFeedback)
	alice := uuid.New()
	for i := 0; i < 2; i++ {
		if rec := serveMeter(t, mw, ok, alice, nil); rec.Code != http.StatusOK {
			t.Fatalf("call %d: %d", i, rec.Code)
		}
	}
	rec := serveMeter(t, mw, ok, alice, nil)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("over the limit: %d", rec.Code)
	}
	var body QuotaBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Code != CodeQuotaExceeded || body.Metric != service.MetricFeedback || body.Limit != 2 || !body.Upgrade ||
		!strings.Contains(body.Message, "2 AI feedback requests") {
		t.Fatalf("body = %+v", body)
	}
	if len(m.events) != 1 || m.events[0] != service.EventQuotaExceeded {
		t.Fatalf("events = %v", m.events)
	}
	// Only a typed provider failure gives the unit back (SUB-001 P2 review). Kept: a plain
	// error (e.g. the save failed after Azure answered), a 422 no-speech answer, a 502 written
	// without an error, and a provider failure whose client went away.
	bob := uuid.New()
	upstream := func(echo.Context) error {
		return echo.NewHTTPError(http.StatusBadGateway, "scoring failed").SetInternal(fmt.Errorf("score: %w", service.ErrUpstream))
	}
	serveMeter(t, mw, upstream, bob, nil)
	if m.released != 1 || m.used[bob.String()+service.MetricFeedback] != 0 {
		t.Fatalf("provider failure: released=%d used=%d", m.released, m.used[bob.String()+service.MetricFeedback])
	}
	kept := []echo.HandlerFunc{
		func(echo.Context) error { return errors.New("save attempt: db down") },
		func(echo.Context) error { return echo.NewHTTPError(http.StatusUnprocessableEntity, "no speech") },
		func(c echo.Context) error { return c.NoContent(http.StatusBadGateway) },
		func(echo.Context) error { return fmt.Errorf("%w: %w", service.ErrUpstream, context.Canceled) },
	}
	for _, h := range kept {
		serveMeter(t, mw, h, bob, nil)
	}
	if m.released != 1 || m.used[bob.String()+service.MetricFeedback] != 2 {
		t.Fatalf("kept units: released=%d used=%d, want 1 and 2 (the limit)", m.released, m.used[bob.String()+service.MetricFeedback])
	}
	if len(m.recorded) != 2 { // only alice's two successes
		t.Fatalf("recorded = %v", m.recorded)
	}
}

func TestMeterStoreDownFailsClosed(t *testing.T) {
	m := newFakeMetering(5)
	m.fail = errors.New("db down")
	a := NewJWTAuth(&config.Config{})
	a.SetMetering(m)
	called := false
	rec := serveMeter(t, a.Meter(service.MetricSpeech), func(c echo.Context) error { called = true; return ok(c) }, uuid.New(), nil)
	if rec.Code != http.StatusServiceUnavailable || called || !strings.Contains(rec.Body.String(), CodeMeteringUnavailable) {
		t.Fatalf("store down: %d called=%t %s", rec.Code, called, rec.Body.String())
	}
}

func TestMeterOrMockUsesTheMockTest(t *testing.T) {
	m := newFakeMetering(0) // no units at all: only the mock test lets calls through
	a := NewJWTAuth(&config.Config{})
	a.SetMetering(m)
	sid := uuid.New()
	m.mocks[sid] = 1
	h := func(c echo.Context) error {
		if id, ok := MockSession(c); !ok || id != sid {
			t.Errorf("mock session not in the context")
		}
		return c.NoContent(http.StatusOK)
	}
	user := uuid.New()
	if rec := serveMeter(t, a.MeterOrMock(service.MetricSpeech), h, user, map[string]string{HeaderMockTest: sid.String()}); rec.Code != http.StatusOK {
		t.Fatalf("covered call: %d", rec.Code)
	}
	if m.recorded[0] != "speech_scoring/calls/mock_test" {
		t.Fatalf("recorded = %v", m.recorded)
	}
	// Used up → metered normally → 429 (limit 0). Plain Meter ignores the header.
	if rec := serveMeter(t, a.MeterOrMock(service.MetricSpeech), ok, user, map[string]string{HeaderMockTest: sid.String()}); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("used-up mock: %d", rec.Code)
	}
	m.mocks[sid] = 5
	if rec := serveMeter(t, a.Meter(service.MetricSpeech), ok, user, map[string]string{HeaderMockTest: sid.String()}); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("Meter must not accept the mock header: %d", rec.Code)
	}
	// A covered call whose provider failed gives the use back; a covered call that failed
	// after a billed provider call does not.
	fail := func(echo.Context) error { return fmt.Errorf("llm: %w", service.ErrUpstream) }
	serveMeter(t, a.MeterOrMock(service.MetricSpeech), fail, user, map[string]string{HeaderMockTest: sid.String()})
	if m.mocks[sid] != 5 {
		t.Fatalf("mock uses = %d, want 5 after a provider failure", m.mocks[sid])
	}
	serveMeter(t, a.MeterOrMock(service.MetricSpeech), func(echo.Context) error { return errors.New("save failed") }, user, map[string]string{HeaderMockTest: sid.String()})
	if m.mocks[sid] != 4 {
		t.Fatalf("mock uses = %d, want 4 after a billed failure", m.mocks[sid])
	}
}

// (b) a mock test covers IELTS answers and the follow-up route, not a shadowing drill.
func TestMeterOrMockCoversIELTSAnswersOnly(t *testing.T) {
	m := newFakeMetering(0)
	a := NewJWTAuth(&config.Config{})
	a.SetMetering(m)
	sid := uuid.New()
	m.mocks[sid] = 10
	send := func(taskType string) int {
		e := echo.New()
		var buf bytes.Buffer
		w := multipart.NewWriter(&buf)
		_ = w.WriteField("taskType", taskType)
		_ = w.Close()
		req := httptest.NewRequest(http.MethodPost, "/api/pronunciation/attempts", &buf)
		req.Header.Set(echo.HeaderContentType, w.FormDataContentType())
		req.Header.Set(HeaderMockTest, sid.String())
		rec := httptest.NewRecorder()
		c := e.NewContext(req, rec)
		c.Set(ContextKeyUserID, uuid.New())
		if err := a.MeterOrMock(service.MetricSpeech)(ok)(c); err != nil {
			e.HTTPErrorHandler(err, c)
		}
		return rec.Code
	}
	if code := send("part2"); code != http.StatusOK {
		t.Fatalf("IELTS answer in a mock test: %d", code)
	}
	if code := send("shadowing"); code != http.StatusTooManyRequests {
		t.Fatalf("shadowing with the mock header: %d, want metered (429 at limit 0)", code)
	}
	if m.mocks[sid] != 9 {
		t.Fatalf("mock uses left = %d, want 9", m.mocks[sid])
	}
}

// CRITICAL 1: a disabled account is a 403 account_disabled before the handler.
func TestMeterDisabledAccount(t *testing.T) {
	m := newFakeMetering(5)
	m.fail = service.ErrAccountDisabled
	a := NewJWTAuth(&config.Config{})
	a.SetMetering(m)
	called := false
	rec := serveMeter(t, a.Meter(service.MetricSpeech), func(c echo.Context) error { called = true; return ok(c) }, uuid.New(), nil)
	if rec.Code != http.StatusForbidden || called || !strings.Contains(rec.Body.String(), `"code":"account_disabled"`) {
		t.Fatalf("disabled: %d called=%t %s", rec.Code, called, rec.Body.String())
	}
}

// (h) the kill switch has no upgrade hint (no plan has more).
func TestQuotaBodyCapHasNoUpgrade(t *testing.T) {
	e := echo.New()
	c := e.NewContext(httptest.NewRequest(http.MethodGet, "/", nil), httptest.NewRecorder())
	he := QuotaErrorResponse(c, nil, uuid.New(), &service.QuotaError{Metric: service.MetricSpeech, Period: service.PeriodDay, Limit: 50, Plan: service.PlanFree, Cap: true})
	if b := he.Message.(QuotaBody); b.Upgrade {
		t.Fatal("upgrade hint on the kill switch")
	}
}

func TestMeterWithoutMeteringPassesThrough(t *testing.T) {
	a := NewJWTAuth(&config.Config{})
	if rec := serveMeter(t, a.Meter(service.MetricSpeech), ok, uuid.New(), nil); rec.Code != http.StatusOK {
		t.Fatalf("no metering configured: %d", rec.Code)
	}
}

func TestQuotaMessages(t *testing.T) {
	for _, lang := range []string{"vi", "en"} {
		for _, p := range []string{service.PeriodDay, service.PeriodMonth, service.PeriodTotal} {
			for _, m := range service.Metrics {
				msg := QuotaMessage(lang, &service.QuotaError{Metric: m, Period: p, Limit: 3})
				if !strings.Contains(msg, "3") || strings.Contains(msg, "feature_") || strings.Contains(msg, "%!") {
					t.Errorf("%s %s %s: %q", lang, p, m, msg)
				}
			}
		}
	}
}
