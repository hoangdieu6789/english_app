package service

import (
	"context"
	"errors"
	"testing"
	"time"
)

// blockingLLM answers only when its context ends (a slow provider); it reports that context's
// error on done.
type blockingLLM struct{ done chan error }

func (b blockingLLM) Complete(ctx context.Context, _, _ string) (string, error) {
	<-ctx.Done()
	b.done <- ctx.Err()
	return "", asUpstream(ctx.Err())
}

// The app aborts a follow-up it no longer waits for: the LLM call is canceled with the request
// and the unit is given back (optimize H2).
func TestFollowupCanceledByTheAppIsRefundable(t *testing.T) {
	llm := blockingLLM{done: make(chan error, 1)}
	svc := NewExaminerService(llm)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(20 * time.Millisecond); cancel() }()
	_, err := svc.Followup(ctx, validFollowupRequest())
	if !errors.Is(err, ErrExaminerUnavailable) || !errors.Is(err, ErrFollowupDropped) || !IsRefundable(ctx, err) {
		t.Fatalf("err = %v", err)
	}
	if got := <-llm.done; !errors.Is(got, context.Canceled) {
		t.Fatalf("LLM context ended with %v, want canceled", got)
	}
}

// The server's own deadline (a little above the app's 20 s wait): a provider failure,
// refunded as before.
func TestFollowupServerDeadline(t *testing.T) {
	if examinerTimeout != 25*time.Second {
		t.Fatalf("examinerTimeout = %s, want 25 s (app waits 20 s)", examinerTimeout)
	}
	llm := blockingLLM{done: make(chan error, 1)}
	svc := NewExaminerService(llm)
	svc.timeout = 30 * time.Millisecond
	ctx := context.Background()
	_, err := svc.Followup(ctx, validFollowupRequest())
	if !errors.Is(err, ErrExaminerUnavailable) || errors.Is(err, ErrFollowupDropped) || !IsUpstreamFailure(ctx, err) || !IsRefundable(ctx, err) {
		t.Fatalf("err = %v", err)
	}
	if got := <-llm.done; !errors.Is(got, context.DeadlineExceeded) {
		t.Fatalf("LLM context ended with %v, want deadline", got)
	}
}
