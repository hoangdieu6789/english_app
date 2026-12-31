package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/internal/repository"
	"englishapp/backend/internal/service"
)

// headerProgressRepo answers only the two header reads (the summary is not called).
type headerProgressRepo struct {
	repository.ProgressRepository
	tz   string
	days []time.Time
	band float32
	err  error
}

func (f *headerProgressRepo) ActiveDayList(_ context.Context, _ uuid.UUID, tz string) ([]time.Time, error) {
	f.tz = tz
	return f.days, f.err
}

func (f *headerProgressRepo) Band30(context.Context, uuid.UUID) (float32, int, error) {
	return f.band, 3, f.err
}

// countOnlyReviews answers only CountDue (the queue reads are not called).
type countOnlyReviews struct {
	repository.ReviewRepository
	due int
	err error
}

func (f *countOnlyReviews) CountDue(context.Context, uuid.UUID) (int, error) { return f.due, f.err }

func serveGET(t *testing.T, target string, signedIn bool, h echo.HandlerFunc) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	rec := httptest.NewRecorder()
	c := e.NewContext(httptest.NewRequest(http.MethodGet, target, nil), rec)
	if signedIn {
		c.Set(middleware.ContextKeyUserID, uuid.New())
	}
	if err := h(c); err != nil {
		e.HTTPErrorHandler(err, c)
	}
	return rec
}

func TestProgressHeaderHandler(t *testing.T) {
	today := time.Now().In(time.UTC)
	d := func(n int) time.Time {
		y, m, dd := today.AddDate(0, 0, -n).Date()
		return time.Date(y, m, dd, 0, 0, 0, 0, time.UTC)
	}
	repo := &headerProgressRepo{days: []time.Time{d(0), d(1), d(2), d(4)}, band: 6.5}
	h := NewProgressHandler(service.NewProgressService(repo), nil)

	rec := serveGET(t, "/api/progress/header?tz=UTC", true, h.Header)
	if rec.Code != http.StatusOK {
		t.Fatalf("got %d %s, want 200", rec.Code, rec.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"tz": "UTC", "streak": float64(3), "band30": 6.5, "banded30": float64(3)}
	if len(got) != len(want) {
		t.Fatalf("body %v, want exactly %v", got, want)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %v, want %v (body %s)", k, got[k], v, rec.Body.String())
		}
	}
	if repo.tz != "UTC" {
		t.Errorf("tz passed to the repository = %q, want UTC", repo.tz)
	}

	// Default time zone, as for the summary.
	if rec := serveGET(t, "/api/progress/header", true, h.Header); rec.Code != http.StatusOK || repo.tz != defaultProgressTZ {
		t.Errorf("no tz: got %d, tz %q, want 200 and %s", rec.Code, repo.tz, defaultProgressTZ)
	}
	for _, tz := range []string{"Nowhere/City", "Local"} {
		if rec := serveGET(t, "/api/progress/header?tz="+tz, true, h.Header); rec.Code != http.StatusBadRequest {
			t.Errorf("tz %s: got %d, want 400", tz, rec.Code)
		}
	}
	if rec := serveGET(t, "/api/progress/header", false, h.Header); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d, want 401", rec.Code)
	}
	repo.err = errors.New("db down")
	if rec := serveGET(t, "/api/progress/header", true, h.Header); rec.Code != http.StatusInternalServerError {
		t.Errorf("db error: got %d, want 500", rec.Code)
	}
}

func TestReviewCountHandler(t *testing.T) {
	repo := &countOnlyReviews{due: 7}
	h := NewReviewHandler(service.NewReviewService(repo, nil), nil)

	rec := serveGET(t, "/api/review/count", true, h.Count)
	if rec.Code != http.StatusOK || rec.Body.String() != "{\"dueCount\":7}\n" {
		t.Fatalf("got %d %q, want 200 {\"dueCount\":7}", rec.Code, rec.Body.String())
	}
	if rec := serveGET(t, "/api/review/count", false, h.Count); rec.Code != http.StatusUnauthorized {
		t.Errorf("signed out: got %d, want 401", rec.Code)
	}
	repo.err = errors.New("db down")
	if rec := serveGET(t, "/api/review/count", true, h.Count); rec.Code != http.StatusInternalServerError {
		t.Errorf("db error: got %d, want 500", rec.Code)
	}
}
