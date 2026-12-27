package service

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

type fakeCleanupRepo struct {
	mu         sync.Mutex
	calls      int
	refreshErr error
	panicOn    int // panic on this call number of DeleteStaleRefreshTokens (0 = never)
	keeps      []time.Duration
	resetCalls int
}

func (f *fakeCleanupRepo) DeleteStaleRefreshTokens(_ context.Context, keep time.Duration) (int64, error) {
	f.mu.Lock()
	f.calls++
	n := f.calls
	f.keeps = append(f.keeps, keep)
	f.mu.Unlock()
	if n == f.panicOn {
		panic("boom")
	}
	return 2, f.refreshErr
}

func (f *fakeCleanupRepo) DeleteStaleResetTokens(_ context.Context, keep time.Duration) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.resetCalls++
	f.keeps = append(f.keeps, keep)
	return 1, nil
}

func (f *fakeCleanupRepo) counts() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls, f.resetCalls
}

func TestTokenCleanupKeepsLongerThanReuseGrace(t *testing.T) {
	if RefreshTokenKeep < 1000*reuseGrace {
		t.Fatalf("RefreshTokenKeep %s must stay far above reuseGrace %s", RefreshTokenKeep, reuseGrace)
	}
	if ResetTokenKeep <= passwordResetTTL || ResetTokenKeep < time.Hour {
		t.Fatalf("ResetTokenKeep %s too short", ResetTokenKeep)
	}
}

func TestTokenCleanupOnce(t *testing.T) {
	repo := &fakeCleanupRepo{refreshErr: errors.New("db down")}
	refresh, reset, err := NewTokenCleanup(repo).Once(context.Background())
	if err == nil || reset != 1 || refresh != 2 {
		t.Fatalf("refresh=%d reset=%d err=%v; a failed refresh delete must not skip the reset delete", refresh, reset, err)
	}
	if repo.keeps[0] != RefreshTokenKeep || repo.keeps[1] != ResetTokenKeep {
		t.Fatalf("keeps = %v", repo.keeps)
	}
}

func TestTokenCleanupRunRecoversAndStops(t *testing.T) {
	repo := &fakeCleanupRepo{panicOn: 1}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		NewTokenCleanup(repo).Run(ctx, 5*time.Millisecond)
		close(done)
	}()
	deadline := time.Now().Add(2 * time.Second)
	for {
		if calls, resets := repo.counts(); calls >= 3 && resets >= 2 {
			break // first pass panicked, later passes still ran
		}
		if time.Now().After(deadline) {
			t.Fatal("clean-up did not keep running after a panic")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Run did not stop when the context was cancelled")
	}
}
