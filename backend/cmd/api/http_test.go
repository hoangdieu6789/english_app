package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
)

func testServer(t *testing.T) *echo.Echo {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.wav"), []byte(strings.Repeat("RIFF", 1000)), 0o644); err != nil {
		t.Fatal(err)
	}
	e := echo.New()
	e.Use(gzipResponses("/uploads"))
	e.GET("/uploads*", echo.StaticDirectoryHandler(echo.MustSubFS(e.Filesystem, dir), true), immutableCache)
	big := strings.Repeat(`{"word":"example"},`, 200)
	e.GET("/api/list", func(c echo.Context) error { return c.JSONBlob(http.StatusOK, []byte("["+big+"{}]")) })
	e.GET("/api/small", func(c echo.Context) error { return c.JSON(http.StatusOK, map[string]string{"status": "ok"}) })
	e.GET("/api/tts", func(c echo.Context) error { return c.Blob(http.StatusOK, "audio/mpeg", []byte(big)) })
	return e
}

func get(e *echo.Echo, path string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func TestGzipResponses(t *testing.T) {
	e := testServer(t)
	for path, want := range map[string]string{
		"/api/list":      "gzip", // JSON over 1 KB
		"/api/small":     "",     // under MinLength
		"/api/tts":       "",     // audio
		"/uploads/a.wav": "",     // audio file
	} {
		if got := get(e, path).Header().Get("Content-Encoding"); got != want {
			t.Errorf("%s: Content-Encoding %q, want %q", path, got, want)
		}
	}
}

func TestImmutableCache(t *testing.T) {
	e := testServer(t)
	rec := get(e, "/uploads/a.wav")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("file: %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	rec = get(e, "/uploads/missing.wav")
	if rec.Code != http.StatusNotFound || rec.Header().Get("Cache-Control") != "" {
		t.Fatalf("missing file: %d %q", rec.Code, rec.Header().Get("Cache-Control"))
	}
}
