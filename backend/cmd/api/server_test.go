package main

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"
)

func TestRequestBodyLimit(t *testing.T) {
	e := echo.New()
	e.Use(requestBodyLimit())
	read := func(c echo.Context) error {
		if _, err := io.ReadAll(c.Request().Body); err != nil {
			return err
		}
		return c.NoContent(http.StatusOK)
	}
	api := e.Group("/api")
	api.POST("/lessons", read, echomw.BodyLimit("32M")) // as in handler.RegisterListeningRoutes
	api.POST("/pronunciation/attempts", read)

	post := func(path string, mb int) int {
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(make([]byte, mb<<20)))
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec.Code
	}
	for _, tc := range []struct {
		path string
		mb   int
		want int
	}{
		{"/api/pronunciation/attempts", 11, http.StatusOK},
		{"/api/pronunciation/attempts", 13, http.StatusRequestEntityTooLarge},
		{"/api/lessons", 20, http.StatusOK}, // the import keeps its 32 MB
		{"/api/lessons", 33, http.StatusRequestEntityTooLarge},
	} {
		if got := post(tc.path, tc.mb); got != tc.want {
			t.Errorf("%s %d MB: %d, want %d", tc.path, tc.mb, got, tc.want)
		}
	}
}

func TestWaitFor(t *testing.T) {
	var wg sync.WaitGroup
	wg.Add(1)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if waitFor(ctx, wg.Wait) {
		t.Fatal("waitFor returned true while work was running")
	}
	wg.Done()
	if !waitFor(context.Background(), wg.Wait, wg.Wait) {
		t.Fatal("waitFor returned false after the work ended")
	}
}
