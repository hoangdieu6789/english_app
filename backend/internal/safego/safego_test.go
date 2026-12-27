package safego

import (
	"bytes"
	"log"
	"strings"
	"sync"
	"testing"
	"time"
)

// lockedBuffer is a bytes.Buffer safe to write from the background goroutine.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestGoRecoversPanicAndLogs(t *testing.T) {
	var out lockedBuffer
	logger := log.New(&out, "", 0)
	var wg sync.WaitGroup
	wg.Add(1)
	Go(logger, "test job", func() {
		defer wg.Done() // still runs while the panic unwinds
		panic("boom")
	})
	wg.Wait()
	deadline := time.Now().Add(2 * time.Second)
	for !strings.Contains(out.String(), "boom") && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if got := out.String(); !strings.Contains(got, "background test job panicked: boom") {
		t.Fatalf("log = %q", got)
	}
}

func TestRunReportsResult(t *testing.T) {
	var out lockedBuffer
	logger := log.New(&out, "", 0)
	if !Run(logger, "fine", func() {}) {
		t.Fatal("Run returned false for a normal return")
	}
	if out.String() != "" {
		t.Fatalf("unexpected log %q", out.String())
	}
	ran := false
	if Run(logger, "bad", func() { ran = true; panic(42) }) {
		t.Fatal("Run returned true after a panic")
	}
	got := out.String()
	if !ran || !strings.Contains(got, "background bad panicked: 42") || !strings.Contains(got, "goroutine") {
		t.Fatalf("log = %q", got)
	}
}

func TestRunNilLoggerUsesDefault(t *testing.T) {
	if Run(nil, "nil logger", func() { panic("x") }) {
		t.Fatal("want false after a panic")
	}
}
