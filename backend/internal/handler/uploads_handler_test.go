package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/middleware"
	"englishapp/backend/pkg/config"
)

// fakeAudioAccess: attempts maps a recording file to its owner, lessons a lesson audio path
// to the learners who may open it (uuid.Nil = shared with everyone).
type fakeAudioAccess struct {
	attempts map[string]uuid.UUID
	lessons  map[string]uuid.UUID
}

func (f fakeAudioAccess) AttemptAudioOwned(_ context.Context, uid uuid.UUID, name string) (bool, error) {
	owner, ok := f.attempts[name]
	return ok && owner == uid, nil
}

func (f fakeAudioAccess) LessonAudioVisible(_ context.Context, uid uuid.UUID, rel string) (bool, error) {
	owner, ok := f.lessons[rel]
	return ok && (owner == uuid.Nil || owner == uid), nil
}

const testJWTSecret = "uploads-test-secret"

func accessToken(t *testing.T, uid uuid.UUID) string {
	t.Helper()
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": uid.String(), "exp": time.Now().Add(time.Minute).Unix(),
	}).SignedString([]byte(testJWTSecret))
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

type uploadsFixture struct {
	e                     *echo.Echo
	alice, bob            uuid.UUID
	aliceWav, bobWav      string
	sharedLesson, bobLesn string
	missingWav, ttsClip   string
	body                  string
}

func newUploadsFixture(t *testing.T) *uploadsFixture {
	t.Helper()
	dir := t.TempDir()
	f := &uploadsFixture{
		alice: uuid.New(), bob: uuid.New(),
		aliceWav: uuid.NewString() + ".wav", bobWav: uuid.NewString() + ".wav", missingWav: uuid.NewString() + ".wav",
		sharedLesson: "lessons/" + uuid.NewString() + ".mp3", bobLesn: "lessons/" + uuid.NewString() + ".m4a",
		ttsClip: "tts/" + strings.Repeat("ab", 20) + ".mp3",
		body:    strings.Repeat("0123456789", 100),
	}
	if err := os.MkdirAll(filepath.Join(dir, "lessons"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "tts"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{f.aliceWav, f.bobWav, f.sharedLesson, f.bobLesn, f.ttsClip, "notes.txt"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(f.body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	access := fakeAudioAccess{
		attempts: map[string]uuid.UUID{f.aliceWav: f.alice, f.bobWav: f.bob, f.missingWav: f.alice},
		lessons:  map[string]uuid.UUID{f.sharedLesson: uuid.Nil, f.bobLesn: f.bob},
	}
	f.e = echo.New()
	jwtAuth := middleware.NewJWTAuth(&config.Config{JWTAccessSecret: testJWTSecret})
	NewUploadsHandler(dir, "/uploads", access).Routes(f.e.Group(""), RouteMiddleware{RequireAuth: jwtAuth.RequireAuth, Meter: jwtAuth.Meter, MeterOrMock: jwtAuth.MeterOrMock})
	return f
}

func (f *uploadsFixture) get(t *testing.T, uid *uuid.UUID, path string, header ...string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if uid != nil {
		req.AddCookie(&http.Cookie{Name: middleware.AccessTokenCookieName, Value: accessToken(t, *uid)})
	}
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	rec := httptest.NewRecorder()
	f.e.ServeHTTP(rec, req)
	return rec
}

func TestUploadsNeedSignIn(t *testing.T) {
	f := newUploadsFixture(t)
	for _, p := range []string{f.aliceWav, f.sharedLesson, f.ttsClip, "nothing.wav"} {
		if rec := f.get(t, nil, "/uploads/"+p); rec.Code != http.StatusUnauthorized {
			t.Errorf("%s without a cookie: %d, want 401", p, rec.Code)
		}
	}
}

func TestUploadsOwnerOnly(t *testing.T) {
	f := newUploadsFixture(t)
	rec := f.get(t, &f.alice, "/uploads/"+f.aliceWav)
	if rec.Code != http.StatusOK || rec.Body.String() != f.body {
		t.Fatalf("own recording: %d", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "private, max-age=86400" {
		t.Errorf("Cache-Control = %q", cc)
	}
	if v := rec.Header().Get("X-Content-Type-Options"); v != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", v)
	}
	if rec.Header().Get("Accept-Ranges") != "bytes" {
		t.Errorf("Accept-Ranges = %q, want bytes", rec.Header().Get("Accept-Ranges"))
	}
	for name, path := range map[string]string{
		"someone else's recording":      f.bobWav,
		"someone else's private lesson": f.bobLesn,
		"own attempt, file deleted":     f.missingWav,
		"unknown recording":             uuid.NewString() + ".wav",
		"not an audio file":             "notes.txt",
		"directory":                     "lessons",
		"directory listing":             "",
		"path traversal":                "lessons/../" + f.bobWav,
		"encoded traversal":             "%2e%2e/" + f.bobWav,
		"upper-case name":               strings.ToUpper(f.aliceWav),
	} {
		rec := f.get(t, &f.alice, "/uploads/"+path)
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s (%s): %d, want 404", name, path, rec.Code)
		}
		if rec.Header().Get("Cache-Control") != "" {
			t.Errorf("%s: a 404 must not be cached (%q)", name, rec.Header().Get("Cache-Control"))
		}
	}
}

func TestUploadsLessonsAndTTS(t *testing.T) {
	f := newUploadsFixture(t)
	for _, c := range []struct {
		uid  uuid.UUID
		path string
		want int
	}{
		{f.alice, f.sharedLesson, http.StatusOK}, // shared lesson
		{f.bob, f.sharedLesson, http.StatusOK},
		{f.bob, f.bobLesn, http.StatusOK},                                          // own lesson
		{f.alice, f.bobLesn, http.StatusNotFound},                                  // another learner's lesson
		{f.alice, f.ttsClip, http.StatusOK},                                        // cached TTS clip
		{f.alice, "tts/" + strings.Repeat("cd", 20) + ".mp3", http.StatusNotFound}, // no such clip
	} {
		if rec := f.get(t, &c.uid, "/uploads/"+c.path); rec.Code != c.want {
			t.Errorf("%s: %d, want %d", c.path, rec.Code, c.want)
		}
	}
}

func TestUploadsRange(t *testing.T) {
	f := newUploadsFixture(t)
	rec := f.get(t, &f.alice, "/uploads/"+f.aliceWav, "Range", "bytes=10-19")
	if rec.Code != http.StatusPartialContent {
		t.Fatalf("range: %d, want 206", rec.Code)
	}
	if got := rec.Body.String(); got != f.body[10:20] {
		t.Fatalf("range body = %q", got)
	}
	if cr := rec.Header().Get("Content-Range"); cr != "bytes 10-19/1000" {
		t.Fatalf("Content-Range = %q", cr)
	}
	// Another learner's file with a Range header is still 404.
	if rec := f.get(t, &f.alice, "/uploads/"+f.bobWav, "Range", "bytes=0-1"); rec.Code != http.StatusNotFound {
		t.Fatalf("range on someone else's file: %d", rec.Code)
	}
	// Conditional request: 304 with the private cache header.
	last := f.get(t, &f.alice, "/uploads/"+f.aliceWav).Header().Get("Last-Modified")
	rec = f.get(t, &f.alice, "/uploads/"+f.aliceWav, "If-Modified-Since", last)
	if rec.Code != http.StatusNotModified {
		t.Fatalf("If-Modified-Since: %d, want 304", rec.Code)
	}
}
