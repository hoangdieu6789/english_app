package main

import (
	"context"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// defaultMemoryLimit is the soft Go memory limit when GOMEMLIMIT is not set: below the
// 512Mi pod limit, with room for memory the Go heap limit does not see well (goroutine
// stacks, OS buffers).
const defaultMemoryLimit = 400 << 20

// Pool defaults for one small API replica. pgxpool's own default MaxConns is
// max(4, CPUs), MinConns 0 and MaxConnIdleTime 30 min.
const (
	poolMaxConns        = 10
	poolMinConns        = 1
	poolMaxConnIdleTime = 5 * time.Minute
)

// Shutdown: in-flight requests get httpShutdownTimeout; background grading may use the rest
// of shutdownBudget, which stays under the 30 s Kubernetes grace period.
const (
	httpShutdownTimeout = 20 * time.Second
	shutdownBudget      = 27 * time.Second
)

// waitFor calls each wait (a WaitGroup's Wait) in turn and reports whether they all returned
// before ctx ended.
func waitFor(ctx context.Context, waits ...func()) bool {
	done := make(chan struct{})
	go func() {
		for _, wait := range waits {
			wait()
		}
		close(done)
	}()
	select {
	case <-done:
		return true
	case <-ctx.Done():
		return false
	}
}

// setPoolDefaults sets the pool size and idle time unless the connection string already
// gives them (pool_max_conns, pool_min_conns, pool_max_conn_idle_time).
func setPoolDefaults(c *pgxpool.Config, connString string) {
	if !strings.Contains(connString, "pool_max_conns") {
		c.MaxConns = poolMaxConns
	}
	if !strings.Contains(connString, "pool_min_conns") {
		c.MinConns = poolMinConns
	}
	if !strings.Contains(connString, "pool_max_conn_idle_time") {
		c.MaxConnIdleTime = poolMaxConnIdleTime
	}
}
