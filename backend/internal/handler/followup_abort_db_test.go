package handler

// Optimize round H2: a follow-up the app aborted (its 20 s wait ended) gives the ai_feedback
// unit back, and the LLM call stops with the request.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v4"

	"englishapp/backend/internal/service"
)

// slowLLM answers only when its context ends; ended gets that context's error.
type slowLLM struct{ ended chan error }

func (s slowLLM) Complete(ctx context.Context, _, _ string) (string, error) {
	<-ctx.Done()
	s.ended <- ctx.Err()
	return "", ctx.Err()
}

func TestDBFollowupAbortedByTheAppIsRefunded(t *testing.T) {
	llm := slowLLM{ended: make(chan error, 1)}
	env := newFailingAIEnv(t, llm, failingEnricher{})
	uid, tok := env.user("fuabort", "learner")

	ctx, cancel := context.WithCancel(context.Background())
	body := `{"taskType":"part1","topic":"music","turns":[{"question":"Do you like music?","answer":"Yes I like pop music a lot."}]}`
	req := httptest.NewRequest(http.MethodPost, "/api/ielts/followup", strings.NewReader(body)).WithContext(ctx)
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	req.Header.Set("Authorization", "Bearer "+tok)
	done := make(chan struct{})
	go func() {
		env.e.ServeHTTP(httptest.NewRecorder(), req)
		close(done)
	}()
	time.Sleep(50 * time.Millisecond) // the request is waiting for the LLM
	if n := env.used(uid, service.MetricFeedback); n != 1 {
		t.Fatalf("ai_feedback reserved = %d while waiting, want 1", n)
	}
	cancel() // the app's AbortController
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the handler kept waiting after the request was canceled")
	}
	if err := <-llm.ended; err != context.Canceled {
		t.Fatalf("LLM call ended with %v, want canceled", err)
	}
	if n := env.used(uid, service.MetricFeedback); n != 0 {
		t.Fatalf("ai_feedback used = %d after the app aborted, want 0 (given back)", n)
	}
}
